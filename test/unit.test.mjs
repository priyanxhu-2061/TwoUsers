import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkEnv, copyApp, parseTarget, prepare, realServices, scanCopy } from '../lib/copy.mjs';
import { checkPlan, confirm, isConfirmed, readPlan, rulesTable } from '../lib/plan.mjs';
import { findRoutes, notCovered } from '../lib/routes.mjs';
import { startApp } from '../lib/server.mjs';
import { testAccess } from '../lib/access.mjs';
import { headline, html, text } from '../lib/report.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/twousers.mjs');
const tmp = (t) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tu-'))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const write = (d, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); } return d; };

// A small app whose behaviour each test can change.
async function world(t, change = {}) {
  const items = new Map(); let n = 1;
  const app = {
    signIn: (name) => [200, { token: name }], me: (who) => [who ? 200 : 401, { me: who }],
    view: (who, i) => (i && i.owner === who ? [200, i] : [404, {}]), put: (who, i, b) => { if (i?.owner !== who) return [403, {}]; i.text = b.text; return [200, i]; },
    del: (who, i) => { if (i?.owner !== who) return [403, {}]; items.delete(i.id); return [200, {}]; }, items, ...change,
  };
  const s = http.createServer(async (q, r) => {
    let raw = ''; for await (const d of q) raw += d;
    const b = raw ? JSON.parse(raw) : {}, who = (q.headers['x-token'] || '').split('-')[0] || null, id = q.url.split('/')[2], i = items.get(id);
    let out;
    if (q.url === '/in') out = app.signIn(b.name);
    else if (q.url === '/me') out = app.me(who, q.headers['x-token']);
    else if (q.method === 'POST') { const x = { id: String(n++), owner: who, text: b.text }; if (app.ids) x.id = b.text; items.set(x.id, x); out = [201, x]; }
    else if (!i && !app.ids && id !== undefined && q.method === 'GET' && !app.raw) out = [404, {}];
    else try { out = { GET: app.view, PUT: app.put, DELETE: app.del }[q.method](who, i, b, id, items); } catch (e) { out = [500, String(e)]; }
    r.statusCode = out[0]; r.end(typeof out[1] === 'string' ? out[1] : JSON.stringify(out[1]));
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  t.after(() => { s.closeAllConnections(); s.close(); });
  return `http://127.0.0.1:${s.address().port}`;
}
const user = (n) => ({ signIn: { method: 'POST', path: '/in', json: { name: `${n}-{{unique}}` }, save: { token: 'token' } }, headers: { 'x-token': '{{token}}' }, check: { path: '/me', contains: n } });
const plan = (url, over = {}) => ({ app: { start: 'x', url }, users: { alice: user('alice'), bob: user('bob') },
  resources: [{ name: 'item', create: { method: 'POST', path: '/items', json: { text: '{{marker}}' }, save: { id: 'id' } }, read: { path: '/items/{{id}}' },
    actions: [{ name: 'view', path: '/items/{{id}}', allow: ['alice'] }, { name: 'change', method: 'PUT', path: '/items/{{id}}', json: { text: '{{new}}' }, allow: ['alice'] }, { name: 'delete', method: 'DELETE', path: '/items/{{id}}', allow: ['alice'] }] }], ...over });
const go = async (p) => Object.fromEntries((await testAccess(checkPlan(p))).flatMap((r) => Object.entries(r.cells).map(([a, c]) => [`${r.action} ${a}`, c])));
const labels = (cells, who) => ['view', 'change', 'delete'].map((a) => cells[`${a} ${who}`].label);

test('a correct app passes', async (t) => {
  const c = await go(plan(await world(t)));
  assert.deepEqual([labels(c, 'alice'), labels(c, 'bob'), labels(c, 'signed out')], [['yes', 'yes', 'yes'], ['refused', 'refused', 'refused'], ['refused', 'refused', 'refused']]);
});

test('a refusal proves nothing when the user was never signed in', async (t) => {
  const c = await go(plan(await world(t, { me: (who) => [who === 'alice' ? 200 : 401, { me: who === 'alice' ? who : '' }] })));
  assert.deepEqual(labels(c, 'bob'), ["can't check", "can't check", "can't check"]);
  assert.match(c['view bob'].why, /could not prove that bob was signed in/);
  const d = await go(plan(await world(t, { signIn: (n) => (n.startsWith('bob') ? [500, {}] : [200, { token: n }]) })));
  assert.match(d['view bob'].why, /bob could not sign in/);
});

test('an app that refuses everybody does not pass', async (t) => {
  const c = await go(plan(await world(t, { del: () => [403, {}] })));
  assert.equal(c['delete bob'].label, "can't check");
  assert.equal(c['delete alice'].label, "can't check");
  assert.equal(c['view bob'].label, 'refused');
});

test('what happened counts, not the status code', async (t) => {
  const c = await go(plan(await world(t, {
    put: (who, i, b) => { if (i) i.text = b.text; return who === 'alice' ? [200, i] : [403, {}]; },
    del: (who, i, b, id, items) => { if (who === 'alice') items.delete(id); return [200, { ok: true }]; },
  })));
  assert.equal(c['change bob'].label, 'YES (problem)');
  assert.equal(c['change bob'].status, 403);
  assert.deepEqual([c['delete alice'].label, c['delete bob'].label], ['yes', 'refused']);
});

test('server errors and rate limits are not refusals', async (t) => {
  const c = await go(plan(await world(t, { view: (who, i) => (i?.owner === who ? [200, i] : who ? [500, {}] : [429, {}]) })));
  assert.deepEqual([c['view bob'].label, c['view signed out'].label], ["can't check", "can't check"]);
});

test('a leak inside an error answer is found, but repeating the address is not a leak', async (t) => {
  const leak = await go(plan(await world(t, { view: (who, i) => (i?.owner === who ? [200, i] : [403, `no access to ${i.text}`]) })));
  assert.equal(leak['view bob'].label, 'YES (problem)');
  const echo = await go(plan(await world(t, { ids: true, view: (who, i, b, id) => (i?.owner === who ? [200, i] : [404, `${id} not found`]) })));
  assert.equal(echo['view bob'].label, 'refused');
});

test('a normal answer about the record without its text needs a look', async (t) => {
  const c = await go(plan(await world(t, { view: (who, i) => [200, i.owner === who ? i : { id: i.id, owner: i.owner }] })));
  assert.equal(c['view bob'].label, 'look');
});

test("one user's token is never sent for another, even for account records", async (t) => {
  const seen = new Set();
  const url = await world(t, { raw: true, me: (who, token) => { seen.add(token); return [who ? 200 : 401, { me: token }]; }, view: (who, i, b, id) => { seen.add(`${who}>${id}`); return id.startsWith(who) ? [200, { id }] : [403, {}]; } });
  const c = await go(plan(url, { resources: [{ name: 'account', freshOwner: true, read: { path: '/users/{{token}}' }, actions: [{ name: 'view', path: '/users/{{token}}', allow: ['alice'] }] }] }));
  assert.deepEqual([c['view alice'].label, c['view bob'].label, c['view signed out'].label], ['yes', 'refused', 'refused']);
  assert.ok([...seen].some((x) => x.startsWith('bob>alice-')) && [...seen].some((x) => x.startsWith('null>alice-')));
});

test('someone who should have access but does not is reported', async (t) => {
  const p = plan(await world(t)); p.resources[0].actions[0].allow = ['alice', 'bob'];
  assert.equal((await go(p))['view bob'].label, 'BLOCKED');
});

test('plans that are wrong or unsafe are refused', () => {
  const ok = 'http://localhost:4000';
  const no = (p, re) => assert.throws(() => checkPlan(p), re);
  no(plan('https://shop.example.com'), /never tests live sites/);
  no(plan('http://localhost.evil.com'), /never tests live sites/);
  no({ ...plan(ok), app: { start: 'x', url: ok, cwd: '../other' } }, /inside the app/);
  no({ ...plan(ok), app: { start: 'x', url: ok, env: { DB: 'postgres://u:p@db.mycompany.com/x' } } }, /real service/);
  no({ ...plan(ok), app: { start: 'x', url: ok, env: { API: 'https://api.stripe.com' } } }, /api\.stripe\.com/);
  no({ ...plan(ok), users: { alice: user('alice') } }, /two users/);
  const p = plan(ok); p.resources[0].actions[0].allow = ['carol']; no(p, /unknown user "carol"/);
  const q = plan(ok); q.resources[0].actions[0].path = '//evil.com/x'; no(q, /single/);
  const r = plan(ok); delete r.resources[0].read; no(r, /needs "read"/);
  checkEnv({ DB: 'postgres://u:p@localhost:5432/test', URL: 'http://127.0.0.1:3000' });
});

test('changing the rules cancels the confirmation', (t) => {
  const d = write(tmp(t), { 'plan.json': JSON.stringify(plan('http://localhost:4000')) });
  assert.ok(!isConfirmed(readPlan(d)));
  confirm(d);
  const p = readPlan(d); assert.ok(isConfirmed(p));
  p.resources[0].actions[0].allow.push('bob'); assert.ok(!isConfirmed(p));
  assert.match(rulesTable(checkPlan(p)), /view item \(GET \/items\/\{\{id\}\}\)\s+yes\s+yes\s+no/);
});

test('the copy leaves out keys, databases and links', (t) => {
  const from = write(tmp(t), { 'app.js': '', '.env': 'K=1', '.env.local': 'K=1', '.env.example': 'K=', 'data/dev.sqlite3': 'x', 'cert.pem': 'x', 'node_modules/a/i.js': '', 'env/settings.py': '', 'my/pyvenv.cfg': '', 'my/x.py': '' });
  fs.symlinkSync('/etc/passwd', path.join(from, 'link'));
  const to = tmp(t);
  assert.deepEqual(copyApp(from, to).sort(), ['.env', '.env.local', 'cert.pem', 'data/dev.sqlite3', 'link (link)'].map(path.normalize).sort());
  assert.deepEqual(fs.readdirSync(to, { recursive: true }).filter((f) => fs.statSync(path.join(to, f)).isFile()).sort(), ['.env.example', 'app.js', path.join('env', 'settings.py')].sort());
  assert.throws(() => prepare(from, path.join(from, 'out')), /cannot be inside/);
});

test('a folder that TwoUsers did not make is never replaced', (t) => {
  const from = write(tmp(t), { 'shop/a.js': '' }), out = write(tmp(t), { 'shop/app/mine.txt': 'keep' });
  assert.throws(() => prepare(path.join(from, 'shop'), out), /not made by TwoUsers/);
  assert.ok(fs.existsSync(path.join(out, 'shop/app/mine.txt')));
  const one = write(tmp(t), { 'shop/a.js': '' }), two = write(tmp(t), { 'shop/b.js': '' }), o = tmp(t);
  prepare(path.join(one, 'shop'), o);
  assert.throws(() => prepare(path.join(two, 'shop'), o), /another app/);
  assert.equal(fs.readFileSync(path.join(o, 'shop/.gitignore'), 'utf8'), '*\n');
});

test('real databases and live keys in the code are noticed, without showing them', (t) => {
  const key = `sk_live_${'aB3'.repeat(8)}`;
  assert.equal(realServices(`x = "mongodb+srv://u:p@c0.abc.mongodb.net/x"\nk="${key}"`).map((r) => r.line).includes(2), true);
  assert.deepEqual(realServices('postgres://u:p@localhost/x redis://cache:6379 mysql://root@db/x postgres://u:p@db.example.com/x'), []);
  const d = write(tmp(t), { 'a.js': `\nconst k='${key}'`, 'README.md': key });
  assert.deepEqual(scanCopy(d), ['a.js:2  key that looks live']);
});

test('GitHub links are recognised, other sites are not', () => {
  assert.equal(parseTarget('github.com/a/b.git').url, 'https://github.com/a/b');
  for (const x of ['https://evil.com/a/b', '--upload-pack=x', 'https://github.com/a/..']) assert.throws(() => parseTarget(x));
});

test('finds addresses in many languages and notices ones missing from the plan', (t) => {
  const d = write(tmp(t), {
    'a.js': "router.get('/orders/:id', x); app.get('/health', x)", 'b.py': '@app.delete("/orders/{order_id}")\n@bp.route("/n/<int:id>", methods=["GET", "POST"])\npath("books/<int:pk>/", v)',
    'c.go': 'r.PUT("/items/:id", h)\nhttp.HandleFunc("PATCH /things/{id}", h)', 'D.java': '@GetMapping("/users/{id}")', 'E.cs': '[HttpDelete("carts/{id}")]\napp.MapPost("/pay/{id}", h)',
    'f.php': "Route::put('/posts/{post}', [P::class, 'u']);", 'g.rb': "get '/songs/:id', to: 'x'\n  resources :films", 'h.rs': '#[get("/r/{id}")]', 'test_x.py': '@app.get("/no/{id}")',
  });
  const found = findRoutes(d).map((r) => `${r.method} ${r.path}`).sort();
  assert.deepEqual(found, ['ANY /books/{}', 'DELETE /carts/{}', 'DELETE /films/{}', 'DELETE /orders/{}', 'GET /films/{}', 'GET /n/{}', 'GET /orders/{}', 'GET /r/{}', 'GET /songs/{}', 'GET /users/{}', 'PATCH /films/{}', 'PATCH /things/{}', 'POST /n/{}', 'POST /pay/{}', 'PUT /items/{}', 'PUT /posts/{}'].sort());
  const p = { resources: [{ actions: [{ method: 'GET', path: '/api/orders/{{id}}' }] }], notTested: [{ method: 'ANY', path: '/films/{id}', reason: 'x' }] };
  const missing = notCovered(findRoutes(d), p).map((m) => `${m.method} ${m.path}`);
  assert.ok(!missing.includes('GET /orders/{}') && !missing.includes('GET /films/{}') && missing.includes('DELETE /orders/{}'));
  assert.equal(notCovered([{ method: 'GET', path: '/{}', where: 'a:1' }, { method: 'GET', path: '/{}', where: 'b:1' }], { ...p, notTested: [] })[0].covered, 1);
});

test("the app does not get the tester's keys, and a busy address is refused", async (t) => {
  process.env.STRIPE_SECRET_KEY = 'private'; t.after(() => delete process.env.STRIPE_SECRET_KEY);
  const d = write(tmp(t), { 'a.js': "require('http').createServer((q,r)=>r.end(String(process.env.STRIPE_SECRET_KEY)+require('os').homedir())).listen(4871,'127.0.0.1')" });
  const app = { start: 'node a.js', url: 'http://127.0.0.1:4871', ready: '/', env: {}, waitSeconds: 20 };
  const s = await startApp(app, d, path.join(d, 'home'));
  try {
    assert.equal(await (await fetch(app.url)).text(), `undefined${path.join(d, 'home')}`);
    await assert.rejects(startApp(app, d, path.join(d, 'home')), /already running/);
  } finally { s.stop(); }
  await new Promise((r) => setTimeout(r, 200));
  await assert.rejects(fetch(app.url));
  await assert.rejects(startApp({ ...app, start: 'node -e "console.log(123);process.exit(1)"' }, d, path.join(d, 'home')), /stopped before it was ready[\s\S]*123/);
});

test('the command refuses to run without agreement', (t) => {
  const out = tmp(t), src = write(tmp(t), { 'x/a.js': '' });
  spawnSync('node', [CLI, 'prepare', path.join(src, 'x'), '--out', out]);
  const dir = path.join(out, 'x');
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan('http://localhost:4872')));
  const run = (...a) => spawnSync('node', [CLI, 'access', '--run', dir, ...a], { encoding: 'utf8' });
  assert.match(run().stderr, /--allow-code/);
  assert.match(run('--allow-code').stderr, /not confirmed/);
});

test('the report never claims more than was tested, and escapes text from the app', () => {
  const cell = (verdict, label, x = {}) => ({ verdict, label, log: '</pre><script>1</script>', ...x });
  const data = (cells, missing = []) => ({ name: '<b>x', testedAt: '2026-01-01T00:00:00Z', everyone: Object.keys(cells), missing, notTested: [], results: [{ id: 'a.view', resource: 'a', action: 'view', method: 'GET', path: '/', effect: 'read', owner: 'alice', cells }] });
  assert.equal(headline(data({ alice: cell('ok', 'yes'), bob: cell('ok', 'refused') })), 'No access problems found in 2 tests');
  assert.match(headline(data({ alice: cell('ok', 'yes'), bob: cell('unchecked', 'look', { why: 'w' }) })), /but 1 test needs a look/);
  assert.match(headline(data({ alice: cell('ok', 'yes') }, [{ method: 'GET', path: '/x/{}', where: ['a:1'], found: 1, covered: 0 }])), /1 address was not tested/);
  assert.equal(headline(data({ alice: cell('unchecked', "can't check", { why: 'w' }) })), 'Nothing could be checked');
  const bad = data({ alice: cell('ok', 'yes'), bob: cell('problem', 'YES (problem)', { status: 200 }) });
  assert.ok(!/<script>|<b>x/.test(html(bad)));
  assert.match(text(bad), /does not prove that the app is secure/);
});
