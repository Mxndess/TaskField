// Utilitários HTTP mínimos: roteador, leitura de corpo, respostas JSON.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';

export class HttpError extends Error {
  constructor(status, message, extra = null) {
    super(message);
    this.status = status;
    this.extra = extra; // campos adicionais no JSON de erro (ex.: { code })
  }
}

export const fail = (status, message) => { throw new HttpError(status, message); };

export class Router {
  routes = [];
  add(method, pattern, handler, opts = {}) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '/?$');
    this.routes.push({ method, re, keys, handler, opts });
  }
  get(p, h, o) { this.add('GET', p, h, o); }
  post(p, h, o) { this.add('POST', p, h, o); }
  patch(p, h, o) { this.add('PATCH', p, h, o); }
  delete(p, h, o) { this.add('DELETE', p, h, o); }
  match(method, path) {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = r.re.exec(path);
      if (m) return { handler: r.handler, opts: r.opts, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
    }
    return null;
  }
}

export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'Arquivo ou requisição muito grande.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Recebe o corpo da requisição direto para um arquivo em disco (sem carregar tudo na memória),
 * calculando o SHA-256. Apaga o arquivo parcial se passar do limite ou der erro.
 */
export function receiveFile(req, destPath, limit) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const out = createWriteStream(destPath);
    let size = 0;
    let failed = false;
    const abort = (err) => {
      if (failed) return;
      failed = true;
      req.unpipe?.();
      out.destroy();
      rm(destPath, { force: true }).finally(() => reject(err));
    };
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { abort(new HttpError(413, `Arquivo maior que ${Math.round(limit / 1024 / 1024)} MB.`)); req.destroy(); return; }
      hash.update(c);
      if (!out.write(c)) req.pause();
    });
    out.on('drain', () => req.resume());
    req.on('end', () => { if (!failed) out.end(); });
    req.on('error', abort);
    out.on('error', abort);
    out.on('finish', () => { if (!failed) resolve({ size, sha256: hash.digest('hex') }); });
  });
}

export async function readJson(req) {
  const buf = await readBody(req, 1024 * 1024);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    fail(400, 'JSON inválido.');
  }
}

export function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

/** Converte um id de rota para inteiro válido ou retorna 404. */
export function intId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) fail(404, 'Não encontrado.');
  return n;
}

/** Valida e normaliza uma string obrigatória. */
export function str(v, field, max = 500) {
  if (typeof v !== 'string' || !v.trim()) fail(400, `Campo "${field}" é obrigatório.`);
  return v.trim().slice(0, max);
}

/** Data AAAA-MM-DD ou null. */
export function dateOrNull(v, field) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail(400, `Data inválida em "${field}".`);
  return v;
}
