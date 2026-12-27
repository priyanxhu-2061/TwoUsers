// A rough list of the addresses in the code, in any common language. It only serves to
// notice addresses that the plan forgot. It is not complete.
import fs from 'node:fs';
import path from 'node:path';
import { files } from './copy.mjs';

const CODE = /\.(js|mjs|cjs|ts|mts|tsx|py|go|java|kt|cs|php|rb|rs|ex|exs|scala)$/;
const V = 'get|post|put|patch|delete';
const Q = `["'\`]`;
const PATTERNS = [
  // app.get('/x'), @router.get("/x"), r.GET("/x"), Route::get('/x'), app.MapGet("/x"), #[get("/x")]
  [new RegExp(`(?:\\.|::|->|#\\[|Map)(${V})\\s*(?:<[^>()]*>)?\\(\\s*r?(${Q})(/?[^"'\`\\s]*)\\2`, 'gi'), (m) => [m[1], m[3]]],
  // @GetMapping("/x"), [HttpGet("x")]
  [new RegExp(`(?:@|\\[Http)(${V})(?:Mapping)?\\(\\s*(?:(?:value|path)\\s*=\\s*)?"([^"]*)"`, 'gi'), (m) => [m[1], m[2]]],
  // HandleFunc("GET /x"), or any table of routes written that way
  [/["'`](GET|POST|PUT|PATCH|DELETE)\s+(\/[^"'`\s]*)/g, (m) => [m[1], m[2]]],
  // Rails and Sinatra: get '/x'
  [/^\s*(get|post|put|patch|delete)\s+['"](\/?[^'"\s]*)['"]/gm, (m) => [m[1], m[2]]],
  // Flask: @app.route("/x", methods=["GET", "POST"])
  [/\.route\(\s*r?["']([^"']*)["']([^)]*)\)/g, (m) => [...(m[2].match(/\b(GET|POST|PUT|PATCH|DELETE)\b/g) || ['GET'])].map((v) => [v, m[1]])],
  // Django: path("x/<int:id>/", view)
  [/\bpath\(\s*r?["']([^"']*)["']\s*,\s*(?!include)/g, (m) => ['ANY', m[1]]],
  // Rails: resources :orders
  [/^\s*resources\s+:(\w+)/gm, (m) => [['GET', `/${m[1]}/:id`], ['PATCH', `/${m[1]}/:id`], ['DELETE', `/${m[1]}/:id`]]],
];

export const normal = (p) => `/${p}`.replace(/\?.*$/, '').replace(/\/+/g, '/').replace(/\/$/, '')
  .replace(/\{\{.*?\}\}|\{[^}]*\}|<[^>]*>|:[A-Za-z_]\w*\??|\$\{[^}]*\}/g, '{}') || '/';

export function findRoutes(root) {
  const out = [];
  for (const f of files(root)) {
    if (!CODE.test(f) || /(^|\/)(tests?|__tests__|spec|migrations)\/|\.(test|spec)\.|(^|\/)test_|_test\./.test(f)) continue;
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    for (const [re, get] of PATTERNS) for (const m of text.matchAll(re)) {
      const got = get(m);
      for (const [method, p] of Array.isArray(got[0]) ? got : [got]) {
        const route = { method: method.toUpperCase(), path: normal(p), where: `${f}:${text.slice(0, m.index).split('\n').length}` };
        if (route.path.includes('{}')) out.push(route); // only addresses that point at one record
      }
    }
  }
  return out.filter((r, i) => out.findIndex((x) => x.method === r.method && x.path === r.path && x.where === r.where) === i);
}

// Routes are often written without their prefix, so compare endings, and count how many share one.
export function notCovered(routes, plan) {
  const planned = [];
  const add = (method, p) => { const k = `${method} ${normal(p)}`; if (!planned.some((x) => x.k === k)) planned.push({ k, method, path: normal(p) }); };
  for (const r of plan.resources) for (const a of r.actions) add(a.method, a.path);
  for (const n of plan.notTested) add(n.method, n.path);
  const missing = [];
  const groups = new Map();
  for (const r of routes) { const k = `${r.method} ${r.path}`; groups.set(k, [...(groups.get(k) || []), r]); }
  for (const g of groups.values()) {
    const { method, path: p } = g[0];
    const n = planned.filter((x) => (x.method === method || method === 'ANY' || x.method === 'ANY') && (x.path === p || x.path.endsWith(p))).length;
    if (n < g.length) missing.push({ method, path: p, where: g.map((r) => r.where), found: g.length, covered: n });
  }
  return missing;
}
