// Scripts de equipamento: cada registro é uma versão de script (ex.: "ScriptHorizonte1.2") de um modelo,
// com o arquivo enviado e, opcionalmente, os clientes que usam essa versão.
import { createReadStream, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { db, tx, UPLOAD_DIR } from '../db.js';
import { fail, intId, readJson, receiveFile, str } from '../http.js';
import { requireAdmin, requireAdminOrOwner, hasFullContent, requireFullContent } from '../auth.js';

const MAX_FILE = (Number(process.env.SCRIPT_MAX_MB) || 50) * 1024 * 1024;

const removeFile = (stored) => stored && rm(join(UPLOAD_DIR, stored), { force: true }).catch(() => {});

const cleanName = (raw) => {
  let n;
  try { n = decodeURIComponent(String(raw || '')); } catch { n = ''; }
  return n.replace(/[\\/\r\n"]/g, '_').trim().slice(0, 200);
};

function getScript(id) {
  // Script na lixeira, ou de um modelo na lixeira, se comporta como inexistente.
  const s = db.prepare(`SELECT s.* FROM equipment_scripts s JOIN equipment_models m ON m.id = s.model_id
    WHERE s.id = ? AND s.deleted_at IS NULL AND m.deleted_at IS NULL`).get(id);
  if (!s) fail(404, 'Script não encontrado.');
  return s;
}

function getModel(id) {
  const m = db.prepare('SELECT * FROM equipment_models WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!m) fail(400, 'Equipamento não encontrado.');
  return m;
}

/** Lista de scripts no formato da tela (sem o nome interno do arquivo). */
function listScripts(where = '', ...args) {
  const rows = db.prepare(`SELECT s.*, m.name AS model_name, u.name AS created_by_name
    FROM equipment_scripts s JOIN equipment_models m ON m.id = s.model_id LEFT JOIN users u ON u.id = s.created_by
    WHERE s.deleted_at IS NULL AND m.deleted_at IS NULL ${where}
    ORDER BY m.name COLLATE NOCASE, s.created_at DESC, s.id DESC`).all(...args);
  if (!rows.length) return [];
  const links = db.prepare(`SELECT sc.script_id, c.id, c.name, c.active FROM script_clients sc JOIN clients c ON c.id = sc.client_id
    ORDER BY c.name COLLATE NOCASE`).all();
  return rows.map(({ file_stored, ...s }) => ({
    ...s,
    has_file: !!file_stored,
    clients: links.filter((l) => l.script_id === s.id).map(({ script_id, ...c }) => c),
  }));
}
const publicScript = (id) => listScripts('AND s.id = ?', id)[0];

function assertUnique(modelId, name, exceptId = 0) {
  const hit = db.prepare('SELECT deleted_at FROM equipment_scripts WHERE model_id = ? AND name = ? COLLATE NOCASE AND id <> ?').get(modelId, name, exceptId);
  if (hit) {
    fail(409, hit.deleted_at
      ? `O script "${name}" deste equipamento está na lixeira. Restaure-o (ou peça a um administrador para excluí-lo de vez).`
      : `O script "${name}" já está cadastrado para este equipamento.`);
  }
}

/** Valida a lista de clientes (ids). Lista vazia = script genérico, sem cliente. */
function clientIds(raw) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) fail(400, 'Lista de clientes inválida.');
  const ids = [...new Set(raw.map(Number))];
  if (ids.some((n) => !Number.isInteger(n) || n <= 0)) fail(400, 'Lista de clientes inválida.');
  const ok = new Set(db.prepare(`SELECT id FROM clients WHERE id IN (${ids.map(() => '?').join(',') || 'NULL'})`).all(...ids).map((c) => c.id));
  if (ids.some((id) => !ok.has(id))) fail(400, 'Cliente não encontrado.');
  return ids;
}

function setClients(scriptId, ids, userId) {
  db.prepare('DELETE FROM script_clients WHERE script_id = ?').run(scriptId);
  const ins = db.prepare('INSERT INTO script_clients (script_id, client_id, created_by) VALUES (?,?,?)');
  for (const id of ids) ins.run(scriptId, id, userId);
}

/** Equipamento escolhido na lista (model_id) ou criado na hora (new_model_name). */
function resolveModelId(b, user) {
  if (b.new_model_name !== undefined && b.new_model_name !== null && String(b.new_model_name).trim()) {
    const name = str(b.new_model_name, 'equipamento', 120);
    const hit = db.prepare('SELECT id, deleted_at FROM equipment_models WHERE name = ?').get(name);
    if (hit?.deleted_at) fail(409, 'Existe um equipamento com esse nome na lixeira. Restaure-o em Lixeira.');
    if (hit) return hit.id;
    return Number(db.prepare('INSERT INTO equipment_models (name, created_by) VALUES (?,?)').run(name, user.id).lastInsertRowid);
  }
  return getModel(intId(b.model_id)).id;
}

export default function register(r) {
  r.get('/api/scripts', ({ query }) => {
    const where = [];
    const args = [];
    if (query.get('model_id')) { where.push('AND s.model_id = ?'); args.push(Number(query.get('model_id'))); }
    const client = query.get('client_id');
    if (client === 'none') where.push('AND NOT EXISTS (SELECT 1 FROM script_clients sc WHERE sc.script_id = s.id)');
    else if (client) { where.push('AND EXISTS (SELECT 1 FROM script_clients sc WHERE sc.script_id = s.id AND sc.client_id = ?)'); args.push(Number(client)); }
    return { scripts: listScripts(where.join(' '), ...args) };
  });

  r.get('/api/scripts/:id', ({ params }) => ({ script: publicScript(getScript(intId(params.id)).id) }));

  r.post('/api/scripts', async ({ req, user }) => {
    const b = await readJson(req);
    const name = str(b.name, 'nome do script', 120);
    const ids = clientIds(b.client_ids ?? []);
    const id = tx(() => {
      const modelId = resolveModelId(b, user);
      assertUnique(modelId, name);
      const { lastInsertRowid } = db.prepare('INSERT INTO equipment_scripts (model_id, name, notes, created_by) VALUES (?,?,?,?)')
        .run(modelId, name, String(b.notes || '').slice(0, 10000), user.id);
      const sid = Number(lastInsertRowid);
      setClients(sid, ids, user.id);
      return sid;
    });
    return { script: publicScript(id) };
  });

  r.patch('/api/scripts/:id', async ({ req, params, user }) => {
    const s = getScript(intId(params.id));
    const b = await readJson(req);
    const ids = clientIds(b.client_ids);
    tx(() => {
      const modelId = b.model_id !== undefined || b.new_model_name ? resolveModelId(b, user) : s.model_id;
      const name = b.name !== undefined ? str(b.name, 'nome do script', 120) : s.name;
      if (modelId !== s.model_id || name !== s.name) assertUnique(modelId, name, s.id);
      const notes = b.notes !== undefined ? String(b.notes).slice(0, 10000) : s.notes;
      db.prepare("UPDATE equipment_scripts SET model_id = ?, name = ?, notes = ?, updated_at = datetime('now') WHERE id = ?")
        .run(modelId, name, notes, s.id);
      if (ids) setClients(s.id, ids, user.id);
    });
    return { script: publicScript(s.id) };
  });

  r.delete('/api/scripts/:id', ({ params, user }) => {
    const s = getScript(intId(params.id));
    requireAdminOrOwner(user, s.created_by, 'o script');
    // Vai para a lixeira com o arquivo (restaurável por 30 dias).
    db.prepare("UPDATE equipment_scripts SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?").run(user.id, s.id);
    return { ok: true, trashed: true };
  });

  // ---------- Arquivo do script ----------
  r.post('/api/scripts/:id/file', async ({ req, params, user }) => {
    const s = getScript(intId(params.id));
    // Primeiro envio: qualquer pessoa com edição. Substituir: administrador ou quem cadastrou.
    if (s.file_stored && !hasFullContent(user) && s.created_by !== user.id) fail(403, 'Este script já tem arquivo. Só um administrador ou quem cadastrou pode substituí-lo.');
    const name = cleanName(req.headers['x-filename']);
    if (!name) fail(400, 'Nome do arquivo ausente.');
    const stored = randomBytes(16).toString('hex');
    const path = join(UPLOAD_DIR, stored);
    const { size, sha256 } = await receiveFile(req, path, MAX_FILE);
    if (!size) { await rm(path, { force: true }); fail(400, 'Arquivo vazio.'); }
    db.prepare("UPDATE equipment_scripts SET file_stored = ?, file_name = ?, file_size = ?, file_sha256 = ?, updated_at = datetime('now') WHERE id = ?")
      .run(stored, name, size, sha256, s.id);
    removeFile(s.file_stored);
    return { script: publicScript(s.id) };
  });

  r.get('/api/scripts/:id/file', ({ params, res }) => {
    const s = getScript(intId(params.id));
    const path = s.file_stored && join(UPLOAD_DIR, s.file_stored);
    if (!path || !existsSync(path)) fail(404, 'Arquivo não encontrado.');
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': s.file_size,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(s.file_name)}`,
      'X-Content-Type-Options': 'nosniff',
    });
    createReadStream(path).pipe(res);
  });

  r.delete('/api/scripts/:id/file', ({ params, user }) => {
    requireFullContent(user, 'remover arquivos de scripts');
    const s = getScript(intId(params.id));
    db.prepare('UPDATE equipment_scripts SET file_stored = NULL, file_name = NULL, file_size = NULL, file_sha256 = NULL WHERE id = ?').run(s.id);
    removeFile(s.file_stored);
    return { script: publicScript(s.id) };
  });
}
