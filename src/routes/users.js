import { db } from '../db.js';
import { fail, intId, readJson, str } from '../http.js';
import { dropUser } from '../live.js';
import { hashPassword, validatePassword, requireAdmin, publicUser, ROLES, normalizeSectors } from '../auth.js';

/** Perfil Técnico: valida o técnico escolhido (existe e não tem outro login). null = sem técnico. */
function techFor(v, userId = 0) {
  if (v === null || v === undefined || v === '' || v === false) return null;
  const id = intId(v);
  const t = db.prepare('SELECT id, name FROM technicians WHERE id = ?').get(id);
  if (!t) fail(400, 'Técnico não encontrado.');
  const other = db.prepare('SELECT name FROM users WHERE technician_id = ? AND id <> ?').get(id, userId);
  if (other) fail(409, `O técnico ${t.name} já está ligado ao usuário ${other.name}.`);
  return id;
}
const PROFILE_MSG = 'Marque pelo menos um perfil: Suporte, Agendamento, Marketing, Acesso total, Administrador ou Técnico.';
const TECH_ALONE = 'O perfil Técnico não pode ser combinado com outros perfis.';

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
    const password = validatePassword(b.password, { name, email });
    const role = ROLES.includes(b.role) ? b.role : 'member';
    const sectors = normalizeSectors(b.sectors);
    const techId = techFor(b.technician_id);
    if (techId && (role !== 'member' || sectors)) fail(400, TECH_ALONE);
    if (role === 'member' && !sectors && !techId) fail(400, PROFILE_MSG);
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) fail(409, 'Já existe um usuário com esse e-mail.');
    const { lastInsertRowid } = db.prepare('INSERT INTO users (name, email, password_hash, role, sectors, technician_id) VALUES (?,?,?,?,?,?)')
      .run(name, email, hashPassword(password), role, role === 'member' ? sectors : '', techId);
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
    const nextRole = b.role !== undefined ? (ROLES.includes(b.role) ? b.role : 'member') : target.role;
    const nextSectors = b.sectors !== undefined ? normalizeSectors(b.sectors) : target.sectors;
    const nextTech = b.technician_id !== undefined ? techFor(b.technician_id, id) : target.technician_id;
    if (nextTech && (nextRole !== 'member' || nextSectors)) fail(400, TECH_ALONE);
    if (nextRole === 'member' && !nextSectors && !nextTech) fail(400, PROFILE_MSG);
    if (b.technician_id !== undefined && nextTech !== target.technician_id) {
      db.prepare('UPDATE users SET technician_id = ? WHERE id = ?').run(nextTech, id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id); // troca de perfil Técnico: novo login
    }
    if (b.role !== undefined) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(nextRole, id);
    if (b.sectors !== undefined || b.role !== undefined) db.prepare('UPDATE users SET sectors = ? WHERE id = ?').run(nextRole === 'member' ? nextSectors : '', id);
    if (b.active !== undefined) {
      db.prepare('UPDATE users SET active = ? WHERE id = ?').run(b.active ? 1 : 0, id);
      if (!b.active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }
    if (b.password) {
      const fresh = db.prepare('SELECT name, email FROM users WHERE id = ?').get(id);
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(validatePassword(b.password, fresh)), id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }
    if (b.role !== undefined || b.sectors !== undefined || b.technician_id !== undefined || b.active === false) dropUser(id); // reavalia as permissões do canal em tempo real
    return { user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) };
  });
}
