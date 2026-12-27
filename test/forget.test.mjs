import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { execFile, spawnSync } from 'node:child_process';
import { compare, findIn, needles } from '../lib/forget.mjs';
import { forgetHeadline, forgetHtml, forgetText } from '../lib/forget-report.mjs';
import { Places } from '../lib/places.mjs';
import { checkPlan, forgetRules } from '../lib/plan.mjs';
import { unique } from '../lib/access.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const cli = (args, env = {}) => new Promise((ok) => execFile('node', [path.join(ROOT, 'bin/twousers.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, ...env } }, (e, stdout, stderr) => ok({ code: e ? e.code : 0, stdout, stderr })));
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tu-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const places = (over) => new Places({ folders: [], databases: [], commands: [], cwd: os.tmpdir(), output: () => '', ...over });

let port = 4880;
const LEFT = ['old session', 'search.log', 'shop.sqlite: newsletter', 'shop.sqlite: orders', 'shop.sqlite: sessions', 'uploads/2.bin'];
// The option switches off the SQLite of newer Node versions, so that the Python way is tested too.
const cases = [['0', {}], ['1', {}], ['2', {}], ...(process.allowedNodeEnvironmentFlags.has('--experimental-sqlite') ? [['1', { NODE_OPTIONS: '--no-experimental-sqlite' }]] : [])];
test('sample shop', async (t) => {
  if (spawnSync('python3', ['--version']).status !== 0) return t.skip('python3 is not installed');
  await Promise.all(cases.map(([bugs, env]) => { const p = String(port++); return t.test(`mode ${bugs} ${env.NODE_OPTIONS || ''}`, async (t) => {
    const out = tmp(t), run = path.join(out, 'forget');
    await cli(['prepare', path.join(ROOT, 'samples/forget'), '--out', out]);
    const plan = JSON.parse(fs.readFileSync(path.join(ROOT, 'samples/forget/plan.json'), 'utf8').replaceAll('4801', p));
    plan.app.env.BUGS = bugs;
    fs.writeFileSync(path.join(run, 'plan.json'), JSON.stringify(plan));
    await cli(['confirm', '--run', run]);
    const r = await cli(['forget', '--run', run, '--allow-code'], env);
    assert.equal(r.code, bugs === '0' ? 0 : 2, r.stdout + r.stderr);
    const d = JSON.parse(fs.readFileSync(path.join(run, 'forget.json'), 'utf8'));
    const by = (v) => [...d.doors.map((x) => ({ ...x, place: x.name })), ...d.results].filter((x) => x.verdict === v).map((x) => x.place).sort();
    assert.deepEqual(by('left'), bugs === '1' ? LEFT : []);
    assert.deepEqual(by('harm'), bugs === '2' ? ['shop.sqlite: orders'] : []);
    assert.deepEqual(by('look'), bugs === '1' ? ['shop.sqlite: stats'] : []);
    assert.deepEqual(by('kept'), ['shop.sqlite: invoices']);
    assert.deepEqual(by('unchecked'), []);
    assert.deepEqual(d.untouched, ['shop.sqlite: coupons']);
  }); }));
});

test('unique values never contain each other', () => {
  const all = Array.from({ length: 300 }, unique);
  assert.ok(all.every((a, i) => all.every((b, j) => i === j || !b.includes(a))));
});

test('text is found in other forms too, and other text is not', () => {
  const list = needles('abc123xyz0001', 'tu-abc123xyz0002', ['Ann-abc123xyz0001@test.example']);
  const mail = 'Ann-abc123xyz0001@test.example';
  assert.equal(findIn(`x ${mail.toUpperCase()}`, list), 'their text');
  for (const pad of ['', 'a', 'ab', 'abc']) assert.match(findIn(Buffer.from(`${pad}${mail} and more`).toString('base64'), list), /base64/);
  assert.match(findIn(`\\x${Buffer.from(mail).toString('hex')}`, list), /hex/);
  assert.match(findIn(createHash('md5').update(mail.toLowerCase()).digest('hex'), list), /md5 fingerprint/);
  assert.equal(findIn('ann-abc123xyz0003@test.example', list), undefined);
});

const snap = (o) => new Map(Object.entries(o).map(([k, v]) => [k, Array.isArray(v) ? { kind: 'table', rows: v } : v]));
const verdicts = (r) => Object.fromEntries(r.results.map((x) => [x.place, x.verdict]));
test('each kind of leftover gets the right verdict', () => {
  const mine = [['MINE', 'their text']], theirs = [['OTHER', 'x']];
  const before = snap({ gone: ['OTHER'], left: [], look: ['OTHER'], harm: ['OTHER'], never: [], broken: [], audit: [], counter: ['{"n":1}'] });
  const full = snap({ gone: ['OTHER', 'MINE'], left: ['MINE'], look: ['OTHER', 'MINE'], harm: ['OTHER', 'MINE'], never: [], broken: ['MINE'], audit: [], counter: ['{"n":2}'] });
  const after = snap({ gone: ['OTHER'], left: ['MINE'], look: ['OTHER', 'deleted user'], harm: [], never: [], broken: { kind: 'table', rows: [], error: 'locked' }, audit: ['removed MINE'], counter: ['{"n":1}'] });
  const r = compare({ before, full, after }, mine, theirs);
  assert.deepEqual(r.results.filter((x) => x.place === 'harm').map((x) => x.verdict), ['harm', 'gone']);
  assert.deepEqual(verdicts({ results: r.results.filter((x) => x.place !== 'harm') }), { gone: 'gone', left: 'left', look: 'look', broken: 'unchecked', audit: 'left' });
  assert.deepEqual(r.untouched, ['never', 'counter']);
  assert.deepEqual(r.results.find((x) => x.place === 'look').rows, ['deleted user']);
  assert.equal(verdicts(compare({ before, full, after }, mine, theirs, [{ where: 'left', reason: 'law' }])).left, 'kept');
});

test('files: code is ignored, new and packed files are read', async (t) => {
  const d = tmp(t);
  fs.writeFileSync(path.join(d, 'app.js'), 'MINE'); fs.mkdirSync(path.join(d, 'node_modules')); fs.writeFileSync(path.join(d, 'node_modules/x'), '');
  const p = places({ folders: [['', d]], commands: [{ name: 'cache', command: 'echo one && echo two' }, { name: 'bad', command: 'exit 3' }], output: () => 'line' });
  assert.deepEqual([...(await p.read()).keys()], ['cache', 'bad', "the app's own output"]);
  fs.writeFileSync(path.join(d, 'node_modules/x'), 'MINE'); fs.writeFileSync(path.join(d, 'old.log.gz'), zlib.gzipSync('MINE')); fs.writeFileSync(path.join(d, 'wide.txt'), Buffer.from('MINE', 'utf16le'));
  const s = await p.read();
  assert.deepEqual([s.get('old.log.gz').rows, s.get('wide.txt').rows, s.get('cache').rows], [['MINE'], ['MINE'], ['one', 'two']]);
  assert.ok(![...s.keys()].some((k) => /node_modules|app\.js/.test(k)));
  assert.match(s.get('bad').error, /command failed/);
});

test('wrong or unsafe deletion plans are refused', () => {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'samples/forget/plan.json'), 'utf8'));
  const no = (f, re) => assert.throws(() => checkPlan({ ...base, forget: { ...base.forget, ...f } }), re);
  no({ delete: undefined }, /delete is missing/);
  no({ databases: [{ type: 'postgres', url: 'postgres://u:p@db.mycompany.com/x' }] }, /on this computer/);
  no({ databases: [{ type: 'oracle', url: 'x://localhost' }] }, /unknown type/);
  no({ other: 'alice' }, /two different users/);
  no({ keep: [{ where: 'invoices' }] }, /where and reason/);
  assert.match(forgetRules(checkPlan(base)), /May stay:\n  invoices/);
});

test('the report never claims more than was tested, and escapes text from the app', () => {
  const d = (over) => ({ name: '<b>x', testedAt: '2026-01-01T00:00:00Z', person: 'alice', other: 'bob', doors: [], results: [{ place: 'a', kind: 'table', verdict: 'gone', why: 'nothing left', rows: [] }], untouched: [], cannotCheck: [], ...over });
  assert.equal(forgetHeadline(d()), 'No leftovers found in 1 place');
  assert.match(forgetHeadline(d({ untouched: ['t'] })), /but 1 place never held test data/);
  assert.equal(forgetHeadline(d({ results: [], untouched: ['t'], doors: [{ name: 'old session', verdict: 'gone', why: '' }] })), 'Nothing could be checked');
  const bad = d({ results: [{ place: 'a', kind: 'table', verdict: 'left', why: 'w', rows: ['</pre><script>1</script>'] }] });
  assert.ok(!/<script>|<b>x/.test(forgetHtml(bad)));
  assert.match(forgetText(bad), /does not prove that the app follows a privacy law/);
});

// Needs throwaway databases: TWOUSERS_TEST_POSTGRES and TWOUSERS_TEST_MYSQL hold their addresses.
for (const [type, env, client] of [['postgres', 'TWOUSERS_TEST_POSTGRES', (u, sql) => ['psql', ['-q', '-c', sql, u]]], ['mysql', 'TWOUSERS_TEST_MYSQL', (u, sql) => { const x = new URL(u); return ['mysql', ['-h', '127.0.0.1', '-P', x.port || '3306', '-u', x.username, `-p${x.password}`, x.pathname.slice(1), '-e', sql]]; }]]) {
  test(`reads ${type}`, { skip: !process.env[env] && `${env} is not set` }, async () => {
    const url = process.env[env], blob = type === 'postgres' ? 'bytea' : 'blob';
    const sql = (q) => { const r = spawnSync(...client(url, q), { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
    sql(`drop table if exists tu_orders, tu_files, tu_empty; create table tu_orders(id int, note text); create table tu_files(id int, data ${blob}); create table tu_empty(id int); insert into tu_orders values (1, 'OTHERone')`);
    const p = places({ databases: [{ type, url, name: 'db' }, { type, url: url.replace(/\/[^/]*$/, '/missing'), name: 'nodb' }] });
    const before = await p.read();
    sql("insert into tu_orders values (2, 'line one\nCREATE TABLE `x` MINEone'), (3, 'x'); insert into tu_files values (1, 'MINEone')");
    const full = await p.read();
    sql('delete from tu_orders where id = 2');
    const after = await p.read();
    const r = compare({ before, full, after }, needles('MINEone', 'MINEone'), needles('OTHERone', 'OTHERone'));
    assert.deepEqual(verdicts(r), { 'db: tu_orders': 'look', 'db: tu_files': 'left', nodb: 'unchecked' });
    assert.deepEqual(r.untouched, ['db: tu_empty']);
    sql('drop table tu_orders, tu_files, tu_empty');
  });
}
