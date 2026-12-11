// Modelos de equipamento, versões de firmware (com .zip do código e binário) e registro de atualizações.
import { createReadStream, existsSync, openSync, readSync, closeSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { db, tx, UPLOAD_DIR } from '../db.js';
import { fail, intId, readJson, receiveFile, str, dateOrNull } from '../http.js';
import { requireAdmin, requireAdminOrOwner, hasFullContent, requireFullContent } from '../auth.js';

const MAX_FILE = (Number(process.env.FIRMWARE_MAX_MB) || 300) * 1024 * 1024;
const STATUSES = ['dev', 'testing', 'stable', 'deprecated'];
const KINDS = { source: 'source', binary: 'binary' };

const removeFile = (stored) => stored && rm(join(UPLOAD_DIR, stored), { force: true }).catch(() => {});

function getModel(id) {
  const m = db.prepare('SELECT * FROM equipment_models WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!m) fail(404, 'Modelo não encontrado.');
  return m;
}
function getVersion(id) {
  // Versão na lixeira, ou de um modelo na lixeira, se comporta como inexistente.
  const v = db.prepare(`SELECT v.* FROM firmware_versions v JOIN equipment_models m ON m.id = v.model_id
    WHERE v.id = ? AND v.deleted_at IS NULL AND m.deleted_at IS NULL`).get(id);
  if (!v) fail(404, 'Versão não encontrada.');
  return v;
}

/** Versão sem os nomes internos de arquivo. */
function publicVersion(v) {
  const { source_stored, binary_stored, ...rest } = v;
  return { ...rest, has_source: !!source_stored, has_binary: !!binary_stored };
}

function versionsOf(modelId) {
  const tasks = db.prepare(`SELECT cf.version_id, c.id AS card_id, c.title, c.completed_at, c.due_date,
      b.id AS board_id, b.name AS board_name, b.color AS board_color, col.name AS column_name
    FROM card_firmware cf JOIN firmware_versions v ON v.id = cf.version_id
    JOIN cards c ON c.id = cf.card_id JOIN boards b ON b.id = c.board_id JOIN columns col ON col.id = c.column_id
    WHERE v.model_id = ? AND c.deleted_at IS NULL AND b.deleted_at IS NULL ORDER BY c.completed_at IS NOT NULL, c.due_date IS NULL, c.due_date`).all(modelId);
  return db.prepare(`SELECT v.*, u.name AS created_by_name FROM firmware_versions v
    LEFT JOIN users u ON u.id = v.created_by WHERE v.model_id = ? AND v.deleted_at IS NULL`).all(modelId)
    .map((v) => ({ ...publicVersion(v), tasks: tasks.filter((t) => t.version_id === v.id).map(({ version_id, ...t }) => t) }));
}

function modelPayload(b, partial = false) {
  const out = {};
  if (!partial || b.name !== undefined) out.name = str(b.name, 'nome', 120);
  for (const k of ['manufacturer', 'category']) if (b[k] !== undefined) out[k] = String(b[k] ?? '').trim().slice(0, 120);
  if (b.description !== undefined) out.description = String(b.description ?? '').slice(0, 5000);
  return out;
}

function assertUniqueModel(name, exceptId = 0) {
  const hit = db.prepare('SELECT deleted_at FROM equipment_models WHERE name = ? AND id <> ?').get(name, exceptId);
  if (hit) fail(409, hit.deleted_at ? 'Existe um modelo com esse nome na lixeira. Restaure-o (ou peça a um administrador para excluí-lo de vez).' : 'Já existe um modelo com esse nome.');
}

function assertUniqueVersion(modelId, version, exceptId = 0) {
  const hit = db.prepare('SELECT deleted_at FROM firmware_versions WHERE model_id = ? AND version = ? AND id <> ?').get(modelId, version, exceptId);
  if (hit) {
    fail(409, hit.deleted_at
      ? `A versão ${version} está na lixeira. Restaure-a (ou peça a um administrador para excluí-la de vez).`
      : `A versão ${version} já está cadastrada para este modelo.`);
  }
}

function setCurrent(modelId, versionId) {
  db.prepare('UPDATE firmware_versions SET is_current = 0 WHERE model_id = ? AND deleted_at IS NULL').run(modelId);
  if (versionId) db.prepare('UPDATE firmware_versions SET is_current = 1 WHERE id = ?').run(versionId);
}

function isZip(path) {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(4);
    readSync(fd, buf, 0, 4, 0);
    return buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 3 || buf[2] === 5 || buf[2] === 7);
  } finally { closeSync(fd); }
}

const cleanName = (raw) => {
  let n;
  try { n = decodeURIComponent(String(raw || '')); } catch { n = ''; }
  return n.replace(/[\\/\r\n"]/g, '_').trim().slice(0, 200);
};

export default function register(r) {
  // Catálogo compacto (modelos + versões) para o seletor de firmware nas tarefas.
  r.get('/api/firmware/catalog', () => {
    const models = db.prepare('SELECT id, name, category FROM equipment_models WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE').all();
    const versions = db.prepare('SELECT id, model_id, version, status, is_current, release_date FROM firmware_versions WHERE deleted_at IS NULL').all();
    return { models: models.map((m) => ({ ...m, versions: versions.filter((v) => v.model_id === m.id) })) };
  });

  // ---------- Modelos ----------
  r.get('/api/models', () => ({
    models: db.prepare(`
      SELECT m.*,
        (SELECT COUNT(*) FROM firmware_versions v WHERE v.model_id = m.id AND v.deleted_at IS NULL) AS versions_count,
        (SELECT v.version FROM firmware_versions v WHERE v.model_id = m.id AND v.is_current = 1 AND v.deleted_at IS NULL) AS current_version,
        (SELECT MAX(u.update_date) FROM firmware_updates u WHERE u.model_id = m.id) AS last_update
      FROM equipment_models m WHERE m.deleted_at IS NULL ORDER BY m.name COLLATE NOCASE`).all(),
  }));

  r.post('/api/models', async ({ req, user }) => {
    const p = modelPayload(await readJson(req));
    assertUniqueModel(p.name);
    const { lastInsertRowid } = db.prepare('INSERT INTO equipment_models (name, manufacturer, category, description, created_by) VALUES (?,?,?,?,?)')
      .run(p.name, p.manufacturer || '', p.category || '', p.description || '', user.id);
    return { model: getModel(Number(lastInsertRowid)) };
  });

  r.get('/api/models/:id', ({ params }) => {
    const model = getModel(intId(params.id));
    return {
      model,
      versions: versionsOf(model.id),
      updates: db.prepare(`SELECT f.*, u.name AS user_name FROM firmware_updates f LEFT JOIN users u ON u.id = f.user_id
        WHERE f.model_id = ? ORDER BY f.update_date DESC, f.id DESC`).all(model.id),
    };
  });

  r.patch('/api/models/:id', async ({ req, params }) => {
    const id = intId(params.id);
    getModel(id);
    const p = modelPayload(await readJson(req), true);
    if (p.name) assertUniqueModel(p.name, id);
    for (const [k, v] of Object.entries(p)) db.prepare(`UPDATE equipment_models SET ${k} = ? WHERE id = ?`).run(v, id);
    return { model: getModel(id) };
  });

  r.delete('/api/models/:id', ({ params, user }) => {
    const model = getModel(intId(params.id));
    requireAdminOrOwner(user, model.created_by, 'o modelo');
    // Vai para a lixeira com versões, arquivos e histórico (restaurável por 30 dias).
    db.prepare("UPDATE equipment_models SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?").run(user.id, model.id);
    return { ok: true, trashed: true };
  });

  // ---------- Versões ----------
  r.post('/api/models/:id/versions', async ({ req, params, user }) => {
    const model = getModel(intId(params.id));
    const b = await readJson(req);
    const version = str(b.version, 'versão', 60);
    assertUniqueVersion(model.id, version);
    const status = STATUSES.includes(b.status) ? b.status : 'testing';
    const id = tx(() => {
      const { lastInsertRowid } = db.prepare(`INSERT INTO firmware_versions (model_id, version, release_date, status, changelog, created_by)
        VALUES (?,?,?,?,?,?)`).run(model.id, version, dateOrNull(b.release_date, 'data'), status, String(b.changelog || '').slice(0, 50000), user.id);
      const vid = Number(lastInsertRowid);
      if (b.is_current) setCurrent(model.id, vid);
      return vid;
    });
    return { version: publicVersion(getVersion(id)) };
  });

  r.patch('/api/versions/:id', async ({ req, params }) => {
    const v = getVersion(intId(params.id));
    const b = await readJson(req);
    tx(() => {
      const set = (k, val) => db.prepare(`UPDATE firmware_versions SET ${k} = ?, updated_at = datetime('now') WHERE id = ?`).run(val, v.id);
      if (b.version !== undefined) {
        const version = str(b.version, 'versão', 60);
        assertUniqueVersion(v.model_id, version, v.id);
        set('version', version);
      }
      if (b.release_date !== undefined) set('release_date', dateOrNull(b.release_date, 'data'));
      if (b.status !== undefined) {
        if (!STATUSES.includes(b.status)) fail(400, 'Status inválido.');
        set('status', b.status);
      }
      if (b.changelog !== undefined) set('changelog', String(b.changelog).slice(0, 50000));
      if (b.is_current !== undefined) setCurrent(v.model_id, b.is_current ? v.id : null);
    });
    return { version: publicVersion(getVersion(v.id)) };
  });

  r.delete('/api/versions/:id', ({ params, user }) => {
    requireFullContent(user, 'excluir versões');
    const v = getVersion(intId(params.id));
    // Vai para a lixeira com os arquivos (restaurável por 30 dias). Deixa de ser a "atual".
    db.prepare("UPDATE firmware_versions SET deleted_at = datetime('now'), deleted_by = ?, is_current = 0 WHERE id = ?").run(user.id, v.id);
    return { ok: true, trashed: true };
  });

  // ---------- Arquivos da versão (source = .zip do código, binary = firmware compilado) ----------
  r.post('/api/versions/:id/files/:kind', async ({ req, params, user }) => {
    const v = getVersion(intId(params.id));
    const kind = (Object.hasOwn(KINDS, params.kind) && KINDS[params.kind]) || fail(404, 'Tipo de arquivo inválido.');
    // Enviar pela primeira vez: todos. Substituir um arquivo existente apaga o anterior: só administrador.
    if (v[`${kind}_stored`] && !hasFullContent(user)) fail(403, 'Esta versão já tem arquivo. Só um administrador pode substituí-lo.');
    const name = cleanName(req.headers['x-filename']);
    if (!name) fail(400, 'Nome do arquivo ausente.');
    if (kind === 'source' && !/\.zip$/i.test(name)) fail(400, 'O código-fonte deve ser enviado como arquivo .zip.');

    const stored = randomBytes(16).toString('hex');
    const path = join(UPLOAD_DIR, stored);
    const { size, sha256 } = await receiveFile(req, path, MAX_FILE);
    if (!size) { await rm(path, { force: true }); fail(400, 'Arquivo vazio.'); }
    if (kind === 'source' && !isZip(path)) { await rm(path, { force: true }); fail(400, 'O arquivo enviado não é um .zip válido.'); }

    const old = v[`${kind}_stored`];
    db.prepare(`UPDATE firmware_versions SET ${kind}_stored = ?, ${kind}_name = ?, ${kind}_size = ?, ${kind}_sha256 = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(stored, name, size, sha256, v.id);
    removeFile(old);
    return { version: publicVersion(getVersion(v.id)) };
  });

  r.get('/api/versions/:id/files/:kind', ({ params, res }) => {
    const v = getVersion(intId(params.id));
    const kind = (Object.hasOwn(KINDS, params.kind) && KINDS[params.kind]) || fail(404, 'Tipo de arquivo inválido.');
    const stored = v[`${kind}_stored`];
    const path = stored && join(UPLOAD_DIR, stored);
    if (!path || !existsSync(path)) fail(404, 'Arquivo não encontrado.');
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': v[`${kind}_size`],
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(v[`${kind}_name`])}`,
      'X-Content-Type-Options': 'nosniff',
    });
    createReadStream(path).pipe(res);
  });

  r.delete('/api/versions/:id/files/:kind', ({ params, user }) => {
    requireFullContent(user, 'remover arquivos de versões');
    const v = getVersion(intId(params.id));
    const kind = (Object.hasOwn(KINDS, params.kind) && KINDS[params.kind]) || fail(404, 'Tipo de arquivo inválido.');
    db.prepare(`UPDATE firmware_versions SET ${kind}_stored = NULL, ${kind}_name = NULL, ${kind}_size = NULL, ${kind}_sha256 = NULL WHERE id = ?`).run(v.id);
    removeFile(v[`${kind}_stored`]);
    return { version: publicVersion(getVersion(v.id)) };
  });

  // ---------- Registro de atualizações ----------
  r.post('/api/models/:id/updates', async ({ req, params, user }) => {
    const model = getModel(intId(params.id));
    const b = await readJson(req);
    const version = getVersion(intId(b.version_id));
    if (version.model_id !== model.id) fail(400, 'Versão não pertence a este modelo.');
    const date = dateOrNull(b.update_date, 'data') || fail(400, 'Informe a data da atualização.');
    const qty = b.quantity === '' || b.quantity == null ? null : Number(b.quantity);
    if (qty !== null && (!Number.isInteger(qty) || qty < 0)) fail(400, 'Quantidade inválida.');
    const { lastInsertRowid } = db.prepare(`INSERT INTO firmware_updates
      (model_id, version_id, version_text, from_version, target, quantity, update_date, notes, user_id) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(model.id, version.id, version.version, String(b.from_version || '').trim().slice(0, 60), str(b.target, 'cliente/equipamentos', 300),
        qty, date, String(b.notes || '').slice(0, 5000), user.id);
    return { update: db.prepare('SELECT * FROM firmware_updates WHERE id = ?').get(lastInsertRowid) };
  });

  r.delete('/api/updates/:id', ({ params, user }) => {
    const u = db.prepare('SELECT * FROM firmware_updates WHERE id = ?').get(intId(params.id));
    if (!u) fail(404, 'Registro não encontrado.');
    if (u.user_id !== user.id && !hasFullContent(user)) fail(403, 'Só quem registrou ou um administrador pode excluir.');
    db.prepare('DELETE FROM firmware_updates WHERE id = ?').run(u.id);
    return { ok: true };
  });
}
