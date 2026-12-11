// Registros TXT na Zona de DNS pelo cPanel (UAPI DNS::parse_zone e DNS::mass_edit_zone), usando um token de API.
// Serve para a conferência dns-01 do Let's Encrypt quando a operadora bloqueia as portas 80 e 443.
import { Resolver, resolveNs, resolve4 } from 'node:dns/promises';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (s) => { try { return Buffer.from(String(s), 'base64').toString('utf8'); } catch { return ''; } };

/** Normaliza o endereço do cPanel digitado (ex.: "br123.hostgator.com.br:2083" → "https://br123.hostgator.com.br:2083"). */
export function normalizeCpanelUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const u = new URL(s);
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !local) throw new Error('O endereço do cPanel precisa ser https://');
  if (!u.port && !local) u.port = '2083';
  return u.origin;
}

async function call(cfg, fn, params) {
  const qs = new URLSearchParams();
  for (const [k, v] of params) qs.append(k, String(v));
  let r;
  try {
    r = await fetch(`${cfg.url}/execute/DNS/${fn}?${qs}`, {
      headers: { Authorization: `cpanel ${cfg.user}:${cfg.token}` },
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    throw new Error(`Sem conexão com o cPanel (${e.cause?.code || e.message}). Confira o endereço do cPanel.`);
  }
  if (r.status === 401 || r.status === 403) throw new Error('O cPanel recusou o acesso: confira o usuário e o token.');
  const text = await r.text();
  let body;
  try { body = JSON.parse(text); } catch { throw new Error(`Resposta inesperada do cPanel (${r.status}). Confira o endereço do cPanel.`); }
  const res = body.result || body;
  if (res.status !== 1) throw new Error(`cPanel: ${(res.errors || []).join('; ') || 'erro sem detalhes'}`);
  return res.data;
}

const fqdnOf = (name, zone) => {
  const n = String(name || '').replace(/\.$/, '').toLowerCase();
  if (!n || n === '@') return zone;
  return n === zone || n.endsWith('.' + zone) ? n : `${n}.${zone}`;
};

async function readZone(cfg, zone) {
  const data = await call(cfg, 'parse_zone', [['zone', zone]]);
  const records = (Array.isArray(data) ? data : [])
    .filter((r) => r.type === 'record')
    .map((r) => ({
      line: r.line_index,
      name: fqdnOf(r.dname_b64 !== undefined ? b64(r.dname_b64) : r.dname, zone),
      type: r.record_type,
      values: (r.data_b64 || []).map(b64).concat(r.data && !r.data_b64 ? r.data : []),
    }));
  const soa = records.find((r) => r.type === 'SOA');
  const serial = soa?.values?.[2];
  if (!serial) throw new Error('Não achei o número de série (SOA) da zona no cPanel.');
  return { records, serial };
}

/** Descobre a zona (ex.: suaempresa.com.br) que contém o endereço (ex.: planner.suaempresa.com.br). */
export async function findZone(cfg, domain) {
  const labels = domain.toLowerCase().split('.');
  let lastError = null;
  for (let i = 0; i < labels.length - 1; i++) {
    const zone = labels.slice(i).join('.');
    try { await readZone(cfg, zone); return zone; } catch (e) {
      lastError = e;
      if (/recusou|Sem conexão|Resposta inesperada/.test(e.message)) throw e; // não adianta tentar outra zona
    }
  }
  throw new Error(`O cPanel não tem a zona de DNS de ${domain}${lastError ? ` (${lastError.message})` : ''}.`);
}

// Cada alteração precisa do número de série atual da zona. Duas ao mesmo tempo (ex.: "Testar" durante uma
// renovação) fariam uma delas ser recusada ("serial mismatch"). Por isso: uma alteração por vez, e se alguém
// mexer na zona no meio (ex.: pelo próprio cPanel), lê o número de novo e tenta outra vez.
let queue = Promise.resolve();
function exclusive(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}
async function editZone(cfg, zone, build) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await exclusive(async () => {
        const zoneNow = await readZone(cfg, zone);
        const params = build(zoneNow);
        if (!params) return false;
        await call(cfg, 'mass_edit_zone', [['zone', zone], ['serial', zoneNow.serial], ...params]);
        return true;
      });
    } catch (e) {
      if (attempt >= 4 || !/serial/i.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
}

export async function addTxt(cfg, zone, fqdn, value) {
  const rel = fqdn === zone ? '@' : fqdn.slice(0, -(zone.length + 1));
  await editZone(cfg, zone, () => [['add', JSON.stringify({ dname: rel, ttl: 300, record_type: 'TXT', data: [value] })]]);
}

/** Apaga os TXT com esse nome (e esse valor, se informado). Só mexe nesse nome; nunca em outros registros. */
export async function removeTxt(cfg, zone, fqdn, value = null) {
  for (let i = 0; i < 10; i++) {
    const removed = await editZone(cfg, zone, ({ records }) => {
      const hit = records.find((r) => r.type === 'TXT' && r.name === fqdn && (value === null || r.values.join('') === value));
      return hit ? [['remove', hit.line]] : null;
    });
    if (!removed) return;
  }
}

/**
 * Espera o TXT aparecer nos servidores de DNS da zona (os mesmos que o Let's Encrypt consulta).
 * Se não der para consultá-los, espera um tempo fixo.
 */
export async function waitTxt(zone, fqdn, value, { timeoutMs = 180000, fallbackMs = Number(process.env.DNS_WAIT_MS) || 30000 } = {}) {
  let servers = [];
  try {
    for (const ns of await resolveNs(zone)) servers.push(...(await resolve4(ns).catch(() => [])));
  } catch { servers = []; }
  if (!servers.length) { await sleep(fallbackMs); return false; }
  const resolver = new Resolver({ timeout: 5000, tries: 1 });
  resolver.setServers(servers);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const txt = (await resolver.resolveTxt(fqdn)).map((parts) => parts.join(''));
      if (txt.includes(value)) return true;
    } catch { /* ainda não existe */ }
    await sleep(5000);
  }
  throw new Error(`O registro ${fqdn} não apareceu nos servidores DNS do domínio em ${Math.round(timeoutMs / 60000)} minutos.`);
}
