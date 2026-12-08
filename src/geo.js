// Geolocalização e distâncias com serviços gratuitos do OpenStreetMap, chamados pelo servidor:
//  - Nominatim: endereço -> coordenadas (política de uso: no máximo 1 requisição por segundo, com identificação)
//  - Photon (komoot): segunda tentativa, tolera erros de digitação
//  - ViaCEP: CEP -> rua, bairro e cidade
//  - OSRM (servidor público de demonstração): distância por estrada
// Se o OSRM falhar, usa a distância em linha reta (marcada como "straight").
// Com a chave do Google Maps configurada (src/google.js), Geocoding e Routes do Google são usados primeiro.
import { HttpError } from './http.js';
import { enabled, googleGeocode, googleMatrix, warnOnce } from './google.js';

const UA = 'TaskField/1.0 (+https://github.com/Mxndess/taskfield)';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const OSRM = 'https://router.project-osrm.org';

const geoCache = new Map();
let lastNominatim = 0;
let queue = Promise.resolve();

/** Executa as chamadas ao Nominatim em fila, com 1,1 s entre elas. */
function throttled(fn) {
  const run = queue.then(async () => {
    const wait = lastNominatim + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastNominatim = Date.now();
    return fn();
  });
  queue = run.catch(() => {});
  return run;
}

const PHOTON = 'https://photon.komoot.io/api/';
const VIACEP = 'https://viacep.com.br/ws';
const CEP_RE = /\b(\d{5})-?(\d{3})\b/;
const BRAZIL_BBOX = '-74,-34,-34,6';

const serviceError = () => new HttpError(502, 'Não foi possível consultar o serviço de mapas agora. Verifique a internet ou tente de novo em instantes.');

async function getJson(url, throttle = false) {
  const run = async () => {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`${r.status}`);
    return r.json();
  };
  return throttle ? throttled(run) : run();
}

/** Precisão: 'exact' (número da casa), 'street' (rua) ou 'area' (bairro/cidade). */
function nominatimPrecision(d) {
  const t = d.type === 'house' ? 'house' : d.addresstype || d.type;
  if (['house', 'building', 'commercial', 'industrial', 'retail', 'office', 'amenity', 'shop'].includes(t) || d.category === 'building') return 'exact';
  if (d.category === 'highway' || t === 'road') return 'street';
  return 'area';
}

async function nominatim(q) {
  const url = `${NOMINATIM}?format=jsonv2&countrycodes=br&limit=5&accept-language=pt-BR&q=${encodeURIComponent(q)}`;
  const data = await getJson(url, true);
  return data.map((d) => ({ label: d.display_name, lat: Number(d.lat), lng: Number(d.lon), precision: nominatimPrecision(d) }));
}

async function photon(q) {
  const data = await getJson(`${PHOTON}?q=${encodeURIComponent(q)}&limit=5&bbox=${BRAZIL_BBOX}`);
  return (data.features || [])
    .filter((f) => !f.properties.countrycode || f.properties.countrycode === 'BR')
    .map((f) => {
      const p = f.properties;
      const street = p.street || (p.type === 'street' ? p.name : '');
      const label = [p.type === 'street' ? '' : p.name, street && `${street}${p.housenumber ? ', ' + p.housenumber : ''}`, p.district, p.city, p.state, p.postcode]
        .filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ');
      return {
        label: label || p.name, lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0],
        precision: p.housenumber || p.type === 'house' ? 'exact' : p.type === 'street' ? 'street' : 'area',
      };
    });
}

async function viaCep(cep) {
  try {
    const d = await getJson(`${VIACEP}/${cep}/json/`);
    return d.erro ? null : d;
  } catch { return null; }
}

/**
 * Variações do texto digitado, da mais completa para a mais simples. Formato brasileiro comum:
 * "Rua X, 123 - Bairro, Cidade - UF, 00000-000".
 */
function variants(q) {
  const clean = (s) => s.replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/(,\s*)+/g, ', ').replace(/^[,\s-]+|[,\s-]+$/g, '').trim();
  const base = clean(q.replace(CEP_RE, '').replace(/\b(cep|n[º°o]\.?|número)\s*/gi, ''));
  const out = [base];
  const parts = base.split(/\s+-\s+/);
  if (parts.length >= 2) {
    // Tira o bairro: "Rua X, 123" + "Cidade" + "UF"
    const street = parts[0];
    const mid = parts.slice(1).join(', ').split(',').map((s) => s.trim()).filter(Boolean);
    const city = mid.length >= 2 ? mid.slice(-2).join(', ') : mid.join(', ');
    out.push(clean(`${street}, ${city}`));
  }
  const last = out[out.length - 1];
  const noNumber = clean(last.replace(/,?\s*\b\d{1,6}[a-zA-Z]?\b(?=\s*(,|$))/, ''));
  if (noNumber !== last) out.push(noNumber);
  return [...new Set(out)].filter((v) => v.length >= 3);
}

/**
 * Busca um endereço no Brasil. Tenta: CEP (ViaCEP) → variações do texto no Nominatim → Photon.
 * Retorna até 5 resultados { label, lat, lng, precision }.
 */
export async function geocode(q) {
  const key = q.trim().toLowerCase();
  if (geoCache.has(key)) return geoCache.get(key);
  // Google primeiro (quando configurado); se falhar ou não achar nada, segue com os serviços gratuitos.
  if (enabled('geocode')) {
    const g = await googleGeocode(q).catch((e) => warnOnce('geocode', e));
    if (g?.length) {
      if (geoCache.size > 500) geoCache.clear();
      geoCache.set(key, g);
      return g;
    }
  }
  const tries = [];
  let areaFallback = [];
  const cep = CEP_RE.exec(q);
  if (cep) {
    const c = await viaCep(cep[1] + cep[2]);
    if (c?.localidade) {
      const num = (q.replace(CEP_RE, '').match(/,\s*(\d{1,6})\b/) || [])[1];
      if (c.logradouro) {
        if (num) tries.push(`${c.logradouro}, ${num}, ${c.localidade}, ${c.uf}`);
        tries.push(`${c.logradouro}, ${c.localidade}, ${c.uf}`);
      }
      areaFallback = [c.bairro && `${c.bairro}, ${c.localidade}, ${c.uf}`, `${c.localidade}, ${c.uf}`].filter(Boolean);
    }
  }
  const textTries = variants(q);
  // Só com o CEP digitado, as variações do texto ficam vazias.
  tries.push(...textTries.filter((v) => !/^\d[\d\s-]*$/.test(v)));

  let results = [];
  let reached = false;
  // Nominatim e Photon em paralelo para cada variação (Nominatim tem preferência). No máximo 3 variações.
  for (const t of tries.slice(0, 3)) {
    const [n, p] = await Promise.allSettled([nominatim(t), photon(t)]);
    if (n.status === 'fulfilled' || p.status === 'fulfilled') reached = true;
    results = (n.status === 'fulfilled' && n.value.length ? n.value : null) || (p.status === 'fulfilled' ? p.value : []);
    if (results.length) break;
  }
  if (!results.length) {
    for (const t of areaFallback) {
      try { results = (await nominatim(t)).map((r) => ({ ...r, precision: 'area' })); reached = true; } catch { /* nada */ }
      if (results.length) break;
    }
  }
  if (!reached && tries.length) throw serviceError();
  if (geoCache.size > 500) geoCache.clear();
  geoCache.set(key, results);
  return results;
}

/** Distância em linha reta (km), fórmula de Haversine. */
export function straightKm(a, b) {
  const R = 6371;
  const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Distâncias por estrada entre um ponto e vários outros (uma única chamada ao OSRM).
 * direction 'from': do ponto até cada destino; 'to': de cada um deles até o ponto.
 * Retorna [{ km, source: 'road' | 'straight' }] na mesma ordem dos destinos.
 */
export async function distancesFrom(origin, dests, direction = 'from') {
  if (!dests.length) return [];
  if (enabled('routes')) {
    const g = await googleMatrix(origin, dests, direction).catch((e) => warnOnce('routes', e));
    if (g) return g.map((r, i) => r || { km: round1(straightKm(origin, dests[i])), source: 'straight' });
  }
  const fallback = () => dests.map((d) => ({ km: round1(straightKm(origin, d)), source: 'straight' }));
  const coords = [origin, ...dests].map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  try {
    const r = await fetch(`${OSRM}/table/v1/driving/${coords}?${direction === 'to' ? 'destinations' : 'sources'}=0&annotations=distance`, {
      headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return fallback();
    const j = await r.json();
    if (j.code !== 'Ok' || !j.distances) return fallback();
    const row = direction === 'to' ? j.distances.map((r) => r[0]) : j.distances[0];
    return dests.map((d, i) => {
      const m = row[i + 1];
      return m == null ? { km: round1(straightKm(origin, d)), source: 'straight' } : { km: round1(m / 1000), source: 'road' };
    });
  } catch {
    return fallback();
  }
}

export async function distance(a, b) {
  return (await distancesFrom(a, [b]))[0];
}

export const hasCoords = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
