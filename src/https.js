// Acesso pela internet com HTTPS: o próprio Planner pede e renova o certificado gratuito (Let's Encrypt).
// Ligado em Usuários → "Acesso pela internet". Portas: 443 (HTTPS) e 80 (conferência do certificado e
// redirecionamento para o HTTPS). A porta normal (3000) continua igual para a rede do escritório.
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { X509Certificate } from 'node:crypto';
import { createSecureContext } from 'node:tls';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { resolve4 } from 'node:dns/promises';
import { join } from 'node:path';
import { DATA_DIR, getSetting, setSetting } from './db.js';
import { config } from './config.js';
import { AcmeClient, LETSENCRYPT, newKeyPem } from './acme.js';

const TLS_DIR = join(DATA_DIR, 'tls');
const RENEW_DAYS = 30;            // renova quando faltar menos que isso
const CHECK_EVERY_MS = 12 * 3600e3;
const RETRY_AFTER_FAIL_MS = 3 * 3600e3; // o Let's Encrypt limita falhas por hora: não insistir demais
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const challenges = new Map();     // token -> resposta (consultado pela porta 80)
let handler = null;               // o mesmo tratador de requisições da porta normal
let httpSrv = null, httpsSrv = null;
let timer = null;
let busy = null;
const state = { status: 'off', error: null, lastAttempt: null, nextAttempt: null, ports: {} };

const settings = () => ({ enabled: false, domain: '', ...getSetting('https', {}) });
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

/** Porta 80: responde à conferência do Let's Encrypt e manda todo o resto para o HTTPS. */
async function startHttp(domain) {
  if (httpSrv) return;
  httpSrv = createHttpServer((req, res) => {
    const m = /^\/\.well-known\/acme-challenge\/([A-Za-z0-9_-]+)$/.exec(req.url.split('?')[0]);
    if (m) {
      const answer = challenges.get(m[1]);
      res.writeHead(answer ? 200 : 404, { 'Content-Type': 'text/plain' }).end(answer || 'Não encontrado');
      return;
    }
    const target = `https://${domain}${req.url.startsWith('/') ? req.url : '/'}`;
    res.writeHead(301, { Location: target, 'Content-Type': 'text/plain; charset=utf-8' }).end(`Use ${target}`);
  });
  httpSrv.headersTimeout = 10000;
  if (!(await listen(httpSrv, config.acmePort, 'http'))) httpSrv = null;
}

/** Porta 443: o Planner de verdade, com o certificado. Troca o certificado sem derrubar ninguém. */
async function startOrReloadHttps(cert) {
  const ctx = { key: cert.key, cert: cert.pem };
  if (httpsSrv) { httpsSrv.setSecureContext(ctx); return; }
  createSecureContext(ctx); // valida antes de abrir a porta
  httpsSrv = createHttpsServer({ ...ctx, minVersion: 'TLSv1.2' }, handler);
  if (!(await listen(httpsSrv, config.httpsPort, 'https'))) httpsSrv = null;
}

function closeAll() {
  for (const s of [httpSrv, httpsSrv]) { if (s) { s.close(); s.closeAllConnections?.(); } }
  httpSrv = httpsSrv = null;
  state.ports = {};
  clearTimeout(timer); timer = null;
}

function schedule(ms) {
  clearTimeout(timer);
  state.nextAttempt = new Date(Date.now() + ms).toISOString();
  timer = setTimeout(() => { ensure().catch(() => {}); }, ms);
  timer.unref();
}

/** Garante portas abertas e certificado válido; pede um novo se faltar ou estiver vencendo. */
async function ensure({ force = false } = {}) {
  if (busy) return busy;
  busy = (async () => {
    const s = settings();
    if (!s.enabled || !s.domain) { closeAll(); state.status = 'off'; state.error = null; return; }
    await startHttp(s.domain);
    let cert = certInfo(s.domain);
    if (cert?.matches) await startOrReloadHttps(cert);
    const daysLeft = cert ? (cert.validTo - Date.now()) / 864e5 : -1;
    if (!force && cert?.matches && daysLeft > RENEW_DAYS) {
      state.status = httpsSrv ? 'active' : 'error';
      if (httpsSrv) state.error = null;
      else state.error = `Certificado ok, mas ${state.ports.https || 'a porta HTTPS não abriu'}.`;
      schedule(CHECK_EVERY_MS);
      return;
    }
    if (!httpSrv) {
      state.status = 'error';
      state.error = `Não dá para emitir o certificado: ${state.ports.http}.`;
      schedule(RETRY_AFTER_FAIL_MS);
      return;
    }
    state.status = 'issuing';
    state.lastAttempt = new Date().toISOString();
    try {
      log(`pedindo certificado para ${s.domain}…`);
      const acc = getSetting('acme_account', null);
      let accountKey = acc?.directory === directoryUrl() ? acc.key : null;
      if (!accountKey) accountKey = newKeyPem();
      const client = new AcmeClient({ directoryUrl: directoryUrl(), accountKeyPem: accountKey, kid: acc?.directory === directoryUrl() ? acc.kid : null, log });
      const certKey = newKeyPem();
      const pem = await client.issue(s.domain, certKey, challenges);
      setSetting('acme_account', { directory: directoryUrl(), key: accountKey, kid: client.kid });
      const f = files(s.domain);
      writeAtomic(f.key, certKey);
      writeAtomic(f.cert, pem);
      cert = certInfo(s.domain);
      await startOrReloadHttps(cert);
      log(`certificado emitido, válido até ${cert.validTo.toLocaleDateString('pt-BR')}.`);
      state.status = httpsSrv ? 'active' : 'error';
      state.error = httpsSrv ? null : `Certificado emitido, mas ${state.ports.https}.`;
      schedule(CHECK_EVERY_MS);
    } catch (e) {
      log(`falha ao emitir: ${e.message}`);
      state.error = e.message;
      // Se já existe um certificado ainda válido, o HTTPS segue funcionando com ele.
      state.status = httpsSrv ? 'active' : 'error';
      schedule(RETRY_AFTER_FAIL_MS);
    }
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
  };
}

export async function saveHttps({ domain, enabled }, userId) {
  const cur = settings();
  const next = { ...cur };
  if (domain !== undefined) {
    const d = String(domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/:].*$/, '');
    if (d && !DOMAIN_RE.test(d)) throw new Error('Endereço inválido. Use algo como planner.suaempresa.com.br.');
    next.domain = d;
  }
  if (enabled !== undefined) next.enabled = Boolean(enabled);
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
