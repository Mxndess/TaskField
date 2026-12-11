import { db } from '../db.js';
import { fail, readJson, sendJson, str, clientIp } from '../http.js';
import {
  hashPassword, verifyPassword, validatePassword, passwordProblem, createSession, sessionCookie,
  clearCookie, destroySession, publicUser, sectorsOf, getSessionToken, sha256,
} from '../auth.js';

// ---------- Limite de tentativas (memória) ----------
// Dois contadores independentes, numa janela de 15 minutos:
//  - por IP: um mesmo computador errando muitas senhas, em qualquer conta;
//  - por conta: muitos computadores tentando a senha de uma mesma conta (ataque distribuído).
// Passou do limite: o login fica recusado até a janela vencer, mesmo com a senha certa.
const WINDOW_MS = 15 * 60 * 1000;
const LIMITS = { ip: 10, account: 10, password: 5 };
const counters = new Map(); // "ip:1.2.3.4" | "account:email" | "password:userId" -> { count, first }

function limited(key, max) {
  const c = counters.get(key);
  return Boolean(c && c.count >= max && Date.now() - c.first < WINDOW_MS);
}
function countFail(key) {
  const c = counters.get(key);
  if (!c || Date.now() - c.first > WINDOW_MS) counters.set(key, { count: 1, first: Date.now() });
  else c.count++;
}
const TOO_MANY = 'Muitas tentativas. Aguarde 15 minutos e tente novamente.';
// Rede do escritório (IPs privados): o bloqueio por conta não vale para ela. Assim, alguém na internet
// errando a senha de propósito não consegue trancar o administrador para fora pelo escritório.
// O limite por IP continua valendo para todo mundo.
const isLocalIp = (ip) => /^(::ffff:)?(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || ip === '::1' || /^f[cd]/i.test(ip) || /^fe80:/i.test(ip);
// Limpa contadores vencidos para a memória não crescer sem limite.
setInterval(() => {
  const now = Date.now();
  for (const [k, c] of counters) if (now - c.first > WINDOW_MS) counters.delete(k);
}, 5 * 60 * 1000).unref();

// Senha de mentira para conferir quando o e-mail não existe: a resposta demora o mesmo tempo,
// e ninguém descobre pelo relógio quais e-mails têm conta.
const DUMMY_HASH = hashPassword('senha-que-nao-existe-' + Date.now());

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
    const password = validatePassword(b.password, { name, email });
    const { lastInsertRowid } = db.prepare(
      "INSERT INTO users (name, email, password_hash, role) VALUES (?,?,?,'admin')",
    ).run(name, email, hashPassword(password));
    const token = createSession(Number(lastInsertRowid));
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid);
    sendJson(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token, req) });
  }, { public: true });

  r.post('/api/auth/login', async ({ req, res }) => {
    const ipKey = 'ip:' + clientIp(req);
    if (limited(ipKey, LIMITS.ip)) fail(429, TOO_MANY);
    const b = await readJson(req);
    const email = String(b.email || '').trim().toLowerCase().slice(0, 200);
    const accountKey = 'account:' + email;
    const local = isLocalIp(clientIp(req));
    if (!local && limited(accountKey, LIMITS.account)) fail(429, TOO_MANY);
    const user = db.prepare('SELECT * FROM users WHERE email = ? AND active = 1').get(email);
    const ok = verifyPassword(String(b.password || '').slice(0, 1000), user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) {
      countFail(ipKey);
      if (email && !local) countFail(accountKey);
      console.warn(`Login recusado: ${email || '(sem e-mail)'} de ${ipKey.slice(3)}`);
      fail(401, 'E-mail ou senha incorretos.');
    }
    counters.delete(ipKey);
    counters.delete(accountKey);
    // Só no login dá para conferir a senha atual (no banco ela fica embaralhada). Fraca: precisa trocar antes de usar.
    const weak = passwordProblem(String(b.password), user) ? 1 : 0;
    if (weak !== (user.must_change_password ? 1 : 0)) db.prepare('UPDATE users SET must_change_password = ? WHERE id = ?').run(weak, user.id);
    const token = createSession(user.id);
    sendJson(res, 200, { user: { ...publicUser(user), must_change_password: !!weak } }, { 'Set-Cookie': sessionCookie(token, req) });
  }, { public: true });

  r.post('/api/auth/logout', ({ req, res }) => {
    destroySession(req);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie(req) });
  }, { public: true });

  r.get('/api/auth/me', ({ user }) => ({ user: { ...user, sectors: sectorsOf(user) } }));

  r.post('/api/auth/password', async ({ req, user }) => {
    const key = 'password:' + user.id;
    if (limited(key, LIMITS.password)) fail(429, TOO_MANY);
    const b = await readJson(req);
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
    if (!verifyPassword(String(b.current || '').slice(0, 1000), row.password_hash)) { countFail(key); fail(400, 'Senha atual incorreta.'); }
    const pw = validatePassword(b.password, user);
    if (verifyPassword(pw, row.password_hash)) fail(400, 'A nova senha precisa ser diferente da atual.');
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(pw), user.id);
    // Trocou a senha: derruba as outras sessões (ex.: um celular perdido), mantém só esta.
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(user.id, sha256(getSessionToken(req) || ''));
    return { ok: true };
  });
}
