import fs from 'node:fs';
import path from 'node:path';
import { esc, many, page, ul } from './report.mjs';

export const FORGET_LIMITS = 'This covers only the places listed, on this copy of the app, with one test person. It does not look at backups or at data that other companies hold. It is not legal advice and does not prove that the app follows a privacy law.';
const LABEL = { left: 'STILL THERE', harm: 'TOO MUCH DELETED', look: 'look', kept: 'kept on purpose', gone: 'gone', unchecked: "can't check" };
const ORDER = Object.keys(LABEL);

const all = (d) => [...d.doors.map((x) => ({ place: x.name, ...x })), ...d.results].sort((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict));
export const forgetProblems = (d) => all(d).filter((r) => ['left', 'harm'].includes(r.verdict)).length;

export function forgetHeadline(d) {
  const n = (v) => all(d).filter((r) => r.verdict === v).length;
  const bad = [n('left') && `data or access left in ${many(n('left'), 'place', 'places')}`, n('harm') && `another person's data deleted in ${many(n('harm'), 'place', 'places')}`].filter(Boolean).join(', and ');
  if (bad) return bad[0].toUpperCase() + bad.slice(1);
  if (!d.results.some((r) => ['gone', 'kept', 'look'].includes(r.verdict))) return 'Nothing could be checked';
  const open = [n('kept') && `data kept on purpose in ${many(n('kept'), 'place', 'places')}`, n('look') && many(n('look'), 'place needs a look', 'places need a look'), n('unchecked') && many(n('unchecked'), 'place could not be read', 'places could not be read'), d.untouched.length && many(d.untouched.length, 'place never held test data', 'places never held test data'), d.cannotCheck.length && many(d.cannotCheck.length, 'place cannot be checked', 'places cannot be checked')].filter(Boolean);
  const base = `No leftovers found in ${many(n('gone'), 'place', 'places')}`;
  return open.length ? `${base}, but ${open.join(' and ')}` : base;
}

const untouched = 'Not tested, because the test person had no data there';
export function forgetText(d) {
  const rows = all(d).map((r) => [LABEL[r.verdict], r.place, r.why]);
  const w = [0, 1].map((i) => Math.max(0, ...rows.map((r) => r[i].length)));
  const part = (t, x) => (x.length ? ['', `${t}:`, ...x.map((y) => `- ${y}`)] : []);
  return [forgetHeadline(d), '', ...rows.map((r) => `${r[0].padEnd(w[0])}  ${r[1].padEnd(w[1])}  ${r[2]}`),
    ...part(untouched, d.untouched), ...part('Cannot be checked from here', d.cannotCheck.map((c) => `${c.name}: ${c.reason}`)), '', FORGET_LIMITS, ''].join('\n');
}

export function forgetHtml(d) {
  const cls = { left: 'problem', harm: 'problem', look: 'unchecked', unchecked: 'unchecked', kept: '', gone: 'ok' };
  const proof = d.results.filter((r) => r.rows.length);
  const head = forgetHeadline(d);
  return page({ title: `Deletion test: ${d.name}`, date: d.testedAt, head, mood: forgetProblems(d) ? 'bad' : /but|Nothing/.test(head) ? 'mid' : 'good', limits: FORGET_LIMITS, body: `
<h2>What was left after ${esc(d.person)} deleted the account</h2><div class="wrap"><table><tr><th>Place</th><th>Result</th><th>Details</th></tr>${all(d).map((r) => `<tr><td>${esc(r.place)}</td><td class="${cls[r.verdict]}">${esc(LABEL[r.verdict])}</td><td>${esc(r.why)}</td></tr>`).join('')}</table></div>
${ul(untouched, d.untouched)}${ul('Cannot be checked from here', d.cannotCheck.map((c) => `${c.name}: ${c.reason}`))}
${proof.length ? `<h2>What is still there</h2>${proof.map((r) => `<details><summary>${esc(r.place)}</summary><pre>${esc(r.rows.join('\n\n'))}</pre></details>`).join('')}` : ''}` });
}

export function writeForget(dir, d) {
  const { log, ...rest } = d;
  fs.writeFileSync(path.join(dir, 'forget-requests.log'), `${log}\n`);
  fs.writeFileSync(path.join(dir, 'forget.json'), `${JSON.stringify(rest, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'forget.txt'), forgetText(d));
  fs.writeFileSync(path.join(dir, 'forget.html'), forgetHtml(d));
}
