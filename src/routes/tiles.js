// Imagens do mapa (tiles do OpenStreetMap) buscadas pelo servidor, com cache em disco.
// A política de uso dos servidores do OSM exige identificação do aplicativo e incentiva cache:
// o navegador pede ao planner, e só o planner fala com o OSM (no máximo 2 conexões simultâneas).
import { mkdirSync, readFileSync, writeFileSync, statSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { DATA_DIR } from '../db.js';
import { fail } from '../http.js';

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

export default function register(r) {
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
