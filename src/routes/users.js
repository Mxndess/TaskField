import { db } from '../db.js';
import { fail, intId, readJson, str } from '../http.js';
import { hashPassword, validatePassword, requireAdmin, publicUser, ROLES } from '../auth.js';

export default function register(r) {
  // Todos os usuários logados podem ver a lista (para atribuir tarefas).
  r.get('/api/users', () => ({
    users: db.prepare('SELECT * FROM users ORDER BY active DESC, name').all().map(publicUser),
  }));

  r.post('/api/users', async ({ req, user }) => {
    requireAdmin(user);
    const b = await readJson(req);
    const name = str(b.name, 'nome', 120);
    const email = str(b.email, 'e-mail', 200).toLowerCase();
    const password = validatePassword(b.password);
    const role = ROLES.includes(b.role) ? b.role : 'member';
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) fail(409, 'Já existe um usuário com esse e-mail.');
    const { lastInsertRowid } = db.prepare('INSERT INTO users (name, email, password_hash, role, marketing) VALUES (?,?,?,?,?)')
      .run(name, email, hashPassword(password), role, b.marketing ? 1 : 0);
    return { user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid)) };
  });

  r.patch('/api/users/:id', async ({ req, user, params }) => {
    requireAdmin(user);
    const id = intId(params.id);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!target) fail(404, 'Usuário não encontrado.');
    const b = await readJson(req);

    const demoting = (b.role !== undefined && b.role !== 'admin' && target.role === 'admin') || (b.active === false && target.role === 'admin');
    if (demoting) {
      const admins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;
      if (admins <= 1) fail(400, 'É preciso manter pelo menos um administrador ativo.');
    }

    if (b.name !== undefined) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(str(b.name, 'nome', 120), id);
    if (b.email !== undefined) {
      const email = str(b.email, 'e-mail', 200).toLowerCase();
      if (db.prepare('SELECT 1 FROM users WHERE email = ? AND id <> ?').get(email, id)) fail(409, 'Já existe um usuário com esse e-mail.');
      db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, id);
    }
    if (b.marketing !== undefined) db.prepare('UPDATE users SET marketing = ? WHERE id = ?').run(b.marketing ? 1 : 0, id);
    if (b.role !== undefined) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(ROLES.includes(b.role) ? b.role : 'member', id);
    if (b.active !== undefined) {
      db.prepare('UPDATE users SET active = ? WHERE id = ?').run(b.active ? 1 : 0, id);
      if (!b.active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }
    if (b.password) {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(validatePassword(b.password)), id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }
    return { user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) };
  });
}
