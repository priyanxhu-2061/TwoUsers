// Fills the app with one person's data, deletes the account, and looks for what is left.
// A second person stays, to notice when the deletion takes too much.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { signIn, unique, good } from './access.mjs';
import { fillIn } from './client.mjs';
import { UserError } from './errors.mjs';
import { setupEnv } from './server.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// base64 of a longer text that contains v, at each of the three ways it can line up.
const base64Inside = (v) => [0, 1, 2].map((o) => Buffer.concat([Buffer.alloc(o), Buffer.from(v)]).toString('base64').slice([0, 2, 3][o], Math.floor(((o + Buffer.byteLength(v)) * 8) / 6)));

export function needles(unique, marker, traces = []) {
  const n = [];
  for (const v of [unique, marker]) n.push([v, 'their text'], [Buffer.from(v).toString('hex'), 'their text, in hex'], ...base64Inside(v).map((b) => [b, 'their text, in base64', true]));
  for (const t of traces) for (const v of new Set([t, t.toLowerCase()])) for (const h of ['md5', 'sha1', 'sha256']) n.push([createHash(h).update(v).digest('hex'), `a ${h} fingerprint of ${t}`]);
  return n;
}
export function findIn(row, list) {
  const low = row.toLowerCase();
  return list.find(([v, , exact]) => (exact ? row.includes(v) : low.includes(v.toLowerCase())))?.[1];
}
// Where in the row: the columns if it has them, or the text around the match.
function where(row, list) {
  try {
    const o = JSON.parse(row);
    if (o && typeof o === 'object' && !Array.isArray(o)) return Object.entries(o).filter(([, v]) => findIn(typeof v === 'string' ? v : JSON.stringify(v) ?? '', list)).map(([k]) => k);
  } catch { /* not a row with columns */ }
  return [];
}

const extra = (now, base) => {
  const left = new Map();
  for (const r of base) left.set(r, (left.get(r) || 0) + 1);
  return now.filter((r) => { const n = left.get(r) || 0; if (n) left.set(r, n - 1); return !n; });
};
const EMPTY = { rows: [] };

// before: only the other person exists. full: with the person's data. after: once deleted.
export function compare({ before, full, after }, mine, theirs, keep = []) {
  const results = [], untouched = [];
  for (const place of new Set([...before.keys(), ...full.keys(), ...after.keys()])) {
    const [a, b, c] = [before, full, after].map((s) => s.get(place) || EMPTY);
    const kind = (after.get(place) || full.get(place) || before.get(place)).kind;
    const add = (verdict, why, rows = []) => results.push({ place, kind, verdict, why, rows: rows.slice(0, 5).map((r) => r.slice(0, 1500)) });
    const error = a.error || b.error || c.error;
    if (error) { add('unchecked', `could not read it: ${error}`); continue; }
    const count = (s, list) => s.rows.filter((r) => findIn(r, list)).length;
    if (kind !== 'output' && count(a, theirs) > count(c, theirs)) add('harm', "the other person's data is gone from here as well");
    const kept = keep.find((k) => place === k.where || place.endsWith(`: ${k.where}`) || (kind === 'file' && place.startsWith(`${k.where.replace(/\/$/, '')}/`)));
    const left = c.rows.filter((r) => findIn(r, mine));
    const what = [...new Set(left.map((r) => findIn(r, mine)))].join(', ');
    const rows = (n) => (kind === 'table' ? `${n} ${n === 1 ? 'row' : 'rows'}` : kind === 'output' ? `${n} ${n === 1 ? 'line' : 'lines'}` : 'the file');
    const more = c.rows.length - a.rows.length;
    if (left.length) {
      const cols = [...new Set(left.flatMap((r) => where(r, mine)))];
      const why = `${rows(left.length)} with ${what}${cols.length ? ` (in ${cols.join(', ')})` : ''}`;
      add(kept ? 'kept' : 'left', kept ? `${why}. Kept because: ${kept.reason}` : why, left);
    } else if (more > 0 && kind !== 'output') add(kept ? 'kept' : 'look', `${rows(more)} added for this person ${more === 1 || kind === 'file' ? 'is' : 'are'} still there, without their text${kept ? `. Kept because: ${kept.reason}` : ''}`, extra(c.rows, a.rows));
    else if (count(b, mine) || (kind !== 'output' && b.rows.length > a.rows.length)) add('gone', 'nothing left');
    else if (kind === 'table') untouched.push(place);
  }
  return { results, untouched };
}

export async function testForget(plan, places, { cwd, say = () => {} }) {
  const f = plan.forget, settle = () => wait(plan.app.settleMs || 700);
  const must = (r, what) => { if (r.problem) throw new UserError(`${what}: ${r.problem}`); return r; };
  const other = must(await signIn(plan, f.other), 'The test could not start');
  const otherMark = `tu-${unique()}`;
  must(await other.client.run(f.fill.filter((s) => !JSON.stringify(s).includes('{{other_')), { marker: otherMark }), `Could not create data for ${f.other}`);
  await settle();
  const before = await places.read();

  say(`creating data for ${f.person}`);
  const person = must(await signIn(plan, f.person), 'The test could not start').client;
  const marker = `tu-${unique()}`;
  const values = { marker, ...Object.fromEntries(Object.entries(other.client.vars).map(([k, v]) => [`other_${k}`, v])) };
  const filled = must(await person.run(f.fill, values), `Could not create data for ${f.person}`).saved;
  await settle();
  const full = await places.read();

  say(`deleting ${f.person}`);
  const all = { ...values, ...filled };
  must(await person.run(f.delete, all), `${f.person} could not delete the account`);
  for (const job of f.jobs) {
    const r = spawnSync(job, { cwd, shell: true, encoding: 'utf8', env: setupEnv(plan.app.env), timeout: 300000 });
    if (r.status !== 0) throw new UserError(`This job failed: ${job}\n${`${r.stdout || ''}${r.stderr || ''}`.slice(-2000)}`);
  }
  await wait(f.waitSeconds * 1000);

  // The old session and the old password must stop working.
  const doors = [];
  const check = plan.users[f.person].check;
  const inside = async () => { const r = await person.send(check); return good(r) && r.text.includes(String(fillIn(check.contains, person.vars))); };
  if (check) {
    doors.push((await inside()) ? { name: 'old session', verdict: 'left', why: `${f.person} is still signed in after the deletion` } : { name: 'old session', verdict: 'gone', why: 'no longer works' });
    if (f.signInAgain.length) {
      person.cookies.clear();
      const again = await person.run(f.signInAgain, all);
      Object.assign(person.vars, again.saved);
      doors.push(!again.problem && (await inside()) ? { name: 'sign in again', verdict: 'left', why: `${f.person} can still sign in after the deletion` } : { name: 'sign in again', verdict: 'gone', why: 'no longer works' });
    }
  }
  const after = await places.read();
  const traces = f.traces.map((t) => String(fillIn(t, { ...all, ...person.vars })));
  const { results, untouched } = compare({ before, full, after }, needles(person.vars.unique, marker, traces), needles(other.client.vars.unique, otherMark), f.keep);
  return { person: f.person, other: f.other, doors, results, untouched, cannotCheck: f.cannotCheck, log: person.log.join('\n') };
}
