// Makes the copy that gets tested, and refuses copies that still point at real services.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { UserError } from './errors.mjs';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.next', '.gradle', '.idea', '.aws', '.ssh', 'twousers-output', 'launchchecks-output']);
const PRIVATE = [/^\.env(\..+)?$/i, /\.(pem|key|p12|pfx|jks|keystore)$/i, /^id_(rsa|ed25519|ecdsa)/, /^\.(netrc|pgpass)$/, /^(credentials|service-?account.*|secrets?)\.(json|ya?ml|toml)$/i, /\.(sqlite3?|db|mdb)(-\w+)?$/i, /\.(dump|bak)$/i];
const EXAMPLE = /example|sample|template|dist/i;

// Folders with downloaded packages or build results. Other folders with these names are kept.
export const skip = (parent, name) => {
  const has = (...f) => f.some((x) => fs.existsSync(path.join(parent, x)));
  return SKIP_DIRS.has(name) || has(`${name}/pyvenv.cfg`) || (name === 'vendor' && has('vendor/autoload.php')) || (name === 'target' && has('Cargo.toml', 'pom.xml'));
};

export function parseTarget(target) {
  const m = /^(?:https:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(target);
  if (m && !/^\.+$/.test(m[2])) return { url: `https://github.com/${m[1]}/${m[2]}`, name: `${m[1]}-${m[2]}` };
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) return { path: path.resolve(target), name: path.basename(path.resolve(target)) };
  throw new UserError(`"${target}" is neither a GitHub repo link nor an existing folder.`);
}

export function copyApp(from, to) {
  const leftOut = [];
  const walk = (rel) => {
    fs.mkdirSync(path.join(to, rel), { recursive: true });
    for (const e of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
      const p = path.join(rel, e.name);
      if (e.isDirectory()) { if (!skip(path.join(from, rel), e.name)) walk(p); }
      else if (!e.isFile()) leftOut.push(`${p} (link)`);
      else if (PRIVATE.some((re) => re.test(e.name)) && !EXAMPLE.test(e.name)) leftOut.push(p);
      else fs.copyFileSync(path.join(from, p), path.join(to, p));
    }
  };
  walk('');
  return leftOut;
}

export function prepare(target, out = 'twousers-output') {
  const t = parseTarget(target);
  const dir = path.resolve(out, t.name);
  if (t.path && dir.startsWith(t.path + path.sep) && !path.relative(t.path, dir).split(path.sep).includes('twousers-output')) throw new UserError('--out cannot be inside the app that is being copied.');
  if (fs.existsSync(dir)) {
    if (!fs.existsSync(path.join(dir, 'source.json'))) throw new UserError(`${dir} exists and was not made by TwoUsers. Choose another place with --out.`);
    if (JSON.parse(fs.readFileSync(path.join(dir, 'source.json'), 'utf8')).source !== (t.url || t.path)) throw new UserError(`${dir} belongs to another app with the same name. Choose another place with --out.`);
    fs.rmSync(path.join(dir, 'app'), { recursive: true, force: true }); // the plan is kept
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), '*\n'); // never committed by accident
  let from = t.path, clone;
  if (t.url) {
    from = clone = path.join(dir, 'download');
    fs.rmSync(clone, { recursive: true, force: true });
    try { execFileSync('git', ['clone', '--depth', '1', '--', t.url, clone], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }); }
    catch (e) { throw new UserError(`Could not clone ${t.url}: ${String(e.stderr || e.message).trim()}`); }
  }
  fs.writeFileSync(path.join(dir, 'source.json'), `${JSON.stringify({ source: t.url || t.path, name: t.name, preparedAt: new Date().toISOString() }, null, 2)}\n`);
  const leftOut = copyApp(from, path.join(dir, 'app'));
  if (clone) fs.rmSync(clone, { recursive: true, force: true });
  return { dir, app: path.join(dir, 'app'), leftOut };
}

const isLocal = (host) => !host || !host.includes('.') || /^(127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|.*\.localhost|host\.docker\.internal)$/.test(host) || /(^|\.)example(\.(com|org|net))?$/.test(host);
const SERVICE = /\b(postgres(?:ql)?(?:\+\w+)?|mysql(?:\+\w+)?|mariadb(?:\+\w+)?|mongodb(?:\+srv)?|rediss?|amqps?|mssql(?:\+\w+)?|sqlserver|smtps?):\/\/(?:[^\s'"`@/]*@)?([A-Za-z0-9.-]+)/g;
const HOSTED = /\b[a-z0-9.-]+\.(?:rds\.amazonaws\.com|supabase\.co|neon\.tech|mongodb\.net|database\.windows\.net|planetscale\.com|psdb\.cloud|firebaseio\.com|render\.com|railway\.app)\b/gi;
const LIVE_KEY = /\b(?:[sr]k_live_[A-Za-z0-9]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|SG\.[\w-]{16,}\.[\w-]{16,}|gh[pousr]_[A-Za-z0-9]{36,})\b/g;

// Places in the text that could reach a real service. Values are never returned.
export function realServices(text) {
  const found = [];
  for (const m of text.matchAll(SERVICE)) if (!isLocal(m[2].toLowerCase())) found.push([m.index, 'address of a remote database or service']);
  for (const m of text.matchAll(HOSTED)) found.push([m.index, 'address of a hosted database']);
  for (const m of text.matchAll(LIVE_KEY)) found.push([m.index, 'key that looks live']);
  return found.map(([i, kind]) => ({ line: text.slice(0, i).split('\n').length, kind }));
}

export function* files(root, rel = '') {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!skip(path.join(root, rel), e.name)) yield* files(root, p); }
    else if (e.isFile() && fs.statSync(path.join(root, p)).size < 1e6) yield p;
  }
}

export function scanCopy(root) {
  const out = [];
  for (const f of files(root)) {
    if (/\.(md|markdown|rst|txt|lock|svg|map|csv)$/i.test(f) || /(^|\/)(package-lock\.json|go\.sum)$/.test(f) || EXAMPLE.test(path.basename(f))) continue;
    const seen = new Set();
    for (const r of realServices(fs.readFileSync(path.join(root, f), 'utf8'))) { const k = `${f}:${r.line}`; if (!seen.has(k)) { seen.add(k); out.push(`${k}  ${r.kind}`); } }
  }
  return out;
}

export function checkEnv(env = {}) {
  for (const [k, v] of Object.entries(env)) {
    if (typeof v !== 'string') throw new UserError(`app.env.${k} must be text.`);
    if (realServices(v).length) throw new UserError(`app.env.${k} points at a real service. Use a local test one.`);
    for (const m of v.matchAll(/\bhttps?:\/\/(?:[^\s/@]*@)?([A-Za-z0-9.-]+)/g)) if (!isLocal(m[1].toLowerCase())) throw new UserError(`app.env.${k} points at ${m[1]}. Use an address on this computer.`);
  }
}
