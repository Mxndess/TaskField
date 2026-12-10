// Autenticação: senhas com scrypt (crypto nativo) e sessões em cookie HttpOnly.
import { scryptSync, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { db } from './db.js';
import { fail, isHttps } from './http.js';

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
  if (pw.length > 200) fail(400, 'A senha pode ter no máximo 200 caracteres.');
  return pw;
}

export function createSession(userId) {
  const token = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(token, userId, expires);
  return token;
}

// Secure: pelo HTTPS o navegador nunca manda o cookie por uma conexão sem criptografia.
// Pela rede local (http://IP:3000) continua sem Secure, senão o login pararia de funcionar ali.
const secureFlag = (req) => (isHttps(req) ? '; Secure' : '');

export function sessionCookie(token, req) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secureFlag(req)}`;
}

export const clearCookie = (req) => `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${req ? secureFlag(req) : ''}`;

/** Apaga as sessões expiradas (chamado junto com a limpeza da lixeira). */
export const purgeSessions = () => db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(new Date().toISOString()).changes;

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
  const row = db.prepare(`SELECT u.id, u.name, u.email, u.role, u.sectors, u.technician_id, t.id AS token_id FROM api_tokens t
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
    SELECT u.id, u.name, u.email, u.role, u.sectors, u.technician_id, s.expires_at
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

export const ROLES = ['admin', 'member'];
export const SECTORS = ['suporte', 'agendamento', 'marketing'];
export const SECTOR_LABELS = { suporte: 'Suporte', agendamento: 'Agendamento', marketing: 'Marketing' };

/** Setores do usuário (lista). Administrador tem todos. */
export const sectorsOf = (user) => (user?.role === 'admin' ? [...SECTORS]
  : String(user?.sectors || '').split(',').map((s) => s.trim()).filter((s) => SECTORS.includes(s)));
export const normalizeSectors = (v) => {
  const list = Array.isArray(v) ? v : String(v ?? '').split(',');
  return SECTORS.filter((s) => list.map((x) => String(x).trim().toLowerCase()).includes(s)).join(',');
};
export const hasSector = (user, sector) => user?.role === 'admin' || sectorsOf(user).includes(sector);
/** Valores em dinheiro: só Agendamento e administradores. */
export const canSeeMoney = (user) => hasSector(user, 'agendamento');

const AREA_MESSAGE = {
  quadros: 'Seu usuário ainda não tem setor definido. Peça a um administrador para marcar o seu setor.',
  suporte: 'Essa alteração é responsabilidade do Suporte (equipamentos, firmwares e scripts).',
  agendamento: 'Essa alteração é responsabilidade do Agendamento (técnicos, clientes e agenda).',
  marketing: 'Essa alteração é responsabilidade do Marketing (marca, logos e materiais).',
  admin: 'Apenas administradores podem fazer isso.',
  money: 'Valores financeiros são restritos ao Agendamento e aos administradores.',
};

// Área de cada rota de escrita. "livre" = qualquer usuário logado (a própria rota confere o resto).
const WRITE_AREAS = [
  [/^\/api\/auth\/(logout|password)$/, 'livre'],
  [/^\/api\/tokens(\/\d+)?$/, 'livre'],
  [/^\/api\/mcp$/, 'livre'], // o MCP confere cada chamada interna
  [/^\/api\/my-schedule\//, 'livre'], // a rota confere se o usuário é técnico
  [/^\/api\/trash\/[a-z]+\/\d+\/restore$/, 'livre'], // conferido por tipo de item na rota
  [/^\/api\/(boards|columns|labels|cards|checklist|comments|attachments)(\/|$)/, 'quadros'],
  [/^\/api\/(models|versions|updates|scripts)(\/|$)/, 'suporte'],
  [/^\/api\/(technicians|clients|appointments|technician-blocks|service-types|schedule)(\/|$)/, 'agendamento'],
  [/^\/api\/brand(\/|$)/, 'marketing'],
];
// Leituras restritas (valores em dinheiro em lote).
const READ_AREAS = [
  [/^\/api\/schedule\/closing(\.xlsx)?$/, 'money'],
];

const allowed = (user, area) => {
  if (user.role === 'admin' || area === 'livre') return true;
  if (area === 'quadros') return sectorsOf(user).length > 0;
  if (area === 'money') return canSeeMoney(user);
  return area !== 'admin' && sectorsOf(user).includes(area);
};

/** Perfil Técnico: usuário ligado a um técnico da agenda (não é administrador). */
export const isTechnician = (user) => !!user?.technician_id && user.role !== 'admin';
// O Técnico só usa a própria agenda (e o próprio login).
const TECH_ROUTES = [
  ['GET', /^\/api\/auth\/(me|status)$/],
  ['GET', /^\/api\/events$/],
  ['POST', /^\/api\/auth\/(logout|password)$/],
  ['GET', /^\/api\/my-schedule(\/appointments\/\d+)?$/],
  ['POST', /^\/api\/my-schedule\/(appointments\/\d+\/status|blocks)$/],
  ['DELETE', /^\/api\/my-schedule\/blocks\/\d+$/],
];
const TECH_MESSAGE = 'Seu perfil é Técnico: você acessa só a sua agenda.';

/** Mensagem de erro se o usuário não pode executar este método/rota; null se pode. Escrita sem regra = só admin. */
export function accessError(user, method, path) {
  if (!user || user.role === 'admin') return null;
  if (isTechnician(user)) return TECH_ROUTES.some(([m, re]) => (m === method || (m === 'GET' && method === 'HEAD')) && re.test(path)) ? null : TECH_MESSAGE;
  const read = method === 'GET' || method === 'HEAD';
  const rule = (read ? READ_AREAS : WRITE_AREAS).find(([re]) => re.test(path));
  const area = rule ? rule[1] : (read ? 'livre' : 'admin');
  return allowed(user, area) ? null : AREA_MESSAGE[area];
}
export const canRequest = (user, method, path) => accessError(user, method, path) === null;

/** Exclusões de itens: admin, ou o autor quando a regra permitir. */
export function requireAdminOrOwner(user, ownerId, what) {
  if (user.role !== 'admin' && ownerId !== user.id) fail(403, `Só um administrador ou quem criou ${what} pode excluir.`);
}

export const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, active: !!u.active, sectors: sectorsOf(u), technician_id: u.technician_id || null });

/** Marca e materiais: só administradores e o setor de Marketing alteram. */
export const canEditBrand = (user) => hasSector(user, 'marketing');
export function requireBrandEditor(user) {
  if (!canEditBrand(user)) fail(403, AREA_MESSAGE.marketing);
}
/** Confere o setor responsável (ex.: restaurar da lixeira). */
export function requireSector(user, sector) {
  if (!hasSector(user, sector)) fail(403, AREA_MESSAGE[sector] || AREA_MESSAGE.admin);
}
