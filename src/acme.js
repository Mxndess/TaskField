// Cliente ACME (RFC 8555) mínimo, sem dependências: pede certificados gratuitos ao Let's Encrypt.
// Dois jeitos de provar que o endereço é nosso:
//  - tls-alpn-01 (RFC 8737): o Let's Encrypt conecta na porta 443 pedindo o protocolo "acme-tls/1" e recebe
//    um certificado temporário especial. Só precisa da porta 443 (a Vivo, por exemplo, bloqueia a 80).
//  - http-01: o Let's Encrypt acessa http://DOMINIO/.well-known/acme-challenge/TOKEN pela porta 80.
//  - dns-01: um registro TXT _acme-challenge.DOMINIO na Zona de DNS (não depende de porta nenhuma).
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

export const LETSENCRYPT = 'https://acme-v02.api.letsencrypt.org/directory';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch com mensagem clara quando nem dá para falar com o emissor (sem internet, DNS, firewall). */
async function net(url, opts) {
  try {
    return await fetch(url, opts);
  } catch (e) {
    const why = e.cause?.code || e.name || e.message;
    throw new Error(`Sem conexão com o emissor de certificados (Let's Encrypt): ${why}. Confira se este PC tem internet.`);
  }
}

export const newKeyPem = () => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });

// ---------- ASN.1 DER (só o necessário para um CSR) ----------
function derLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]); };
const seq = (...p) => tlv(0x30, ...p);
const set = (...p) => tlv(0x31, ...p);
function oid(str) {
  const n = str.split('.').map(Number);
  const out = [40 * n[0] + n[1]];
  for (const v of n.slice(2)) {
    const enc = [v & 0x7f];
    for (let x = v >> 7; x > 0; x >>= 7) enc.unshift((x & 0x7f) | 0x80);
    out.push(...enc);
  }
  return tlv(0x06, Buffer.from(out));
}

const pem = (label, der) => `-----BEGIN ${label}-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;
const utcTime = (d) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));

/**
 * Certificado temporário do desafio tls-alpn-01: autoassinado, com o domínio no SAN e a extensão
 * crítica acmeIdentifier (1.3.6.1.5.5.7.1.31) contendo o SHA-256 da resposta do desafio.
 */
export function buildAlpnCert(domain, keyAuthorization) {
  const keyPem = newKeyPem();
  const spki = createPublicKey(keyPem).export({ type: 'spki', format: 'der' });
  const name = seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(domain)))));
  const ecdsaSha256 = seq(oid('1.2.840.10045.4.3.2'));
  const serial = randomBytes(8); serial[0] &= 0x7f;
  const now = Date.now();
  const digest = createHash('sha256').update(keyAuthorization).digest();
  const exts = seq(
    seq(oid('2.5.29.17'), tlv(0x04, seq(tlv(0x82, Buffer.from(domain))))),
    seq(oid('1.3.6.1.5.5.7.1.31'), tlv(0x01, Buffer.from([0xff])), tlv(0x04, tlv(0x04, digest))),
  );
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, serial), ecdsaSha256, name,
    seq(utcTime(new Date(now - 3600e3)), utcTime(new Date(now + 7 * 864e5))), name, spki, tlv(0xa3, exts),
  );
  const cert = seq(tbs, ecdsaSha256, tlv(0x03, Buffer.concat([Buffer.from([0]), sign('sha256', tbs, keyPem)])));
  return { key: keyPem, cert: pem('CERTIFICATE', cert) };
}

/** CSR em DER para um único domínio (CN + subjectAltName), assinado com a chave EC do certificado. */
export function buildCsr(domain, keyPem) {
  const spki = createPublicKey(keyPem).export({ type: 'spki', format: 'der' });
  const name = seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(domain)))));
  const san = seq(oid('2.5.29.17'), tlv(0x04, seq(tlv(0x82, Buffer.from(domain)))));
  const attrs = tlv(0xa0, seq(oid('1.2.840.113549.1.9.14'), set(seq(san))));
  const info = seq(tlv(0x02, Buffer.from([0])), name, spki, attrs);
  const signature = sign('sha256', info, keyPem); // ECDSA em DER, como o X.509 espera
  return seq(info, seq(oid('1.2.840.10045.4.3.2')), tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
}

// ---------- Protocolo ----------
export class AcmeClient {
  /** @param {{ directoryUrl: string, accountKeyPem: string, kid?: string|null, log?: Function }} o */
  constructor({ directoryUrl, accountKeyPem, kid = null, log = () => {} }) {
    this.directoryUrl = directoryUrl;
    this.key = accountKeyPem;
    this.kid = kid;
    this.log = log;
    this.nonce = null;
    this.dir = null;
    const jwk = createPublicKey(accountKeyPem).export({ format: 'jwk' });
    this.jwk = { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y };
    // Impressão digital da chave (RFC 7638): membros obrigatórios em ordem alfabética.
    this.thumbprint = b64url(createHash('sha256').update(JSON.stringify(this.jwk)).digest());
  }

  async directory() {
    if (!this.dir) {
      const r = await net(this.directoryUrl, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`Não foi possível falar com o emissor de certificados (${r.status}).`);
      this.dir = await r.json();
    }
    return this.dir;
  }

  async freshNonce() {
    const r = await net((await this.directory()).newNonce, { method: 'HEAD', signal: AbortSignal.timeout(20000) });
    return r.headers.get('replay-nonce');
  }

  /** POST assinado (JWS ES256). payload undefined = "POST-as-GET". */
  async post(url, payload, { useJwk = false, retries = 3 } = {}) {
    const nonce = this.nonce || (await this.freshNonce());
    this.nonce = null;
    const protectedHeader = { alg: 'ES256', nonce, url, ...(useJwk || !this.kid ? { jwk: this.jwk } : { kid: this.kid }) };
    const p64 = b64url(JSON.stringify(protectedHeader));
    const pl64 = payload === undefined ? '' : b64url(JSON.stringify(payload));
    const sig = sign('sha256', Buffer.from(`${p64}.${pl64}`), { key: this.key, dsaEncoding: 'ieee-p1363' });
    const r = await net(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/jose+json' },
      body: JSON.stringify({ protected: p64, payload: pl64, signature: b64url(sig) }),
      signal: AbortSignal.timeout(30000),
    });
    this.nonce = r.headers.get('replay-nonce');
    const type = r.headers.get('content-type') || '';
    const body = type.includes('json') ? await r.json() : await r.text();
    if (!r.ok) {
      // badNonce é normal de vez em quando: tenta de novo com o nonce novo que veio na resposta.
      if (retries > 0 && body?.type === 'urn:ietf:params:acme:error:badNonce') return this.post(url, payload, { useJwk, retries: retries - 1 });
      const err = new Error(acmeMessage(body) || `Erro ${r.status} do emissor de certificados.`);
      err.acme = body;
      throw err;
    }
    return { body, location: r.headers.get('location') };
  }

  async account() {
    if (this.kid) return this.kid;
    const dir = await this.directory();
    const { location } = await this.post(dir.newAccount, { termsOfServiceAgreed: true }, { useJwk: true });
    this.kid = location;
    return location;
  }

  async poll(url, done, what) {
    for (let i = 0; i < 40; i++) {
      const { body } = await this.post(url);
      if (done(body)) return body;
      if (body.status === 'invalid') throw new Error(`${what} falhou: ${describeFailure(body)}`);
      await sleep(i < 5 ? 1500 : 3000);
    }
    throw new Error(`${what}: o emissor demorou demais para responder.`);
  }

  /**
   * Emite um certificado para `domain`.
   * `solver` = { type: 'dns-01' | 'tls-alpn-01' | 'http-01', present(token, keyAuthorization), cleanup() } (podem ser async):
   * o servidor passa a responder ao desafio entre present() e cleanup().
   * @returns {Promise<string>} cadeia de certificados em PEM
   */
  async issue(domain, certKeyPem, solver) {
    await this.account();
    const dir = await this.directory();
    const { body: order, location: orderUrl } = await this.post(dir.newOrder, { identifiers: [{ type: 'dns', value: domain }] });
    try {
      for (const authUrl of order.authorizations) {
        const { body: auth } = await this.post(authUrl);
        if (auth.status === 'valid') continue;
        const ch = auth.challenges.find((c) => c.type === solver.type);
        if (!ch) throw new Error(`O emissor não ofereceu o desafio ${solver.type}.`);
        this.log({ 'http-01': `conferência pela porta 80: o emissor vai acessar http://${domain}/.well-known/acme-challenge/…`,
          'tls-alpn-01': `conferência pela porta 443 (tls-alpn-01) para ${domain}…`,
          'dns-01': `conferência pelo DNS: criando _acme-challenge.${domain} e esperando aparecer…` }[solver.type]);
        await solver.present(ch.token, `${ch.token}.${this.thumbprint}`);
        await this.post(ch.url, {});
        await this.poll(authUrl, (a) => a.status === 'valid', 'Conferência do domínio');
      }
      const csr = b64url(buildCsr(domain, certKeyPem));
      let fin = (await this.post(order.finalize, { csr })).body;
      if (fin.status !== 'valid') fin = await this.poll(orderUrl, (o) => o.status === 'valid', 'Pedido do certificado');
      const { body: pem } = await this.post(fin.certificate);
      if (typeof pem !== 'string' || !pem.includes('BEGIN CERTIFICATE')) throw new Error('O emissor devolveu um certificado inválido.');
      return pem;
    } finally {
      try { await solver.cleanup(); } catch (e) { this.log(`aviso ao limpar a conferência: ${e.message}`); }
    }
  }
}

function acmeMessage(body) {
  if (!body || typeof body !== 'object') return typeof body === 'string' ? body.slice(0, 300) : '';
  const sub = Array.isArray(body.subproblems) ? body.subproblems.map((s) => s.detail).filter(Boolean).join('; ') : '';
  return [body.detail, sub].filter(Boolean).join(' — ');
}

function describeFailure(obj) {
  const errs = (obj.challenges || []).map((c) => c.error).filter(Boolean);
  const e = errs[0] || obj.error;
  if (!e) return 'sem detalhes';
  const d = String(e.detail || '');
  if ((obj.challenges || []).some((c) => c.type === 'dns-01' && c.error)) {
    return `o Let's Encrypt não encontrou o registro TXT no DNS (${d})`;
  }
  if (/connection|timeout|refused|unreachable|reset/i.test(d)) {
    const port = (obj.challenges || []).some((c) => c.type === 'http-01' && c.error) ? 80 : 443;
    return `o Let's Encrypt não conseguiu acessar este PC pela porta ${port}. Confira o redirecionamento de portas no roteador e o registro DNS (${d})`;
  }
  return d || e.type;
}
