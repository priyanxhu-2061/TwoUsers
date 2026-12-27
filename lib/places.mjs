// Reads every place where the app may keep data: databases, files, its own output, and
// anything a command can print. The result is a list of rows for each place.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { skip } from './copy.mjs';
import { setupEnv } from './server.mjs';

const BIG = 50e6;
const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: { ...setupEnv({}), ...env }, timeout: 60000, maxBuffer: 5e8 });
  if (r.error?.code === 'ENOENT') throw new Error(`the program "${cmd}" is not installed`);
  if (r.status !== 0) throw new Error(String(r.stderr || r.error?.message || `${cmd} failed`).trim().split('\n').pop());
  return r.stdout;
};

const PY = `
import json, sqlite3, sys, pathlib
c = sqlite3.connect(pathlib.Path(sys.argv[1]).absolute().as_uri() + "?mode=ro", uri=True, timeout=10)
c.text_factory = lambda b: b.decode("utf-8", "replace")
out = {}
for (t,) in c.execute("select name from sqlite_master where type='table' and name not like 'sqlite\\\\_%' escape '\\\\'").fetchall():
    try:
        q = c.execute('select * from "%s"' % t.replace('"', '""'))
        names = [d[0] for d in q.description]
        out[t] = [{k: v.decode("latin1") if isinstance(v, bytes) else v for k, v in zip(names, r)} for r in q]
    except sqlite3.Error as e:
        out[t] = str(e)
print(json.dumps(out))
`;
let sqliteModule;
async function sqlite(file) {
  if (sqliteModule === undefined) {
    const warn = process.emitWarning;
    process.emitWarning = () => {}; // "SQLite is experimental"
    try { sqliteModule = await import('node:sqlite'); } catch { sqliteModule = null; }
    process.emitWarning = warn;
  }
  if (!sqliteModule) {
    let raw;
    try { raw = run('python3', ['-I', '-c', PY, file]); } catch (e) { throw /not installed/.test(e.message) ? new Error('reading SQLite needs Node 22.13 or newer, or Python 3') : e; }
    return JSON.parse(raw);
  }
  const db = new sqliteModule.DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 10000');
    const out = {};
    for (const { name } of db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite\\_%' escape '\\'").all()) {
      try {
        const q = db.prepare(`select * from "${name.replaceAll('"', '""')}"`);
        q.setReadBigInts(true);
        out[name] = q.all().map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v])));
      } catch (e) { out[name] = e.message; }
    }
    return out;
  } finally { db.close(); }
}

function postgres(url) {
  const ask = (sql) => run('psql', ['-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql, url]);
  const tables = JSON.parse(ask("select coalesce(json_agg(json_build_array(table_schema, table_name)), '[]') from information_schema.tables where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')"));
  const id = (x) => `"${x.replaceAll('"', '""')}"`;
  return Object.fromEntries(tables.map(([s, t]) => {
    const name = s === 'public' ? t : `${s}.${t}`;
    // json turns line breaks into \n, so every row is one line.
    try { return [name, ask(`select to_jsonb(t) from ${id(s)}.${id(t)} t`).split('\n').filter(Boolean).map((l) => JSON.parse(l))]; } catch (e) { return [name, e.message]; }
  }));
}

function mysql(url) {
  const u = new URL(url), db = decodeURIComponent(u.pathname.slice(1));
  const args = ['-h', u.hostname === 'localhost' ? '127.0.0.1' : u.hostname, '-P', u.port || '3306', '-u', decodeURIComponent(u.username || 'root'), '--compact', '--skip-extended-insert', '--complete-insert', '--hex-blob', '--skip-triggers', '--single-transaction', '--no-tablespaces', db];
  const env = { MYSQL_PWD: decodeURIComponent(u.password) };
  let dump;
  try { dump = run('mysqldump', args, env); } catch (e) { if (!/not installed/.test(e.message)) throw e; dump = run('mariadb-dump', args, env); }
  const out = {};
  for (const l of dump.split('\n')) { const m = /^(INSERT INTO|CREATE TABLE) `((?:[^`]|``)+)`/.exec(l); if (m) { const rows = (out[m[2].replaceAll('``', '`')] ??= []); if (m[1] === 'INSERT INTO') rows.push(l); } }
  return out;
}

const isSqlite = (f) => { const b = Buffer.alloc(16); const h = fs.openSync(f, 'r'); try { fs.readSync(h, b, 0, 16, 0); } finally { fs.closeSync(h); } return b.toString('latin1') === 'SQLite format 3\0'; };
function* walk(root, rel = '') {
  if (!fs.existsSync(path.join(root, rel))) return;
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!(e.name !== '.next' && skip(path.join(root, rel), e.name))) yield* walk(root, p); } else if (e.isFile()) yield p;
  }
}
const stamp = (f) => { const s = fs.statSync(f, { bigint: true }); return `${s.size}:${s.mtimeNs}`; };

export class Places {
  // folders: [[label, folder]], where the app may write files.
  constructor({ folders, databases, commands, cwd, output }) {
    Object.assign(this, { folders, databases, commands, cwd, output });
    // Files that are there before the app starts are its own code.
    this.known = new Map([...this.files()].map(([, f]) => [f, stamp(f)]));
  }

  * files() { for (const [label, root] of this.folders) for (const p of walk(root)) yield [`${label}${p}`, path.join(root, p)]; }

  async read() {
    const out = new Map();
    const tables = (label, get) => { for (const [t, rows] of Object.entries(get)) out.set(`${label}: ${t}`, typeof rows === 'string' ? { kind: 'table', rows: [], error: rows } : { kind: 'table', rows: rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))) }); };
    const guard = async (label, f) => { try { tables(label, await f()); } catch (e) { out.set(label, { kind: 'table', rows: [], error: e.message }); } };
    for (const [name, f] of this.files()) {
      try {
        if (isSqlite(f)) { await guard(name, () => sqlite(f)); continue; }
        const side = /^(.*)-(wal|shm|journal)$/.exec(f);
        if ((side && fs.existsSync(side[1])) || this.known.get(f) === stamp(f)) continue;
        if (fs.statSync(f).size > BIG) { out.set(name, { kind: 'file', rows: [], error: 'the file is larger than 50 MB' }); continue; }
        let b = fs.readFileSync(f);
        if (f.endsWith('.gz')) try { b = zlib.gunzipSync(b, { maxOutputLength: BIG }); } catch { /* read it as it is */ }
        out.set(name, { kind: 'file', rows: [b.toString('latin1').replaceAll('\0', '')] });
      } catch (e) { if (e.code !== 'ENOENT') out.set(name, { kind: 'file', rows: [], error: e.message }); }
    }
    for (const d of this.databases) await guard(d.name, () => (d.type === 'postgres' ? postgres(d.url) : mysql(d.url)));
    for (const c of this.commands) {
      const r = spawnSync(c.command, { cwd: this.cwd, shell: true, encoding: 'utf8', env: setupEnv({}), timeout: 60000, maxBuffer: 5e8 });
      out.set(c.name, r.status === 0 ? { kind: 'table', rows: r.stdout.split('\n').filter((l) => l.trim()) } : { kind: 'table', rows: [], error: `the command failed: ${(r.stderr || r.error?.message || '').trim().slice(0, 300)}` });
    }
    out.set("the app's own output", { kind: 'output', rows: this.output().split('\n').filter(Boolean) });
    return out;
  }
}
