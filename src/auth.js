// Autenticação: senhas com scrypt (crypto nativo) e sessões em cookie HttpOnly.
import { scryptSync, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { db } from './db.js';
import { fail } from './http.js';

const SESSION_DAYS = 14;
export const COOKIE = 'ep_session';

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(expected, actual);
}

export function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) fail(400, 'A senha deve ter pelo menos 8 caracteres.');
  return pw;
}

export function createSession(userId) {
  const token = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(token, userId, expires);
  return token;
}

export function sessionCookie(token, req) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '';
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}

export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((p) => p.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, v.join('=')]));
}

export function getSessionToken(req) {
  return parseCookies(req.headers.cookie)[COOKIE] || null;
}

// ---------- Tokens de API ----------
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export function createApiToken(userId, name) {
  const token = 'ep_' + randomBytes(24).toString('hex');
  db.prepare('INSERT INTO api_tokens (user_id, name, token_hash, prefix) VALUES (?,?,?,?)')
    .run(userId, name, sha256(token), token.slice(0, 10));
  return token;
}

function bearerUser(req) {
  const m = /^Bearer\s+(ep_[a-f0-9]{48})$/i.exec(req.headers.authorization || '');
  if (!m) return null;
  const row = db.prepare(`SELECT u.id, u.name, u.email, u.role, u.marketing, t.id AS token_id FROM api_tokens t
    JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND u.active = 1`).get(sha256(m[1]));
  if (!row) return null;
  db.prepare("UPDATE api_tokens SET last_used_at = datetime('now') WHERE id = ?").run(row.token_id);
  const { token_id, ...user } = row;
  return { ...user, via: 'token' };
}

/** Retorna o usuário logado (ou null). Aceita cookie de sessão ou "Authorization: Bearer ep_...". */
export function currentUser(req) {
  if (req.headers.authorization) return bearerUser(req);
  const token = getSessionToken(req);
  if (!token) return null;
  const row = db.prepare(`
    SELECT u.id, u.name, u.email, u.role, u.marketing, s.expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND u.active = 1`).get(token);
  if (!row) return null;
  if (row.expires_at < new Date().toISOString()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  const { expires_at, ...user } = row;
  return user;
}

export function destroySession(req) {
  const token = getSessionToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

export function requireAdmin(user) {
  if (user.role !== 'admin') fail(403, 'Apenas administradores podem fazer isso.');
}

export const ROLES = ['admin', 'member', 'viewer'];
export const VIEWER_MESSAGE = 'Seu perfil é Visualizador (somente leitura). Peça a um administrador para alterar.';

// Ações de escrita que o Visualizador ainda pode fazer (sair, trocar a própria senha, gerenciar os próprios tokens).
const VIEWER_ALLOWED = [
  ['POST', /^\/api\/auth\/(logout|password)$/],
  ['POST', /^\/api\/tokens$/],
  ['DELETE', /^\/api\/tokens\/\d+$/],
  ['POST', /^\/api\/mcp$/], // o MCP bloqueia as ferramentas de escrita individualmente
];

/** true se o usuário pode executar este método/rota. Visualizador: só leitura (exceto a lista acima). */
export function canRequest(user, method, path) {
  if (!user || user.role !== 'viewer' || method === 'GET' || method === 'HEAD') return true;
  return VIEWER_ALLOWED.some(([m, re]) => m === method && re.test(path));
}

/** Exclusões de itens: admin, ou o autor quando a regra permitir. */
export function requireAdminOrOwner(user, ownerId, what) {
  if (user.role !== 'admin' && ownerId !== user.id) fail(403, `Só um administrador ou quem criou ${what} pode excluir.`);
}

export const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, active: !!u.active, marketing: !!u.marketing });

/** Marca e materiais: só administradores e a equipe de Marketing alteram (visualizador nunca). */
export const canEditBrand = (user) => user?.role === 'admin' || (user?.role === 'member' && !!user.marketing);
export function requireBrandEditor(user) {
  if (!canEditBrand(user)) fail(403, 'Só a equipe de Marketing e os administradores podem alterar Marca e materiais.');
}
