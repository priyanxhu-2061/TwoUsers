import fs from 'node:fs';
import path from 'node:path';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const VERB = { read: 'see', change: 'change', delete: 'delete' };
export const LIMITS = 'This covers only the actions listed, on this copy of the app, with the access rules you confirmed. It does not prove that the app is secure.';

export const many = (x, one, more) => `${x} ${x === 1 ? one : more}`;
export const ul = (t, items) => (items.length ? `<h2>${t}</h2><ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');

export function count(results) {
  const n = { ok: 0, problem: 0, blocked: 0, unchecked: 0 };
  for (const r of results) for (const c of Object.values(r.cells)) n[c.verdict]++;
  return n;
}
export function headline(data) {
  const n = count(data.results), left = data.missing.length;
  if (n.problem) return `${many(n.problem, 'access problem', 'access problems')} found`;
  if (!n.ok) return 'Nothing could be checked';
  const open = [n.blocked && many(n.blocked, 'user is blocked who should not be', 'users are blocked who should not be'), n.unchecked && many(n.unchecked, 'test needs a look', 'tests need a look'), left && many(left, 'address was not tested', 'addresses were not tested')].filter(Boolean);
  return open.length ? `No access problems found, but ${open.join(' and ')}` : `No access problems found in ${n.ok} tests`;
}
export function sentences(results) {
  const out = [];
  for (const r of results) for (const [actor, c] of Object.entries(r.cells)) {
    if (c.verdict !== 'problem') continue;
    const said = Number(c.status) >= 400 ? `, even though the app answered ${c.status} as if it had refused` : '';
    out.push(`${actor === 'signed out' ? 'Someone who is not signed in' : actor} can ${VERB[r.effect]} ${/^[aeio]/i.test(r.resource) ? 'an' : 'a'} ${r.resource} that belongs to ${r.owner} (${r.action}: ${r.method} ${r.path})${said}.`);
  }
  return out;
}
const looks = (results) => results.flatMap((r) => Object.entries(r.cells).filter(([, c]) => c.why).map(([a, c]) => `${r.action} ${r.resource}, ${a}: ${c.why}.`));

export function table(data) {
  const rows = [['', ...data.everyone], ...data.results.map((r) => [`${r.action} ${r.resource} (${r.method} ${r.path})`, ...data.everyone.map((n) => r.cells[n].label)])];
  const w = rows[0].map((_, i) => Math.max(...rows.map((x) => x[i].length)));
  return rows.map((x) => x.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd()).join('\n');
}
const missed = (m) => `${m.method} ${m.path} at ${m.where.join(', ')}${m.found > 1 ? ` (${m.found} in the code, ${m.covered} in the plan)` : ''}`;

export function text(data) {
  const s = sentences(data.results), l = looks(data.results);
  return [headline(data), '', table(data), ...(s.length ? ['', 'Problems:', ...s.map((x) => `- ${x}`)] : []), ...(l.length ? ['', 'Needs a look:', ...l.map((x) => `- ${x}`)] : []),
    ...(data.missing.length ? ['', 'In the code, but not in the plan:', ...data.missing.map((m) => `- ${missed(m)}`)] : []),
    ...(data.notTested.length ? ['', 'Left out on purpose:', ...data.notTested.map((n) => `- ${n.method} ${n.path}: ${n.reason}`)] : []), '', LIMITS, ''].join('\n');
}

export function page({ title, date, head, mood, body, limits }) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>
body{margin:0;background:#f7f7f4;color:#1d2321;font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:900px;margin:0 auto;padding:40px 20px 64px}h1{font-size:1.8rem;margin:0;overflow-wrap:anywhere}h2{font-size:1.2rem;margin:36px 0 10px}
.meta{color:#5a645f}.head{font-size:1.35rem;font-weight:600;margin:24px 0;padding:18px 22px;background:#fff;border:2px solid;border-radius:8px}.head.bad{color:#a32a1c}.head.good{color:#12613c}.head.mid{color:#7a5200}
.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;background:#fff}th,td{text-align:left;padding:9px 12px;border:1px solid #d8ddd9;vertical-align:top}td small{display:block;color:#5a645f;font-family:ui-monospace,monospace;overflow-wrap:anywhere}
.problem{color:#a32a1c;font-weight:700}.ok{color:#12613c}.unchecked,.blocked{color:#7a5200;font-weight:600}li{margin:6px 0;overflow-wrap:anywhere}
details{background:#fff;border:1px solid #d8ddd9;border-radius:6px;margin:6px 0;padding:10px 14px}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:.8rem;background:#eef1ee;padding:12px}.limits{margin-top:36px;border-top:2px solid;padding-top:16px}
</style></head><body><main><h1>${esc(title)}</h1><div class="meta">${esc(date.slice(0, 10))}</div>
<div class="head ${mood}">${esc(head)}</div>${body}<p class="limits">${esc(limits)}</p></main></body></html>\n`;
}

export function html(data) {
  const s = sentences(data.results), l = looks(data.results), head = headline(data);
  return page({ title: `Access test: ${data.name}`, date: data.testedAt, head, mood: s.length ? 'bad' : /but|Nothing/.test(head) ? 'mid' : 'good', limits: LIMITS, body: `${ul('Problems', s)}
<h2>Who could do what</h2><div class="wrap"><table><tr><th>Action</th>${data.everyone.map((n) => `<th>${esc(n)}</th>`).join('')}</tr>${data.results.map((r) => `<tr><td>${esc(r.action)} ${esc(r.resource)}<small>${esc(r.method)} ${esc(r.path)}</small></td>${data.everyone.map((n) => `<td class="${r.cells[n].verdict}">${esc(r.cells[n].label)}</td>`).join('')}</tr>`).join('')}</table></div>
${ul('Needs a look', l)}${ul('In the code, but not tested', data.missing.map(missed))}${ul('Left out on purpose', data.notTested.map((n) => `${n.method} ${n.path}: ${n.reason}`))}
${s.length ? `<h2>Proof</h2>${data.results.flatMap((r) => Object.entries(r.cells).filter(([, c]) => c.verdict === 'problem').map(([a, c]) => `<details><summary>${esc(r.action)} ${esc(r.resource)}, ${esc(a)}</summary><pre>${esc(c.log)}</pre></details>`)).join('')}` : ''}
` });
}

export function writeReport(dir, data) {
  const ev = path.join(dir, 'evidence');
  fs.rmSync(ev, { recursive: true, force: true }); fs.mkdirSync(ev, { recursive: true });
  for (const r of data.results) fs.writeFileSync(path.join(ev, `${r.id.replace(/[^\w.-]+/g, '_')}.log`), Object.entries(r.cells).map(([a, c]) => `##### ${a}: ${c.label}${c.why ? ` (${c.why})` : ''}\n${c.log}\n`).join('\n'));
  fs.writeFileSync(path.join(dir, 'results.json'), `${JSON.stringify({ ...data, results: data.results.map((r) => ({ ...r, cells: Object.fromEntries(Object.entries(r.cells).map(([a, { log, ...c }]) => [a, c])) })) }, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'report.txt'), text(data));
  fs.writeFileSync(path.join(dir, 'report.html'), html(data));
}
