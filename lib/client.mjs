// A small browser-like client: keeps cookies, fills in {{values}} and saves values from answers.
import { UserError } from './errors.mjs';

const fill = (text, vars, encode = (x) => x) => text.replace(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, (_, k) => {
  if (vars[k] === undefined) throw new UserError(`plan.json uses {{${k}}}, but nothing has saved that value yet.`);
  return encode(String(vars[k]));
});
export function fillIn(x, vars) {
  if (typeof x === 'string') {
    const whole = /^\{\{\s*([A-Za-z_]\w*)\s*\}\}$/.exec(x); // keeps numbers as numbers
    return whole && vars[whole[1]] !== undefined ? vars[whole[1]] : fill(x, vars);
  }
  if (Array.isArray(x)) return x.map((v) => fillIn(v, vars));
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, fillIn(v, vars)]));
  return x;
}
const dig = (obj, dotted) => dotted.split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);

export class Client {
  constructor(base, vars = {}, headers = {}) { this.base = base; this.vars = vars; this.headers = headers; this.cookies = new Map(); this.log = []; }

  async send(s, extra = {}, { lenient = false } = {}) {
    // {{my_x}} is always the sender's own value, even when the record has an "x" as well.
    const own = Object.fromEntries(Object.entries(this.vars).map(([k, v]) => [`my_${k}`, v]));
    const vars = { ...this.vars, ...extra, ...own };
    const loose = (o) => (lenient ? new Proxy(o, { get: (x, k) => x[k] ?? '' }) : o);
    const headers = { accept: 'application/json, text/html;q=0.9, */*;q=0.8' };
    // Lenient: a signed-out visitor sends the same request, with missing values left empty.
    const use = loose(vars);
    // A user's own headers never take values from the record, or one user could send another's token.
    for (const [k, v] of Object.entries(this.headers)) headers[k.toLowerCase()] = fill(String(v), this.vars);
    for (const [k, v] of Object.entries(s.headers || {})) headers[k.toLowerCase()] = fill(String(v), use);
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    let body;
    if (s.json !== undefined) { body = JSON.stringify(fillIn(s.json, use)); headers['content-type'] ??= 'application/json'; }
    if (s.form !== undefined) { body = new URLSearchParams(fillIn(s.form, use)).toString(); headers['content-type'] ??= 'application/x-www-form-urlencoded'; }
    let sent = body;
    if (s.multipart !== undefined) {
      const m = fillIn(s.multipart, use);
      body = new FormData();
      for (const [k, v] of Object.entries(m)) {
        if (v && typeof v === 'object') body.append(k, new Blob([v.base64 ? Buffer.from(v.base64, 'base64') : String(v.content ?? '')], { type: v.type || 'text/plain' }), v.filename || 'file.txt');
        else body.append(k, String(v));
      }
      sent = JSON.stringify(m);
    }
    const path = fill(s.path, use, encodeURIComponent);
    const r = { method: s.method, path, sent: `${decodeURIComponent(path)} ${sent || ''}`, status: 0, text: '', headers: '' };
    try {
      const res = await fetch(this.base + path, { method: s.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(30000) });
      r.status = res.status;
      r.headers = [...res.headers].map(([k, v]) => `${k}: ${v}`).join('\n');
      for (const c of res.headers.getSetCookie()) {
        const [, name, value] = /^\s*([^=;]+)=([^;]*)/.exec(c) || [];
        if (!name) continue;
        const gone = /;\s*max-age=(0|-\d+)\s*(;|$)/i.test(c) || new Date(/;\s*expires=([^;]+)/i.exec(c)?.[1] || '2999').getTime() < Date.now();
        if (gone) this.cookies.delete(name); else this.cookies.set(name, value);
      }
      r.text = await res.text();
    } catch (e) { r.error = e.cause?.code || e.name; }
    this.log.push(`${s.method} ${path}${sent ? `\n  ${sent}` : ''}\n  -> ${r.error || r.status} ${r.text.replace(/\s+/g, ' ').slice(0, 600)}`);
    r.saved = {};
    for (const [name, from] of s.save || []) {
      let v;
      if (from.json) { try { v = dig(JSON.parse(r.text), from.json); } catch { /* not JSON */ } }
      else v = new RegExp(from.match).exec(from.in === 'headers' ? r.headers : r.text)?.[1];
      if (v !== undefined && v !== null && typeof v !== 'object') r.saved[name] = v;
    }
    return r;
  }

  // Runs steps that must work. Returns the saved values, or says which step failed.
  async run(list, extra = {}, opts = {}) {
    const saved = {};
    for (const s of list) {
      const r = await this.send(s, { ...extra, ...saved }, opts);
      Object.assign(saved, r.saved);
      if (opts.lenient) continue;
      if (r.error || r.status >= 400) return { problem: `${r.method} ${r.path} answered ${r.error || r.status}` };
      const lost = (s.save || []).find(([n]) => r.saved[n] === undefined);
      if (lost) return { problem: `${r.method} ${r.path} did not return "${lost[0]}"` };
    }
    return { saved };
  }
}
