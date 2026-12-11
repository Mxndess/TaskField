// Acesso pela internet com HTTPS: o próprio Planner pede e renova o certificado gratuito (Let's Encrypt).
// Ligado em Usuários → "Acesso pela internet". Portas: 443 (HTTPS e, se preciso, a conferência do certificado)
// e 80 (conferência alternativa e redirecionamento para o HTTPS). A porta normal (3000) segue igual na rede local.
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createNetServer } from 'node:net';
import { X509Certificate, createHash } from 'node:crypto';
import { createSecureContext, createServer as createTlsServer } from 'node:tls';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { resolve4 } from 'node:dns/promises';
import { join } from 'node:path';
import { DATA_DIR, getSetting, setSetting } from './db.js';
import { config } from './config.js';
import { AcmeClient, LETSENCRYPT, newKeyPem, buildAlpnCert } from './acme.js';
import { normalizeCpanelUrl, findZone, addTxt, removeTxt, waitTxt } from './cpanel-dns.js';

const TLS_DIR = join(DATA_DIR, 'tls');
const RENEW_DAYS = 30;            // renova quando faltar menos que isso
const CHECK_EVERY_MS = 12 * 3600e3;
const RETRY_AFTER_FAIL_MS = 3 * 3600e3; // o Let's Encrypt limita falhas por hora: não insistir demais
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const httpTokens = new Map();     // http-01: token -> resposta (consultado pela porta 80)
const alpnContexts = new Map();   // tls-alpn-01: domínio -> contexto TLS com o certificado temporário
let handler = null;               // o mesmo tratador de requisições da porta normal
let httpSrv = null;               // porta 80
let frontSrv = null;              // porta 443: recebe a conexão e entrega ao servidor certo
let httpsSrv = null;              // o Planner com o certificado (sem porta própria: recebe do frontSrv)
let timer = null;
let busy = null;
const state = { status: 'off', error: null, lastAttempt: null, nextAttempt: null, ports: {} };

const settings = () => ({ enabled: false, domain: '', publicPort: 443, ...getSetting('https', {}) });
// Conferência pelo DNS (cPanel): { url, user, token }. O token nunca volta para o navegador.
const dnsCfg = () => { const c = getSetting('cpanel_dns', null); return c?.url && c?.user && c?.token ? c : null; };
/** Endereço da internet, só quando o HTTPS está no ar (para a tela "Compartilhar acesso"). */
export const internetUrl = () => (state.status === 'active' ? publicUrl(settings()) : null);
const publicUrl = (s) => `https://${s.domain}${Number(s.publicPort) && Number(s.publicPort) !== 443 ? `:${s.publicPort}` : ''}`;
const directoryUrl = () => process.env.ACME_DIRECTORY || LETSENCRYPT;
const files = (domain) => ({ key: join(TLS_DIR, `${domain}.key.pem`), cert: join(TLS_DIR, `${domain}.crt.pem`) });
const log = (msg) => console.log(`[HTTPS] ${msg}`);

function writeAtomic(path, data) {
  mkdirSync(TLS_DIR, { recursive: true });
  writeFileSync(path + '.tmp', data, { mode: 0o600 });
  renameSync(path + '.tmp', path);
}

function certInfo(domain) {
  const f = files(domain);
  if (!existsSync(f.cert) || !existsSync(f.key)) return null;
  try {
    const pem = readFileSync(f.cert, 'utf8');
    const x = new X509Certificate(pem);
    const names = String(x.subjectAltName || '').split(',').map((s) => s.trim().replace(/^DNS:/, ''));
    return { pem, key: readFileSync(f.key, 'utf8'), validTo: new Date(x.validTo), issuer: x.issuer.split('\n').find((l) => l.startsWith('O='))?.slice(2) || x.issuer, matches: names.includes(domain) };
  } catch (e) { log(`não consegui ler o certificado salvo: ${e.message}`); return null; }
}

function listen(server, port, label) {
  return new Promise((res) => {
    const onError = (e) => {
      state.ports[label] = e.code === 'EADDRINUSE' ? `a porta ${port} já está em uso por outro programa neste PC` : `não abriu a porta ${port} (${e.code || e.message})`;
      log(`${label}: ${state.ports[label]}`);
      res(false);
    };
    server.once('error', onError);
    server.listen(port, '0.0.0.0', () => { server.off('error', onError); server.on('error', (e) => log(`${label}: ${e.message}`)); state.ports[label] = 'ok'; res(true); });
  });
}

/** Porta 80: responde à conferência http-01 e manda todo o resto para o HTTPS. */
async function startHttp(domain) {
  if (httpSrv) return;
  httpSrv = createHttpServer((req, res) => {
    const m = /^\/\.well-known\/acme-challenge\/([A-Za-z0-9_-]+)$/.exec(req.url.split('?')[0]);
    if (m) {
      const answer = httpTokens.get(m[1]);
      res.writeHead(answer ? 200 : 404, { 'Content-Type': 'text/plain' }).end(answer || 'Não encontrado');
      return;
    }
    const target = `${publicUrl(settings())}${req.url.startsWith('/') ? req.url : '/'}`;
    res.writeHead(301, { Location: target, 'Content-Type': 'text/plain; charset=utf-8' }).end(`Use ${target}`);
  });
  httpSrv.headersTimeout = 10000;
  if (!(await listen(httpSrv, config.acmePort, 'http'))) httpSrv = null;
}

/**
 * Lê o início da conexão TLS (ClientHello) e devolve o nome pedido (SNI) e os protocolos oferecidos (ALPN).
 * Assim dá para separar o Let's Encrypt conferindo (ALPN "acme-tls/1") de uma pessoa abrindo o Planner.
 */
export function parseClientHello(buf) {
  try {
    if (buf[0] !== 0x16 || buf[5] !== 0x01) return null;
    let p = 5 + 4 + 2 + 32;
    p += 1 + buf[p];                         // session id
    p += 2 + buf.readUInt16BE(p);            // cipher suites
    p += 1 + buf[p];                         // compression
    const end = Math.min(buf.length, p + 2 + buf.readUInt16BE(p));
    p += 2;
    const out = { sni: null, alpn: [] };
    while (p + 4 <= end) {
      const type = buf.readUInt16BE(p), len = buf.readUInt16BE(p + 2);
      const d = buf.subarray(p + 4, p + 4 + len);
      if (type === 0x0000 && d.length > 5 && d[2] === 0) out.sni = d.subarray(5, 5 + d.readUInt16BE(3)).toString('latin1').toLowerCase();
      if (type === 0x0010) for (let q = 2; q < d.length; q += 1 + d[q]) out.alpn.push(d.subarray(q + 1, q + 1 + d[q]).toString('latin1'));
      p += 4 + len;
    }
    return out;
  } catch { return null; }
}

/** Porta 443: abre já na ativação (antes do certificado), para a conferência tls-alpn-01 funcionar. */
async function startFront() {
  if (frontSrv) return;
  const challengeSrv = createTlsServer({
    ALPNProtocols: ['acme-tls/1'],
    SNICallback: (name, cb) => cb(null, alpnContexts.get(String(name).toLowerCase()) || null),
  }, (sock) => sock.end());
  challengeSrv.on('tlsClientError', () => {});
  frontSrv = createNetServer((socket) => {
    socket.setTimeout(15000, () => socket.destroy());
    socket.on('error', () => {});
    socket.once('data', (first) => {
      socket.pause();
      socket.setTimeout(0);
      const hello = parseClientHello(first);
      socket.unshift(first);
      const isChallenge = hello?.alpn.includes('acme-tls/1') && alpnContexts.has(hello.sni);
      const target = isChallenge ? challengeSrv : httpsSrv;
      if (!target) { socket.destroy(); return; }   // ainda sem certificado: nada a servir
      // Sem socket.resume(): o servidor TLS passa a ler direto da conexão (com o trecho devolvido pelo unshift);
      // um resume() aqui despejaria esse trecho em lugar nenhum e a conexão travaria.
      target.emit('connection', socket);
    });
  });
  if (!(await listen(frontSrv, config.httpsPort, 'https'))) frontSrv = null;
}

/** O Planner com o certificado. Troca o certificado sem derrubar ninguém. */
function loadCert(cert) {
  const ctx = { key: cert.key, cert: cert.pem };
  if (httpsSrv) { httpsSrv.setSecureContext(ctx); return; }
  createSecureContext(ctx); // valida antes de usar
  httpsSrv = createHttpsServer({ ...ctx, minVersion: 'TLSv1.2' }, handler);
  httpsSrv.on('tlsClientError', () => {});
}

function closeAll() {
  for (const s of [httpSrv, frontSrv]) { if (s) { s.close(); s.closeAllConnections?.(); } }
  httpsSrv?.closeAllConnections?.();
  httpSrv = frontSrv = httpsSrv = null;
  state.ports = {};
  clearTimeout(timer); timer = null;
}

function schedule(ms) {
  clearTimeout(timer);
  state.nextAttempt = new Date(Date.now() + ms).toISOString();
  timer = setTimeout(() => { ensure().catch(() => {}); }, ms);
  timer.unref();
}

const solvers = (domain) => ({
  'dns-01': (() => {
    let zone = null;
    const fqdn = `_acme-challenge.${domain}`;
    return {
      type: 'dns-01',
      present: async (token, keyAuth) => {
        const cfg = dnsCfg();
        const value = createHash('sha256').update(keyAuth).digest('base64url');
        zone = await findZone(cfg, domain);
        await removeTxt(cfg, zone, fqdn);          // sobras de uma tentativa anterior
        await addTxt(cfg, zone, fqdn, value);
        await waitTxt(zone, fqdn, value);
      },
      cleanup: async () => { if (zone) await removeTxt(dnsCfg(), zone, fqdn); },
    };
  })(),
  'tls-alpn-01': {
    type: 'tls-alpn-01',
    present: (token, keyAuth) => { const c = buildAlpnCert(domain, keyAuth); alpnContexts.set(domain, createSecureContext({ key: c.key, cert: c.cert })); },
    cleanup: () => alpnContexts.delete(domain),
  },
  'http-01': {
    type: 'http-01',
    present: (token, keyAuth) => httpTokens.set(token, keyAuth),
    cleanup: () => httpTokens.clear(),
  },
});

/** Garante portas abertas e certificado válido; pede um novo se faltar ou estiver vencendo. */
async function ensure({ force = false } = {}) {
  if (busy) return busy;
  busy = (async () => {
    const s = settings();
    if (!s.enabled || !s.domain) { closeAll(); state.status = 'off'; state.error = null; return; }
    await startFront();
    await startHttp(s.domain);
    let cert = certInfo(s.domain);
    if (cert?.matches) loadCert(cert);
    const daysLeft = cert ? (cert.validTo - Date.now()) / 864e5 : -1;
    if (!force && cert?.matches && daysLeft > RENEW_DAYS) {
      state.status = frontSrv ? 'active' : 'error';
      state.error = frontSrv ? null : `Certificado ok, mas ${state.ports.https || 'a porta HTTPS não abriu'}.`;
      schedule(CHECK_EVERY_MS);
      return;
    }
    // Conferência: pelo DNS se o cPanel estiver configurado (não depende de porta); senão pela 443 (tls-alpn-01)
    // e, se falhar, pela 80 (http-01).
    const methods = [dnsCfg() && 'dns-01', frontSrv && 'tls-alpn-01', httpSrv && 'http-01'].filter(Boolean);
    if (!methods.length) {
      state.status = 'error';
      state.error = `Não dá para emitir o certificado: ${state.ports.https}; ${state.ports.http}.`;
      schedule(RETRY_AFTER_FAIL_MS);
      return;
    }
    state.status = 'issuing';
    state.lastAttempt = new Date().toISOString();
    const errors = [];
    const acc = getSetting('acme_account', null);
    const sameDir = acc?.directory === directoryUrl();
    const accountKey = (sameDir && acc.key) || newKeyPem();
    const client = new AcmeClient({ directoryUrl: directoryUrl(), accountKeyPem: accountKey, kid: sameDir ? acc.kid : null, log });
    for (const method of methods) {
      try {
        log(`pedindo certificado para ${s.domain} (conferência ${{ 'dns-01': 'pelo DNS', 'tls-alpn-01': 'pela porta 443', 'http-01': 'pela porta 80' }[method]})…`);
        const certKey = newKeyPem();
        const pem = await client.issue(s.domain, certKey, solvers(s.domain)[method]);
        setSetting('acme_account', { directory: directoryUrl(), key: accountKey, kid: client.kid });
        const f = files(s.domain);
        writeAtomic(f.key, certKey);
        writeAtomic(f.cert, pem);
        cert = certInfo(s.domain);
        loadCert(cert);
        log(`certificado emitido, válido até ${cert.validTo.toLocaleDateString('pt-BR')}.`);
        state.status = 'active';
        state.error = null;
        schedule(CHECK_EVERY_MS);
        return;
      } catch (e) {
        log(`falha (${method}): ${e.message}`);
        errors.push(e.message);
        if (client.kid) setSetting('acme_account', { directory: directoryUrl(), key: accountKey, kid: client.kid });
      }
    }
    state.error = errors.join(' — Tentativa alternativa: ');
    // Se já existe um certificado ainda válido, o HTTPS segue funcionando com ele.
    state.status = httpsSrv && frontSrv ? 'active' : 'error';
    schedule(RETRY_AFTER_FAIL_MS);
  })().finally(() => { busy = null; });
  return busy;
}

/** Chamado pelo server.js na inicialização. */
export function startHttps(requestHandler) {
  handler = requestHandler;
  if (settings().enabled) ensure().catch((e) => log(e.message));
}

export async function httpsStatus() {
  let s = settings();
  let dns = null;
  if (s.domain) {
    try { dns = { ips: await resolve4(s.domain) }; } catch (e) { dns = { error: e.code === 'ENOTFOUND' || e.code === 'ENODATA' ? 'o endereço ainda não existe no DNS' : e.code }; }
  }
  // Depois da consulta ao DNS (que leva tempo): certificado e situação lidos juntos, no mesmo instante.
  s = settings();
  const cert = s.domain ? certInfo(s.domain) : null;
  return {
    enabled: s.enabled, domain: s.domain, status: state.status, error: state.error,
    lastAttempt: state.lastAttempt, nextAttempt: s.enabled ? state.nextAttempt : null,
    httpsPort: config.httpsPort, acmePort: config.acmePort, ports: state.ports,
    cert: cert && { validTo: cert.validTo.toISOString(), issuer: cert.issuer, matches: cert.matches },
    dns, staging: directoryUrl() !== LETSENCRYPT,
    publicPort: Number(s.publicPort) || 443, url: s.domain ? publicUrl(s) : null,
    cpanel: (() => { const c = getSetting('cpanel_dns', null); return c?.token ? { url: c.url, user: c.user, token_hint: `…${c.token.slice(-4)}` } : null; })(),
  };
}

/** Salva (ou remove, com token vazio e remove=true) o acesso ao cPanel para a conferência pelo DNS. */
export async function saveCpanelDns({ url, user, token, remove }, userId) {
  if (remove) { setSetting('cpanel_dns', null, userId); return httpsStatus(); }
  const cur = getSetting('cpanel_dns', null) || {};
  const next = {
    url: url !== undefined ? normalizeCpanelUrl(url) : cur.url,
    user: user !== undefined ? String(user || '').trim().slice(0, 100) : cur.user,
    token: token ? String(token).trim().slice(0, 200) : cur.token,
  };
  if (!next.url || !next.user || !next.token) throw new Error('Preencha o endereço do cPanel, o usuário e o token.');
  if (!/^[A-Za-z0-9_.-]+$/.test(next.user)) throw new Error('Usuário do cPanel inválido.');
  if (!/^[A-Za-z0-9]+$/.test(next.token)) throw new Error('Token inválido: copie só o código gerado pelo cPanel.');
  setSetting('cpanel_dns', next, userId);
  return httpsStatus();
}

/** Teste de ponta a ponta: acha a zona, cria um TXT de teste, confere nos servidores DNS do domínio e apaga. */
export async function testCpanelDns() {
  const cfg = dnsCfg();
  const s = settings();
  if (!cfg) throw new Error('Salve o acesso ao cPanel antes de testar.');
  if (!s.domain) throw new Error('Informe o endereço (ex.: planner.suaempresa.com.br) antes de testar.');
  const steps = [];
  const zone = await findZone(cfg, s.domain);
  steps.push(`zona encontrada: ${zone}`);
  const fqdn = `_planner-teste.${s.domain}`;
  const value = `teste-${Date.now()}`;
  await addTxt(cfg, zone, fqdn, value);
  steps.push(`registro de teste criado: ${fqdn}`);
  try {
    const seen = await waitTxt(zone, fqdn, value, { timeoutMs: 120000 });
    steps.push(seen ? 'o registro apareceu no DNS da hospedagem' : 'não deu para consultar o DNS da hospedagem; esperei um tempo fixo');
  } finally {
    await removeTxt(cfg, zone, fqdn);
    steps.push('registro de teste apagado');
  }
  return { ok: true, zone, steps };
}

export async function saveHttps({ domain, enabled, publicPort }, userId) {
  const cur = settings();
  const next = { ...cur };
  if (domain !== undefined) {
    const d = String(domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/:].*$/, '');
    if (d && !DOMAIN_RE.test(d)) throw new Error('Endereço inválido. Use algo como planner.suaempresa.com.br.');
    next.domain = d;
  }
  if (enabled !== undefined) next.enabled = Boolean(enabled);
  if (publicPort !== undefined) {
    const p = Number(publicPort) || 443;
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('Porta inválida.');
    next.publicPort = p;
  }
  if (next.enabled && !next.domain) throw new Error('Informe o endereço antes de ativar.');
  setSetting('https', next, userId);
  if (next.domain !== cur.domain || !next.enabled) closeAll();
  state.error = null;
  if (next.enabled) {
    if (!certInfo(next.domain)?.matches) state.status = 'issuing';
    ensure().catch(() => {}); // segue em segundo plano; a tela acompanha pelo status
  }
  else state.status = 'off';
  return httpsStatus();
}

export async function renewHttps() {
  if (!settings().enabled) throw new Error('Ative o acesso pela internet primeiro.');
  if (busy) throw new Error('Já existe um pedido de certificado em andamento.');
  state.status = 'issuing';
  ensure({ force: true }).catch(() => {});
  return httpsStatus();
}
