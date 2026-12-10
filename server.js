// TaskField — servidor HTTP em Node.js puro (sem dependências).
// Uso: node server.js   (porta padrão 3000; altere com PORT=8080)
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { join, normalize, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router, HttpError, sendJson, isHttps } from './src/http.js';
import { currentUser, accessError, purgeSessions } from './src/auth.js';
import { subscribe, publish } from './src/live.js';
import authRoutes from './src/routes/auth.js';
import userRoutes from './src/routes/users.js';
import boardRoutes from './src/routes/boards.js';
import cardRoutes from './src/routes/cards.js';
import firmwareRoutes from './src/routes/firmware.js';
import reportRoutes from './src/routes/reports.js';
import tokenRoutes from './src/routes/tokens.js';
import trashRoutes, { purgeExpired } from './src/routes/trash.js';
import shortcutRoutes from './src/routes/shortcut.js';
import adminRoutes from './src/routes/admin.js';
import scheduleRoutes from './src/routes/schedule.js';
import tileRoutes from './src/routes/tiles.js';
import scriptRoutes from './src/routes/scripts.js';
import brandRoutes from './src/routes/brand.js';
import { scheduleBackups } from './src/backup.js';
import { DATA_DIR } from './src/db.js';
import { registerMcp } from './src/mcp.js';
import { watchAddresses } from './src/network.js';
import { startHttps } from './src/https.js';
import { existsSync, readFileSync } from 'node:fs';

// Depois de migrar para outro computador, a cópia antiga não pode voltar a funcionar (os dados se dividiriam).
const MIGRATED_MARK = join(DATA_DIR, 'MIGRADO.txt');
if (existsSync(MIGRATED_MARK)) {
  console.error(`Este Planner foi migrado para outro computador e não vai iniciar aqui.\n${readFileSync(MIGRATED_MARK, 'utf8')}`);
  process.exit(1);
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'public');

const router = new Router();
// Tempo real: cada navegador logado fica ouvindo os avisos de alteração.
router.get('/api/events', ({ req, res, user, query }) => { subscribe(req, res, user, query.get('tab')); });
[authRoutes, userRoutes, boardRoutes, cardRoutes, firmwareRoutes, reportRoutes, tokenRoutes, trashRoutes, shortcutRoutes, adminRoutes, scheduleRoutes, tileRoutes, scriptRoutes, brandRoutes].forEach((reg) => reg(router));
registerMcp(router);

// Lixeira: apaga de vez o que passou de 30 dias (ao iniciar e a cada 6 horas).
const runPurge = () => {
  try { const n = purgeExpired(); if (n) console.log(`Lixeira: ${n} item(ns) expirado(s) apagado(s).`); } catch (e) { console.error('Lixeira:', e); }
  try { purgeSessions(); } catch (e) { console.error('Sessões:', e); }
};
runPurge();
setInterval(runPurge, 6 * 3600 * 1000).unref();
scheduleBackups();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'",
};

// Pelo HTTPS, o navegador passa a recusar abrir o endereço sem criptografia por 1 ano.
const hsts = (req) => (isHttps(req) ? { 'Strict-Transport-Security': 'max-age=31536000' } : {});

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch { decoded = null; }
  if (!decoded || decoded.includes('\0')) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Endereço inválido'); return; }
  const file = normalize(join(PUBLIC_DIR, decoded));
  if (!file.startsWith(PUBLIC_DIR + sep)) { res.writeHead(403).end(); return; }
  let st;
  try { st = statSync(file); } catch { st = null; }
  if (!st || !st.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Não encontrado');
    return;
  }
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    ...hsts(req),
    'Content-Type': MIME[extname(file)] || 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': 'no-cache',
  });
  createReadStream(file).pipe(res);
}

/** Bloqueia requisições de escrita vindas de outra origem (proteção CSRF extra). */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

// Nenhuma requisição, por mais estranha, pode derrubar o servidor: qualquer erro vira resposta 400/500.
// O mesmo tratador atende a porta normal (rede do escritório) e o HTTPS (internet).
const onRequest = (req, res) => {
  handle(req, res).catch((err) => {
    console.error('Erro inesperado:', err);
    if (!res.headersSent) { try { res.writeHead(500).end(); } catch { /* conexão já fechada */ } } else res.end();
  });
};
const server = createServer(onRequest);

async function handle(req, res) {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400).end(); return; }
  const { pathname } = url;

  if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    serveStatic(req, res, pathname);
    return;
  }

  try {
    const m = router.match(req.method, pathname);
    if (!m) throw new HttpError(404, 'Rota não encontrada.');
    const user = currentUser(req);
    // Proteção CSRF só faz sentido para o cookie de sessão; tokens Bearer não são enviados automaticamente pelo navegador.
    if (req.method !== 'GET' && user?.via !== 'token' && !sameOrigin(req)) throw new HttpError(403, 'Origem não permitida.');
    if (!m.opts.public && !user) throw new HttpError(401, 'Faça login para continuar.');
    const denied = accessError(user, req.method, pathname);
    if (denied) throw new HttpError(403, denied);
    const result = await m.handler({ req, res, params: m.params, query: url.searchParams, user });
    if (!res.headersSent && result !== undefined) sendJson(res, 200, result);
    if (req.method !== 'GET' && req.method !== 'HEAD' && user) publish(pathname, user, req.headers['x-client-id']);
  } catch (err) {
    if (res.headersSent) { res.end(); return; }
    if (err instanceof HttpError) sendJson(res, err.status, { error: err.message, ...(err.extra || {}) });
    else {
      console.error(err);
      sendJson(res, 500, { error: 'Erro interno no servidor.' });
    }
  }
}

// Rede de segurança: um erro esquecido em código assíncrono fica no log em vez de desligar o servidor.
process.on('unhandledRejection', (err) => console.error('Erro assíncrono não tratado:', err));

server.listen(PORT, HOST, () => {
  console.log(`TaskField rodando em http://localhost:${PORT}`);
  console.log(`Dados em: ${DATA_DIR}`);
  watchAddresses(PORT);
  startHttps(onRequest);
});
