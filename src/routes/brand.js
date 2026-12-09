// Marca e materiais (marketing): logos, cores e fontes, modelos, fotos, folhetos...
// Cada material tem vários arquivos (ex.: o mesmo logo em SVG, PNG e PDF), status atual/obsoleto,
// ligação opcional com um equipamento e, na categoria "cores", a paleta da marca.
// Todos veem e baixam; só administradores e a equipe de Marketing alteram.
import { createReadStream, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { db, tx, UPLOAD_DIR } from '../db.js';
import { fail, intId, readJson, receiveFile, str } from '../http.js';
import { requireBrandEditor } from '../auth.js';

export const BRAND_CATEGORIES = {
  logo: 'Logos',
  cores: 'Cores e fontes',
  modelo: 'Modelos',
  foto: 'Fotos',
  folheto: 'Folhetos e catálogos',
  video: 'Vídeos',
  outro: 'Outros',
};
const MAX_FILE = (Number(process.env.BRAND_MAX_MB) || 200) * 1024 * 1024;
// Só imagens são mostradas na tela (miniatura); o resto é sempre baixado.
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

const cleanName = (raw) => {
  let n;
  try { n = decodeURIComponent(String(raw || '')); } catch { n = ''; }
  return n.replace(/[\\/\r\n"]/g, '_').trim().slice(0, 200);
};
const extOf = (name) => extname(name).toLowerCase();

function getAsset(id) {
  const a = db.prepare('SELECT * FROM brand_assets WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!a) fail(404, 'Material não encontrado.');
  return a;
}

function getFile(id) {
  const f = db.prepare(`SELECT f.*, a.created_by AS asset_owner FROM brand_asset_files f JOIN brand_assets a ON a.id = f.asset_id
    WHERE f.id = ? AND a.deleted_at IS NULL`).get(id);
  if (!f) fail(404, 'Arquivo não encontrado.');
  return f;
}

const parseColors = (txt) => { try { const c = JSON.parse(txt); return Array.isArray(c) ? c : []; } catch { return []; } };

/** Materiais no formato da tela (sem o nome interno dos arquivos). */
export function listAssets(where = '', ...args) {
  const rows = db.prepare(`SELECT a.*, m.name AS model_name, u.name AS created_by_name
    FROM brand_assets a
    LEFT JOIN equipment_models m ON m.id = a.model_id AND m.deleted_at IS NULL
    LEFT JOIN users u ON u.id = a.created_by
    WHERE a.deleted_at IS NULL ${where}
    ORDER BY a.status = 'obsolete', a.name COLLATE NOCASE, a.id`).all(...args);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const files = db.prepare(`SELECT f.id, f.asset_id, f.name, f.size, f.sha256, f.created_at, u.name AS created_by_name, f.created_by
    FROM brand_asset_files f LEFT JOIN users u ON u.id = f.created_by
    WHERE f.asset_id IN (${ids.map(() => '?').join(',')}) ORDER BY f.id`).all(...ids);
  return rows.map((a) => {
    const own = files.filter((f) => f.asset_id === a.id).map(({ asset_id, ...f }) => {
      const ext = extOf(f.name);
      return { ...f, ext: ext.slice(1).toUpperCase() || '?', is_image: !!IMAGE_TYPES[ext] };
    });
    const cover = own.find((f) => f.is_image && f.ext !== 'SVG') || own.find((f) => f.is_image);
    return {
      ...a,
      model_id: a.model_name ? a.model_id : null,
      category_label: BRAND_CATEGORIES[a.category] || BRAND_CATEGORIES.outro,
      colors: parseColors(a.colors),
      files: own,
      cover_file_id: cover?.id || null,
    };
  });
}
const publicAsset = (id) => listAssets('AND a.id = ?', id)[0];

function category(v) {
  const c = String(v || 'outro');
  if (!BRAND_CATEGORIES[c]) fail(400, 'Categoria inválida.');
  return c;
}

function modelId(v) {
  if (v === null || v === '' || v === undefined || Number(v) === 0) return null;
  const m = db.prepare('SELECT id FROM equipment_models WHERE id = ? AND deleted_at IS NULL').get(intId(v));
  if (!m) fail(400, 'Equipamento não encontrado.');
  return m.id;
}

function colors(v) {
  if (!Array.isArray(v)) fail(400, 'Lista de cores inválida.');
  if (v.length > 30) fail(400, 'No máximo 30 cores por material.');
  return JSON.stringify(v.map((c) => {
    const hex = String(c?.hex || '').trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(hex)) fail(400, `Cor inválida: "${hex}". Use o formato #RRGGBB.`);
    return { name: String(c.name || '').trim().slice(0, 60), hex: hex.toUpperCase() };
  }));
}

export default function register(r) {
  r.get('/api/brand', ({ query }) => {
    const where = [];
    const args = [];
    if (query.get('model_id')) { where.push('AND a.model_id = ?'); args.push(Number(query.get('model_id'))); }
    if (query.get('category')) { where.push('AND a.category = ?'); args.push(query.get('category')); }
    return { assets: listAssets(where.join(' '), ...args), categories: BRAND_CATEGORIES };
  });

  r.get('/api/brand/:id', ({ params }) => ({ asset: publicAsset(getAsset(intId(params.id)).id) }));

  r.post('/api/brand', async ({ req, user }) => {
    requireBrandEditor(user);
    const b = await readJson(req);
    const { lastInsertRowid } = db.prepare(`INSERT INTO brand_assets (name, category, description, status, model_id, colors, created_by)
      VALUES (?,?,?,?,?,?,?)`).run(
      str(b.name, 'nome', 150), category(b.category), String(b.description || '').slice(0, 10000),
      b.status === 'obsolete' ? 'obsolete' : 'current', modelId(b.model_id), colors(b.colors ?? []), user.id);
    return { asset: publicAsset(Number(lastInsertRowid)) };
  });

  r.patch('/api/brand/:id', async ({ req, params, user }) => {
    requireBrandEditor(user);
    const a = getAsset(intId(params.id));
    const b = await readJson(req);
    tx(() => {
      db.prepare(`UPDATE brand_assets SET name = ?, category = ?, description = ?, status = ?, model_id = ?, colors = ?,
        updated_at = datetime('now') WHERE id = ?`).run(
        b.name !== undefined ? str(b.name, 'nome', 150) : a.name,
        b.category !== undefined ? category(b.category) : a.category,
        b.description !== undefined ? String(b.description).slice(0, 10000) : a.description,
        b.status !== undefined ? (b.status === 'obsolete' ? 'obsolete' : 'current') : a.status,
        b.model_id !== undefined ? modelId(b.model_id) : a.model_id,
        b.colors !== undefined ? colors(b.colors) : a.colors,
        a.id);
    });
    return { asset: publicAsset(a.id) };
  });

  r.delete('/api/brand/:id', ({ params, user }) => {
    requireBrandEditor(user);
    const a = getAsset(intId(params.id));
    // Vai para a lixeira com os arquivos (restaurável por 30 dias).
    db.prepare("UPDATE brand_assets SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?").run(user.id, a.id);
    return { ok: true, trashed: true };
  });

  // ---------- Arquivos ----------
  r.post('/api/brand/:id/files', async ({ req, params, user }) => {
    requireBrandEditor(user);
    const a = getAsset(intId(params.id));
    const name = cleanName(req.headers['x-filename']);
    if (!name) fail(400, 'Nome do arquivo ausente.');
    if (db.prepare('SELECT COUNT(*) AS n FROM brand_asset_files WHERE asset_id = ?').get(a.id).n >= 50) fail(400, 'No máximo 50 arquivos por material.');
    const stored = randomBytes(16).toString('hex');
    const path = join(UPLOAD_DIR, stored);
    const { size, sha256 } = await receiveFile(req, path, MAX_FILE);
    if (!size) { await rm(path, { force: true }); fail(400, 'Arquivo vazio.'); }
    db.prepare('INSERT INTO brand_asset_files (asset_id, stored_name, name, size, sha256, created_by) VALUES (?,?,?,?,?,?)')
      .run(a.id, stored, name, size, sha256, user.id);
    db.prepare("UPDATE brand_assets SET updated_at = datetime('now') WHERE id = ?").run(a.id);
    return { asset: publicAsset(a.id) };
  });

  r.get('/api/brand/files/:fid', ({ params, res }) => {
    const f = getFile(intId(params.fid));
    const path = join(UPLOAD_DIR, f.stored_name);
    if (!existsSync(path)) fail(404, 'Arquivo não encontrado no disco.');
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': f.size,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'X-Content-Type-Options': 'nosniff',
    });
    createReadStream(path).pipe(res);
  });

  // Miniatura/visualização: só imagens. SVG vai com CSP "sandbox" para nunca executar script embutido.
  r.get('/api/brand/files/:fid/view', ({ params, res }) => {
    const f = getFile(intId(params.fid));
    const type = IMAGE_TYPES[extOf(f.name)];
    if (!type) fail(415, 'Este arquivo não é uma imagem.');
    const path = join(UPLOAD_DIR, f.stored_name);
    if (!existsSync(path)) fail(404, 'Arquivo não encontrado no disco.');
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': f.size,
      'Cache-Control': 'private, max-age=86400',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    });
    createReadStream(path).pipe(res);
  });

  r.delete('/api/brand/files/:fid', async ({ params, user }) => {
    requireBrandEditor(user);
    const f = getFile(intId(params.fid));
    db.prepare('DELETE FROM brand_asset_files WHERE id = ?').run(f.id);
    await rm(join(UPLOAD_DIR, f.stored_name), { force: true }).catch(() => {});
    return { asset: publicAsset(f.asset_id) };
  });
}
