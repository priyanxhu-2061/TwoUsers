// The plan says how to start the app, how its test users sign in, and who may do what.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { UserError } from './errors.mjs';
import { checkEnv } from './copy.mjs';

export const SIGNED_OUT = 'signed out';
export const EFFECTS = ['read', 'change', 'delete'];
const bad = (m) => { throw new UserError(`plan.json: ${m}`); };
const list = (x) => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

function step(s, where) {
  if (!s || typeof s !== 'object') bad(`${where} must be a request.`);
  const method = (s.method || 'GET').toUpperCase();
  if (!METHODS.includes(method)) bad(`${where} has an unknown method: ${s.method}`);
  if (typeof s.path !== 'string' || !s.path.startsWith('/') || s.path.startsWith('//')) bad(`${where} needs a path that starts with a single "/".`);
  if (s.json !== undefined && s.form !== undefined) bad(`${where} cannot have both json and form.`);
  const save = Object.entries(s.save || {}).map(([name, from]) => {
    if (!/^[A-Za-z_]\w*$/.test(name)) bad(`${where} saves a value with an invalid name: ${name}`);
    const f = typeof from === 'string' ? { json: from } : from;
    if (f.match) try { new RegExp(f.match); } catch { bad(`${where} has an invalid pattern for ${name}.`); }
    if (!f.json && !f.match) bad(`${where} must say where ${name} comes from (json or match).`);
    return [name, f];
  });
  return { method, path: s.path, headers: s.headers || {}, json: s.json, form: s.form, save };
}
const steps = (x, where) => list(x).map((s, i) => step(s, `${where} step ${i + 1}`));

export function readPlan(dir) {
  const file = path.join(dir, 'plan.json');
  if (!fs.existsSync(file)) throw new UserError(`There is no plan yet. Write ${file} first.`);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return bad(`not valid JSON (${e.message})`); }
}

export function checkPlan(raw) {
  const { app, users, resources } = raw;
  if (!app?.start) bad('app.start is missing: the command that starts the app.');
  let url; try { url = new URL(app.url); } catch { bad('app.url is missing or invalid, such as "http://localhost:4000".'); }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) bad('app.url must be an http address on this computer. TwoUsers never tests live sites.');
  checkEnv(app.env);
  const cwd = app.cwd || '.';
  if (path.isAbsolute(cwd) || path.normalize(cwd).startsWith('..')) bad('app.cwd must be a folder inside the app.');
  const names = Object.keys(users || {});
  if (names.length < 2) bad('at least two users are needed.');
  if (names.includes(SIGNED_OUT)) bad(`"${SIGNED_OUT}" is reserved.`);
  const u = Object.fromEntries(names.map((n) => [n, {
    signIn: steps(users[n].signIn, `users.${n}.signIn`), headers: users[n].headers || {},
    check: users[n].check && { ...step(users[n].check, `users.${n}.check`), contains: users[n].check.contains || bad(`users.${n}.check needs "contains": text that only this user would see.`) },
  }]));
  const everyone = [...names, SIGNED_OUT];
  if (!list(resources).length) bad('there is nothing to test (resources).');
  const ids = new Set();
  const res = resources.map((r) => {
    if (!r.name) bad('a resource has no name.');
    const owner = r.owner || names[0];
    if (!u[owner]) bad(`${r.name}: unknown owner "${owner}".`);
    const create = steps(r.create, `${r.name}.create`);
    if (!create.length && !r.freshOwner) bad(`${r.name} needs "create" steps, or "freshOwner": true if the record is the user's own account.`);
    const read = r.read && step(r.read, `${r.name}.read`);
    const actions = list(r.actions).map((a) => {
      const where = `${r.name}.${a.name}`;
      if (!a.name) bad(`${r.name} has an action without a name.`);
      if (ids.has(where)) bad(`${where} appears twice.`);
      ids.add(where);
      const s = step(a, where);
      const effect = a.effect || (['GET', 'HEAD'].includes(s.method) ? 'read' : s.method === 'DELETE' ? 'delete' : 'change');
      if (!EFFECTS.includes(effect)) bad(`${where}: effect must be ${EFFECTS.join(', ')}.`);
      if (effect !== 'read' && !read) bad(`${r.name} needs "read", so we can see what really happened after "${a.name}".`);
      if (!Array.isArray(a.allow) || !a.allow.length) bad(`${where} must list who may do it (allow).`);
      for (const n of a.allow) if (!everyone.includes(n)) bad(`${where}: unknown user "${n}" in allow.`);
      return { ...s, name: a.name, effect, allow: a.allow, before: steps(a.before, `${where}.before`), why: a.why };
    });
    if (!actions.length) bad(`${r.name} has no actions.`);
    return { name: r.name, owner, freshOwner: Boolean(r.freshOwner), create, read, reader: r.reader || owner, actions };
  });
  for (const r of res) if (!u[r.reader]) bad(`${r.name}: unknown reader "${r.reader}".`);
  const notTested = list(raw.notTested).map((n) => { if (!n.path || !n.reason) bad('every notTested entry needs a path and a reason.'); return { method: (n.method || 'ANY').toUpperCase(), path: n.path, reason: n.reason }; });
  return { app: { setup: list(app.setup), start: app.start, stop: app.stop, cwd, url: url.origin, ready: app.ready || '/', env: app.env || {}, waitSeconds: Number(app.waitSeconds) || 60, settleMs: Number(app.settleMs) || 0 }, users: u, everyone, resources: res, notTested };
}

export const planHash = (raw) => createHash('sha256').update(JSON.stringify({ ...raw, confirmed: undefined })).digest('hex').slice(0, 16);
export const isConfirmed = (raw) => raw.confirmed === planHash(raw);
export function confirm(dir) {
  const raw = readPlan(dir);
  checkPlan(raw);
  fs.writeFileSync(path.join(dir, 'plan.json'), `${JSON.stringify({ ...raw, confirmed: planHash(raw) }, null, 2)}\n`);
}

export function rulesTable(plan) {
  const rows = [['', ...plan.everyone]];
  for (const r of plan.resources) for (const a of r.actions) rows.push([`${a.name} ${r.name} (${a.method} ${a.path})`, ...plan.everyone.map((n) => (a.allow.includes(n) ? 'yes' : 'no'))]);
  const w = rows[0].map((_, i) => Math.max(...rows.map((x) => x[i].length)));
  return rows.map((x) => x.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd()).join('\n');
}
