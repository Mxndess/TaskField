// Gerenciamento de tokens de API pessoais (só pela sessão do navegador, nunca via outro token).
import { db } from '../db.js';
import { fail, intId, readJson, str } from '../http.js';
import { createApiToken } from '../auth.js';

const sessionOnly = (user) => { if (user.via === 'token') fail(403, 'Tokens só podem ser gerenciados pelo navegador, com login.'); };

export default function register(r) {
  r.get('/api/tokens', ({ user }) => {
    sessionOnly(user);
    return { tokens: db.prepare('SELECT id, name, prefix, created_at, last_used_at FROM api_tokens WHERE user_id = ? ORDER BY id DESC').all(user.id) };
  });

  r.post('/api/tokens', async ({ req, user }) => {
    sessionOnly(user);
    const b = await readJson(req);
    const name = str(b.name, 'nome', 80);
    if (db.prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?').get(user.id).n >= 20) fail(400, 'Limite de 20 tokens por usuário.');
    const token = createApiToken(user.id, name);
    return { token, info: db.prepare('SELECT id, name, prefix, created_at, last_used_at FROM api_tokens WHERE prefix = ? AND user_id = ? ORDER BY id DESC').get(token.slice(0, 10), user.id) };
  });

  r.delete('/api/tokens/:id', ({ params, user }) => {
    sessionOnly(user);
    const t = db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(intId(params.id));
    if (!t || (t.user_id !== user.id && user.role !== 'admin')) fail(404, 'Token não encontrado.');
    db.prepare('DELETE FROM api_tokens WHERE id = ?').run(t.id);
    return { ok: true };
  });
}
