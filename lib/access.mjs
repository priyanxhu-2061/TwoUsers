// Tries every action as every user, on a fresh record each time, and looks at what really
// happened to the data instead of trusting the status code.
import { Client, fillIn } from './client.mjs';
import { SIGNED_OUT } from './plan.mjs';

const RUN = Date.now().toString(36);
let counter = 0;
// Always the same length, so that one value is never the beginning of another.
export const unique = () => `${RUN}${(counter++).toString(36).padStart(4, '0')}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export async function signIn(plan, name) {
  const id = unique();
  const u = plan.users[name];
  const c = new Client(plan.app.url, { unique: id }, {});
  const r = await c.run(u.signIn);
  if (r.problem) return { client: c, problem: `${name} could not sign in: ${r.problem}` };
  Object.assign(c.vars, r.saved);
  c.headers = u.headers;
  return { client: c };
}

const has = (r, marker) => r.text.includes(marker);
export const good = (r) => !r.error && r.status >= 200 && r.status < 300;
const gone = (r, marker) => !r.error && (r.status === 404 || r.status === 410 || (good(r) && !has(r, marker)));

// Is this user really signed in? Otherwise "refused" would prove nothing.
async function provenSession(plan, name, session, resource) {
  const u = plan.users[name], c = session.client;
  if (u.check) {
    const r = await c.send(u.check);
    return good(r) && r.text.includes(String(fillIn(u.check.contains, c.vars)));
  }
  if (resource.freshOwner || !resource.read) return false;
  const marker = `tu-${unique()}`;
  const made = await c.run(resource.create, { marker });
  if (made.problem) return false;
  const r = await c.send(resource.read, { marker, ...made.saved }).catch(() => null);
  return Boolean(r && good(r) && has(r, marker));
}

async function tryOnce(plan, resource, action, actor, sessions) {
  let owner = sessions[resource.owner];
  const marker = `tu-${unique()}`, fresh = `tu-${unique()}`;
  const log = [];
  const note = (who, c, from) => { for (const l of c.log.slice(from)) log.push(`[${who}] ${l}`); };
  const done = (x) => ({ ...x, log: log.join('\n') });

  if (resource.freshOwner) {
    owner = await signIn(plan, resource.owner);
    note(resource.owner, owner.client, 0);
    if (owner.problem) return done({ unsure: owner.problem });
  }
  let at = owner.client.log.length;
  const made = await owner.client.run(resource.create, { marker });
  note(resource.owner, owner.client, at);
  if (made.problem) return done({ unsure: `could not create a test ${resource.name}: ${made.problem}` });
  // For an account, the owner's own details are the private data.
  const secret = resource.create.length ? marker : owner.client.vars.unique;
  const record = { ...(resource.freshOwner ? owner.client.vars : {}), marker, new: fresh, ...made.saved };

  const reader = resource.reader === resource.owner ? owner : sessions[resource.reader];
  const look = async () => { const n = reader.client.log.length; const r = await reader.client.send(resource.read, record); note(`${resource.reader}, to see the result`, reader.client, n); return r; };
  let before, steady;
  if (action.effect !== 'read') {
    before = await look();
    if (!good(before) || !has(before, secret)) return done({ unsure: `could not see the test ${resource.name} before trying (${before.error || before.status})` });
    steady = (await look()).text === before.text;
  }

  const lenient = actor === SIGNED_OUT;
  const who = lenient ? new Client(plan.app.url, { unique: unique() }) : (actor === resource.owner ? owner : sessions[actor]).client;
  at = who.log.length;
  const pre = await who.run(action.before, record, { lenient });
  if (pre.problem && !lenient) {
    note(actor, who, at);
    // Being refused on the way is a refusal, unless this user should get through.
    return done(action.allow.includes(actor) ? { unsure: `a step before it failed: ${pre.problem}` } : { happened: false, status: 'refused earlier' });
  }
  const r = await who.send(action, { ...record, ...pre.saved }, { lenient });
  note(actor, who, at);
  const base = { status: r.error || r.status };

  if (action.effect === 'read') {
    // An error page that only repeats what we sent is not a leak.
    if (has(r, secret) && (good(r) || !r.sent.includes(secret))) return done({ ...base, happened: true });
    if (r.error || r.status >= 500 || r.status === 429) return done({ ...base, unsure: `the app answered ${base.status}` });
    // A list that leaves the record out is right. A page about this very record should have been refused.
    const asked = Object.entries(record).some(([k, v]) => k !== 'new' && r.sent.includes(String(v)) && new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`).test(JSON.stringify([action.path, action.json, action.form, action.multipart])));
    if (asked && good(r) && r.text.trim()) return done({ ...base, happened: false, odd: 'it answered normally, but without the private text. Check what it shows' });
    return done({ ...base, happened: false, hidden: good(r) });
  }
  if (plan.app.settleMs) await wait(plan.app.settleMs);
  const after = await look();
  if (action.effect === 'delete') {
    if (gone(after, secret)) return done({ ...base, happened: true });
    if (!good(after)) return done({ ...base, unsure: `could not see the result (${after.error || after.status})` });
  } else {
    if (has(after, fresh) || (good(after) && !has(after, secret)) || after.status === 404 || after.status === 410) return done({ ...base, happened: true });
    if (!good(after)) return done({ ...base, unsure: `could not see the result (${after.error || after.status})` });
    if (after.text !== before.text) return done(steady ? { ...base, happened: true } : { ...base, unsure: 'the record changes by itself, so we cannot tell. Put {{new}} in the request' });
  }
  if (r.error || r.status >= 500 || r.status === 429) return done({ ...base, unsure: `the app answered ${base.status}` });
  return done({ ...base, happened: false });
}

export async function testAccess(plan, onResult = () => {}) {
  const sessions = {};
  for (const n of Object.keys(plan.users)) sessions[n] = await signIn(plan, n);
  const results = [];
  for (const resource of plan.resources) {
    const proven = { [SIGNED_OUT]: true };
    for (const n of Object.keys(plan.users)) proven[n] = !sessions[n].problem && (n === resource.owner || await provenSession(plan, n, sessions[n], resource));
    for (const action of resource.actions) {
      const cells = {};
      for (const actor of plan.everyone) {
        const problem = sessions[resource.owner].problem || sessions[resource.reader].problem || sessions[actor]?.problem;
        cells[actor] = problem ? { unsure: problem, log: (sessions[actor] || sessions[resource.owner]).client.log.join('\n') } : await tryOnce(plan, resource, action, actor, sessions);
      }
      // Someone who is allowed must succeed. If nobody can, a refusal means nothing.
      const works = action.allow.some((n) => cells[n].happened);
      for (const actor of plan.everyone) cells[actor] = { ...cells[actor], ...judge(cells[actor], { allowed: action.allow.includes(actor), works, proven: proven[actor], actor }) };
      const result = { id: `${resource.name}.${action.name}`, resource: resource.name, action: action.name, method: action.method, path: action.path, effect: action.effect, owner: resource.owner, allow: action.allow, cells };
      results.push(result);
      onResult(result);
    }
  }
  return results;
}

export function judge(cell, { allowed, works, proven, actor }) {
  if (cell.happened) return allowed ? { verdict: 'ok', label: 'yes' } : { verdict: 'problem', label: 'YES (problem)' };
  if (cell.unsure) return { verdict: 'unchecked', label: "can't check", why: cell.unsure };
  if (allowed) return works ? { verdict: 'blocked', label: 'BLOCKED', why: 'should be able to do this, but could not' } : { verdict: 'unchecked', label: "can't check", why: 'nobody who is allowed could do this, so the request in the plan may be wrong' };
  if (!works) return { verdict: 'unchecked', label: "can't check", why: 'nobody who is allowed could do this, so a refusal proves nothing' };
  if (!proven) return { verdict: 'unchecked', label: "can't check", why: `could not prove that ${actor} was signed in, so a refusal proves nothing. Add a "check" for this user` };
  if (cell.odd) return { verdict: 'unchecked', label: 'look', why: cell.odd };
  return { verdict: 'ok', label: cell.hidden ? 'not shown' : 'refused' };
}
