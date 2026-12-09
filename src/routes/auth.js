import { db } from '../db.js';
import { fail, readJson, sendJson, str } from '../http.js';
import {
  hashPassword, verifyPassword, validatePassword, createSession, sessionCookie,
  clearCookie, destroySession, publicUser, sectorsOf,
} from '../auth.js';

// Limite simples de tentativas de login por IP (memória).
const attempts = new Map();
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 15 * 60 * 1000;

function checkRate(ip) {
  const a = attempts.get(ip);
  if (a && a.count >= MAX_ATTEMPTS && Date.now() - a.first < WINDOW_MS) {
    fail(429, 'Muitas tentativas. Aguarde alguns minutos e tente novamente.');
  }
}
function registerFail(ip) {
  const a = attempts.get(ip);
  if (!a || Date.now() - a.first > WINDOW_MS) attempts.set(ip, { count: 1, first: Date.now() });
  else a.count++;
}

const needsSetup = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;

export default function register(r) {
  // Público: informa se é preciso criar o primeiro administrador.
  r.get('/api/auth/status', () => ({ needsSetup: needsSetup() }), { public: true });

  // Público, só funciona enquanto não existe nenhum usuário.
  r.post('/api/auth/setup', async ({ req, res }) => {
    if (!needsSetup()) fail(403, 'O sistema já foi configurado.');
    const b = await readJson(req);
    const name = str(b.name, 'nome', 120);
    const email = str(b.email, 'e-mail', 200).toLowerCase();
    const password = validatePassword(b.password);
    const { lastInsertRowid } = db.prepare(
      "INSERT INTO users (name, email, password_hash, role) VALUES (?,?,?,'admin')",
    ).run(name, email, hashPassword(password));
    const token = createSession(Number(lastInsertRowid));
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid);
    sendJson(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token, req) });
  }, { public: true });

  r.post('/api/auth/login', async ({ req, res }) => {
    const ip = req.socket.remoteAddress;
    checkRate(ip);
    const b = await readJson(req);
    const email = String(b.email || '').trim().toLowerCase();
    const user = db.prepare('SELECT * FROM users WHERE email = ? AND active = 1').get(email);
    if (!user || !verifyPassword(String(b.password || ''), user.password_hash)) {
      registerFail(ip);
      fail(401, 'E-mail ou senha incorretos.');
    }
    attempts.delete(ip);
    const token = createSession(user.id);
    sendJson(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token, req) });
  }, { public: true });

  r.post('/api/auth/logout', ({ req, res }) => {
    destroySession(req);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie() });
  }, { public: true });

  r.get('/api/auth/me', ({ user }) => ({ user: { ...user, sectors: sectorsOf(user) } }));

  r.post('/api/auth/password', async ({ req, user }) => {
    const b = await readJson(req);
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
    if (!verifyPassword(String(b.current || ''), row.password_hash)) fail(400, 'Senha atual incorreta.');
    const pw = validatePassword(b.password);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(pw), user.id);
    return { ok: true };
  });
}
