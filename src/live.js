// Atualização em tempo real: os navegadores abertos ficam ligados em GET /api/events (Server-Sent Events).
// Quando alguém altera algo, o servidor manda só o "assunto" (ex.: "schedule"), nunca os dados; cada tela
// busca de novo pela API, com as permissões de quem está vendo.
import { isTechnician } from './auth.js';

const clients = new Set(); // { res, user, tab }
const KEEPALIVE_MS = 25_000;

// Assunto de cada rota de escrita.
const TOPICS = [
  [/^\/api\/(boards|columns|labels|cards|checklist|comments|attachments)(\/|$)/, 'boards'],
  [/^\/api\/(appointments|technicians|clients|technician-blocks|service-types|schedule|my-schedule)(\/|$)/, 'schedule'],
  [/^\/api\/(models|versions|updates)(\/|$)/, 'firmware'],
  [/^\/api\/scripts(\/|$)/, 'scripts'],
  [/^\/api\/brand(\/|$)/, 'brand'],
  [/^\/api\/users(\/|$)/, 'users'],
  [/^\/api\/trash(\/|$)/, 'trash'],
];
export const topicOf = (path) => TOPICS.find(([re]) => re.test(path))?.[1] || null;

/** Abre o canal de eventos para este navegador. */
export function subscribe(req, res, user, tab) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  const client = { res, user, tab: String(tab || '').slice(0, 40) };
  client.ping = setInterval(() => send(client, ': ping\n\n'), KEEPALIVE_MS);
  clients.add(client);
  res.on('error', () => drop(client)); // conexão caiu no meio: só descarta
  req.on('close', () => drop(client));
}

function drop(client) {
  clearInterval(client.ping);
  clients.delete(client);
  if (!client.res.writableEnded) client.res.end();
}

/** Escreve sem nunca derrubar o servidor (canal já fechado = descarta). */
function send(client, text) {
  if (client.res.writableEnded || client.res.destroyed) { drop(client); return; }
  try { client.res.write(text); } catch { drop(client); }
}

/** Avisa os outros navegadores que algo mudou. tab = aba que fez a alteração (ela não precisa recarregar). */
export function publish(path, user, tab) {
  const topic = topicOf(path);
  if (!topic || !clients.size) return;
  // Lixeira restaura/apaga itens de várias áreas: avisa todas.
  const topics = topic === 'trash' ? ['trash', 'boards', 'firmware', 'scripts', 'brand'] : [topic];
  for (const c of [...clients]) {
    if (tab && c.tab === tab) continue;
    // Técnico só usa a própria agenda: só recebe avisos da agenda.
    const mine = isTechnician(c.user) ? topics.filter((t) => t === 'schedule') : topics;
    if (!mine.length) continue;
    send(c, `data: ${JSON.stringify({ topics: mine, by: user?.id || null })}\n\n`);
  }
}

/** Usuário desativado ou com perfil trocado: encerra os canais dele (o navegador reconecta e é reavaliado). */
export function dropUser(userId) {
  for (const c of [...clients]) if (c.user.id === userId) drop(c);
}

export const liveCount = () => clients.size;
