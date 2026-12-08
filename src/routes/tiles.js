// Imagens do mapa (tiles do OpenStreetMap) buscadas pelo servidor, com cache em disco.
// A política de uso dos servidores do OSM exige identificação do aplicativo e incentiva cache:
// o navegador pede ao planner, e só o planner fala com o OSM (no máximo 2 conexões simultâneas).
import { mkdirSync, readFileSync, writeFileSync, statSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { DATA_DIR } from '../db.js';
import { fail } from '../http.js';
import { enabled, googleTile, googleViewport, warnOnce } from '../google.js';

const TILE_DIR = join(DATA_DIR, 'tiles');
const UA = 'TaskField/1.0 (+https://github.com/Mxndess/taskfield)';
const MAX_AGE_MS = 30 * 864e5; // renova a cada 30 dias
const MAX_PARALLEL = 2;

let active = 0;
const waiting = [];
const inflight = new Map();

async function limited(fn) {
  if (active >= MAX_PARALLEL) await new Promise((r) => waiting.push(r));
  active++;
  try { return await fn(); } finally { active--; waiting.shift()?.(); }
}

async function fetchTile(z, x, y, file) {
  const key = `${z}/${x}/${y}`;
  if (inflight.has(key)) return inflight.get(key);
  const p = limited(async () => {
    const r = await fetch(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`OSM ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file + '.tmp', buf);
    renameSync(file + '.tmp', file);
    return buf;
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

const validTile = (z, x, y) => [z, x, y].every(Number.isInteger) && z >= 0 && z <= 21 && x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z;

export default function register(r) {
  // Mapa do Google (Map Tiles API): repassado sem guardar em disco, seguindo o cache que o próprio Google indica.
  r.get('/api/tiles/g/:z/:x/:y', async ({ params, res }) => {
    if (!enabled('tiles')) fail(404, 'Mapa do Google desligado.');
    const z = Number(params.z);
    const x = Number(params.x);
    const y = Number(params.y);
    if (!validTile(z, x, y)) fail(404, 'Tile inválido.');
    let t;
    try { t = await googleTile(z, x, y); } catch (e) { warnOnce('tiles', e); fail(502, 'Mapa do Google indisponível no momento.'); }
    res.writeHead(200, { 'Content-Type': t.type, 'Content-Length': t.buf.length, 'Cache-Control': t.cacheControl || 'private, max-age=86400' });
    res.end(t.buf);
  });

  r.get('/api/tiles/g/viewport', async ({ query }) => {
    if (!enabled('tiles')) return { copyright: '' };
    const n = (k, min, max) => { const v = Number(query.get(k)); if (!Number.isFinite(v) || v < min || v > max) fail(400, 'Área inválida.'); return v; };
    const area = { zoom: Math.round(n('zoom', 0, 22)), north: n('north', -90, 90), south: n('south', -90, 90), east: n('east', -180, 180), west: n('west', -180, 180) };
    try { return { copyright: await googleViewport(area) }; } catch (e) { warnOnce('tiles', e); return { copyright: 'Google' }; }
  });

  r.get('/api/tiles/:z/:x/:y', async ({ params, res }) => {
    const z = Number(params.z);
    const x = Number(params.x);
    const y = Number(String(params.y).replace(/\.png$/, ''));
    if (![z, x, y].every(Number.isInteger) || z < 0 || z > 19 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) fail(404, 'Tile inválido.');
    const file = join(TILE_DIR, String(z), String(x), `${y}.png`);
    let buf = null;
    let fresh = false;
    try { fresh = Date.now() - statSync(file).mtimeMs < MAX_AGE_MS; buf = readFileSync(file); } catch { /* ainda não está no cache */ }
    if (!buf || !fresh) {
      try { buf = await fetchTile(z, x, y, file); } catch (e) { if (!buf) fail(502, 'Mapa indisponível no momento.'); }
    }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=604800' });
    res.end(buf);
  });
}
