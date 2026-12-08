// Google Maps Platform, chamado só pelo servidor: a chave fica no banco (app_settings) e nunca vai ao navegador.
//  - Geocoding API: endereço -> coordenadas
//  - Places API (New): sugestões enquanto digita + detalhes do lugar escolhido
//  - Routes API (Compute Route Matrix): km por estrada e tempo de viagem
//  - Map Tiles API: imagens do mapa (o navegador pede ao planner, que repassa)
// Se a chave não existir, o recurso estiver desligado ou o Google falhar, o planner volta para o OpenStreetMap.
import { getSetting, setSetting } from './db.js';

export const FEATURES = ['geocode', 'autocomplete', 'routes', 'tiles'];
const SETTING = 'google_maps';
const TIMEOUT = 10000;

function config() {
  const c = getSetting(SETTING, null);
  return c && typeof c.key === 'string' && c.key ? c : null;
}

// Recurso que falhou fica 10 minutos sem ser tentado (evita deixar cada busca lenta esperando o erro do Google).
const brokenUntil = {};
const PAUSE_MS = 10 * 60e3;

/** true se a chave existe, o recurso está ligado e não falhou há pouco. */
export function enabled(feature) {
  const c = config();
  return !!c && c.features?.[feature] !== false && !(brokenUntil[feature] > Date.now());
}

const key = () => config()?.key;

/** Situação para a tela de admin (a chave aparece mascarada). */
export function googleStatus() {
  const c = config();
  const row = c ? { key: c.key } : null;
  return {
    configured: !!row,
    key_hint: row ? `${row.key.slice(0, 6)}…${row.key.slice(-4)}` : null,
    features: Object.fromEntries(FEATURES.map((f) => [f, c ? c.features?.[f] !== false : false])),
  };
}

export function saveGoogle({ key: newKey, features }, userId) {
  const cur = config();
  const k = newKey !== undefined ? String(newKey || '').trim() : cur?.key;
  if (!k) { setSetting(SETTING, null, userId); resetTiles(); return googleStatus(); }
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(k)) throw new Error('A chave não parece válida (deve começar com "AIza" e ter só letras, números, "-" e "_").');
  const f = {};
  for (const name of FEATURES) f[name] = features && name in features ? !!features[name] : cur?.features?.[name] !== false;
  setSetting(SETTING, { key: k, features: f }, userId);
  resetTiles();
  for (const name of FEATURES) delete brokenUntil[name];
  return googleStatus();
}

/** Erro do Google traduzido para algo que dá para resolver no Google Cloud. */
function explain(status, message = '') {
  const m = String(message);
  if (/not activated|has not been used|is disabled|SERVICE_DISABLED/i.test(m)) return 'API não ativada no projeto do Google Cloud.';
  if (/billing/i.test(m)) return 'Faturamento não ativado no projeto do Google Cloud.';
  if (/referer|referrer/i.test(m)) return 'A chave está restrita a sites (referenciadores); para o planner use restrição por IP ou nenhuma restrição de aplicativo.';
  if (/IP address|ip address/i.test(m)) return 'A chave está restrita a outro endereço IP.';
  if (/API_KEY_SERVICE_BLOCKED|not authorized|blocked/i.test(m)) return 'A chave não tem permissão para esta API (veja "Restrições de API" da chave).';
  if (/API_KEY_INVALID|invalid api key|key is invalid/i.test(m)) return 'Chave inválida.';
  if (/Permission denied on the service|PERMISSION_DENIED/i.test(m)) return 'Sem acesso: confira se o faturamento está ativo, se esta API está ativada no projeto do Google Cloud e se está liberada nas "Restrições de API" da chave.';
  if (status === 429 || /OVER_QUERY_LIMIT|quota|RESOURCE_EXHAUSTED/i.test(m)) return 'Limite de uso (cota) atingido.';
  return m || `Erro ${status}`;
}

class GoogleError extends Error {}

async function call(url, { method = 'GET', body, fieldMask, headers = {} } = {}) {
  const k = key();
  if (!k) throw new GoogleError('Chave do Google Maps não configurada.');
  const r = await fetch(url, {
    method,
    headers: {
      'X-Goog-Api-Key': k,
      ...(fieldMask ? { 'X-Goog-FieldMask': fieldMask } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch { /* corpo não é JSON */ }
  if (!r.ok) {
    const err = (Array.isArray(j) ? j[0] : j)?.error;
    const reason = (err?.details || []).map((d) => d.reason).filter(Boolean).join(' ');
    throw new GoogleError(explain(r.status, `${err?.message || j?.error_message || text.slice(0, 200)} ${reason}`.trim()));
  }
  return j;
}

const logged = new Set();
/** Registra a falha uma vez por tipo (para não encher o log) e devolve null para usar o plano B. */
export function warnOnce(feature, e) {
  if (!(e instanceof GoogleError) || !/Lugar inválido|não encontrou rota|não informou/.test(e.message)) brokenUntil[feature] = Date.now() + PAUSE_MS;
  const msg = `Google Maps (${feature}): ${e.message} Usando OpenStreetMap.`;
  if (!logged.has(msg)) { logged.add(msg); console.warn(msg); }
  if (logged.size > 50) logged.clear();
  return null;
}

// ---------- Geocoding ----------

function precisionOf(r) {
  const t = r.types || [];
  const lt = r.geometry?.location_type;
  if (lt === 'ROOFTOP' || lt === 'RANGE_INTERPOLATED' || t.some((x) => ['street_address', 'premise', 'subpremise', 'establishment'].includes(x))) return 'exact';
  if (t.includes('route') || t.includes('intersection')) return 'street';
  return 'area';
}

export async function googleGeocode(q) {
  // A Geocoding API (serviço web clássico) só aceita a chave na URL.
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(q)}&region=br&language=pt-BR&components=country:BR&key=${encodeURIComponent(key() || '')}`;
  const j = await call(url);
  if (j.status === 'ZERO_RESULTS') return [];
  if (j.status !== 'OK') throw new GoogleError(explain(0, `${j.status} ${j.error_message || ''}`.trim()));
  return j.results.slice(0, 5).map((r) => ({
    label: r.formatted_address, lat: r.geometry.location.lat, lng: r.geometry.location.lng, precision: precisionOf(r), provider: 'google',
  }));
}

// ---------- Places (autocompletar) ----------

const SESSION_RE = /^[A-Za-z0-9-]{8,64}$/;

export async function googleAutocomplete(input, session) {
  const j = await call('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    body: {
      input, languageCode: 'pt-BR', regionCode: 'br', includedRegionCodes: ['br'],
      ...(SESSION_RE.test(session || '') ? { sessionToken: session } : {}),
    },
  });
  return (j?.suggestions || []).filter((s) => s.placePrediction).slice(0, 6).map(({ placePrediction: p }) => ({
    place_id: p.placeId,
    main: p.structuredFormat?.mainText?.text || p.text?.text || '',
    secondary: p.structuredFormat?.secondaryText?.text || '',
    label: p.text?.text || '',
  }));
}

export async function googlePlace(placeId, session) {
  if (!/^[A-Za-z0-9_-]{10,300}$/.test(placeId || '')) throw new GoogleError('Lugar inválido.');
  const qs = new URLSearchParams({ languageCode: 'pt-BR', regionCode: 'br' });
  if (SESSION_RE.test(session || '')) qs.set('sessionToken', session);
  const p = await call(`https://places.googleapis.com/v1/places/${placeId}?${qs}`, { fieldMask: 'formattedAddress,location,types' });
  if (!p?.location) throw new GoogleError('O Google não informou a localização deste lugar.');
  const t = p.types || [];
  const precision = t.some((x) => ['street_address', 'premise', 'subpremise', 'establishment', 'point_of_interest'].includes(x)) ? 'exact'
    : t.includes('route') ? 'street' : 'area';
  return { label: p.formattedAddress, lat: p.location.latitude, lng: p.location.longitude, precision, provider: 'google' };
}

// ---------- Routes (distância e tempo) ----------

const wp = (p) => ({ waypoint: { location: { latLng: { latitude: p.lat, longitude: p.lng } } } });

/**
 * Distâncias por estrada de origin até cada destino ('from') ou de cada um até origin ('to').
 * Retorna [{ km, minutes, source: 'road' } | null] na mesma ordem.
 */
export async function googleMatrix(origin, dests, direction = 'from') {
  if (!dests.length) return [];
  const one = [wp(origin)];
  const many = dests.map(wp);
  const j = await call('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
    method: 'POST',
    fieldMask: 'originIndex,destinationIndex,distanceMeters,duration,condition,status',
    body: {
      origins: direction === 'to' ? many : one,
      destinations: direction === 'to' ? one : many,
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_UNAWARE',
      languageCode: 'pt-BR',
      regionCode: 'br',
    },
  });
  const out = dests.map(() => null);
  for (const e of Array.isArray(j) ? j : []) {
    const i = direction === 'to' ? e.originIndex : e.destinationIndex;
    if (e.condition !== 'ROUTE_EXISTS' || e.distanceMeters == null || i == null) continue;
    const secs = Number(String(e.duration || '').replace(/s$/, ''));
    out[i] = { km: Math.round(e.distanceMeters / 100) / 10, minutes: Number.isFinite(secs) ? Math.round(secs / 60) : null, source: 'road' };
  }
  if (out.every((x) => x === null)) throw new GoogleError('O Google não encontrou rota entre os pontos.');
  return out;
}

// ---------- Map Tiles ----------

let tileSession = null; // { session, expiry (ms), tileWidth }
let sessionPromise = null;

function resetTiles() { tileSession = null; sessionPromise = null; }

async function getTileSession() {
  if (tileSession && tileSession.expiry - Date.now() > 3600e3) return tileSession;
  if (!sessionPromise) {
    sessionPromise = call('https://tile.googleapis.com/v1/createSession', {
      method: 'POST',
      body: { mapType: 'roadmap', language: 'pt-BR', region: 'BR', scale: 'scaleFactor1x' },
    }).then((j) => {
      tileSession = { session: j.session, expiry: Number(j.expiry) * 1000 || Date.now() + 864e5 };
      return tileSession;
    }).finally(() => { sessionPromise = null; });
  }
  return sessionPromise;
}

/** Busca uma imagem do mapa. Retorna { buf, type, cacheControl }. */
export async function googleTile(z, x, y) {
  const { session } = await getTileSession();
  const r = await fetch(`https://tile.googleapis.com/v1/2dtiles/${z}/${x}/${y}?session=${encodeURIComponent(session)}&key=${encodeURIComponent(key())}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) {
    if (r.status === 401 || r.status === 403) resetTiles();
    let msg = '';
    try { msg = (await r.json())?.error?.message || ''; } catch { /* nada */ }
    throw new GoogleError(explain(r.status, msg));
  }
  return { buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') || 'image/png', cacheControl: r.headers.get('cache-control') };
}

/** Texto de direitos autorais exigido pelo Google para a área visível. */
export async function googleViewport({ zoom, north, south, east, west }) {
  const { session } = await getTileSession();
  const qs = new URLSearchParams({ session, key: key(), zoom, north, south, east, west });
  const r = await fetch(`https://tile.googleapis.com/tile/v1/viewport?${qs}`, { signal: AbortSignal.timeout(TIMEOUT) });
  if (!r.ok) throw new GoogleError(`viewport ${r.status}`);
  const j = await r.json();
  return j.copyright || '';
}

// ---------- Teste da chave (tela de admin) ----------

export async function testGoogle() {
  const run = async (fn) => {
    try { await fn(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
  };
  const sp = { lat: -23.5505, lng: -46.6333 };
  for (const name of FEATURES) delete brokenUntil[name];
  const [geocode, autocomplete, routes, tiles] = await Promise.all([
    run(() => googleGeocode('Avenida Paulista, 1000, São Paulo - SP')),
    run(() => googleAutocomplete('Avenida Paulista 1000', null)),
    run(() => googleMatrix(sp, [{ lat: -23.5614, lng: -46.6559 }])),
    run(async () => { resetTiles(); await googleTile(10, 379, 580); }),
  ]);
  return { geocode, autocomplete, routes, tiles };
}
