// A tiny notes API. BUGS=1 plants two access mistakes: anyone signed in can view any note,
// and can change any account.
import http from 'node:http';
const BUGS = process.env.BUGS === '1';
const users = new Map(), tokens = new Map(), notes = new Map();
let next = 1;
const routes = {
  'POST /signup': (q) => { const u = { id: next++, email: q.body.email, admin: q.body.email.startsWith('admin') }; users.set(u.id, u); const token = `t${Math.random().toString(36).slice(2)}`; tokens.set(token, u); return [201, { token, id: u.id }]; },
  'GET /me': (q) => [200, q.user],
  'GET /notes': (q) => [200, [...notes.values()].filter((n) => n.owner === q.user.id)],
  'POST /notes': (q) => { const n = { id: next++, owner: q.user.id, text: q.body.text }; notes.set(n.id, n); return [201, n]; },
  'GET /notes/:id': (q) => { const n = notes.get(q.id); return n && (BUGS || n.owner === q.user.id || q.user.admin) ? [200, n] : [404, {}]; },
  'PUT /notes/:id': (q) => { const n = notes.get(q.id); if (!n || n.owner !== q.user.id) return [404, {}]; n.text = q.body.text; return [200, n]; },
  'DELETE /notes/:id': (q) => { const n = notes.get(q.id); if (!n || (n.owner !== q.user.id && !q.user.admin)) return [404, {}]; notes.delete(q.id); return [204]; },
  'GET /users/:id': (q) => (users.has(q.id) && (q.id === q.user.id || q.user.admin) ? [200, users.get(q.id)] : [403, {}]),
  'PUT /users/:id': (q) => { if (!users.has(q.id) || (!BUGS && q.id !== q.user.id)) return [403, {}]; users.get(q.id).email = q.body.email; return [200, {}]; },
};
http.createServer(async (req, res) => {
  let raw = ''; for await (const d of req) raw += d;
  const [, base, id] = req.url.split('/');
  const user = tokens.get((req.headers.authorization || '').replace('Bearer ', ''));
  const key = `${req.method} /${base}${id ? '/:id' : ''}`;
  const run = routes[key];
  const [status, body] = !run ? [404, {}] : !user && key !== 'POST /signup' ? [401, {}] : run({ user, id: Number(id), body: raw ? JSON.parse(raw) : {} });
  res.writeHead(status, { 'content-type': 'application/json' }); res.end(body ? JSON.stringify(body) : '');
}).listen(process.env.PORT);
