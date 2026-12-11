import { createReadStream, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { db, tx, logActivity, UPLOAD_DIR } from '../db.js';
import { fail, intId, readBody, readJson, str, dateOrNull } from '../http.js';
import { getBoardOr404 } from './boards.js';
import { requireAdminOrOwner, hasFullContent } from '../auth.js';

const MAX_UPLOAD = 50 * 1024 * 1024; // 50 MB
const INLINE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);
const PRIORITY_NAMES = ['Nenhuma', 'Baixa', 'Média', 'Alta', 'Urgente'];

function getCardOr404(id) {
  // Tarefas na lixeira (ou de quadros na lixeira) se comportam como inexistentes.
  const c = db.prepare(`SELECT c.* FROM cards c JOIN boards b ON b.id = c.board_id
    WHERE c.id = ? AND c.deleted_at IS NULL AND b.deleted_at IS NULL`).get(id);
  if (!c) fail(404, 'Tarefa não encontrada.');
  return c;
}

/** Detalhe completo de um cartão (para o modal). */
export function cardDetail(id) {
  const card = getCardOr404(id);
  return {
    card: {
      ...card,
      assignees: db.prepare('SELECT user_id FROM card_assignees WHERE card_id = ?').all(id).map((r) => r.user_id),
      labels: db.prepare('SELECT label_id FROM card_labels WHERE card_id = ?').all(id).map((r) => r.label_id),
    },
    firmware: db.prepare(`SELECT v.id AS version_id, v.version, v.status, v.is_current, v.release_date,
        m.id AS model_id, m.name AS model_name
      FROM card_firmware cf JOIN firmware_versions v ON v.id = cf.version_id JOIN equipment_models m ON m.id = v.model_id
      WHERE cf.card_id = ? AND v.deleted_at IS NULL AND m.deleted_at IS NULL ORDER BY m.name, v.version`).all(id),
    checklist: db.prepare('SELECT * FROM checklist_items WHERE card_id = ? ORDER BY position, id').all(id),
    comments: db.prepare(`SELECT m.*, u.name AS user_name FROM comments m LEFT JOIN users u ON u.id = m.user_id
      WHERE m.card_id = ? ORDER BY m.created_at, m.id`).all(id),
    attachments: db.prepare(`SELECT a.id, a.filename, a.mime, a.size, a.created_at, u.name AS user_name
      FROM attachments a LEFT JOIN users u ON u.id = a.user_id WHERE a.card_id = ? ORDER BY a.id`).all(id),
    activity: db.prepare(`SELECT a.*, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.card_id = ? ORDER BY a.id DESC LIMIT 100`).all(id),
  };
}

function idList(v, table, boardId) {
  if (!Array.isArray(v)) fail(400, 'Lista inválida.');
  const ids = [...new Set(v.map(Number).filter(Number.isInteger))];
  const check = table === 'users'
    ? db.prepare('SELECT 1 FROM users WHERE id = ?')
    : db.prepare('SELECT 1 FROM labels WHERE id = ? AND board_id = ?');
  for (const id of ids) if (!(table === 'users' ? check.get(id) : check.get(id, boardId))) fail(400, 'Item inválido na lista.');
  return ids;
}

export default function register(r) {
  // Tarefas atribuídas ao usuário logado, em todos os quadros.
  r.get('/api/my-tasks', ({ user }) => ({
    cards: db.prepare(`
      SELECT c.id, c.title, c.priority, c.due_date, c.completed_at, c.board_id,
             b.name AS board_name, b.color AS board_color, col.name AS column_name
      FROM cards c
      JOIN card_assignees ca ON ca.card_id = c.id AND ca.user_id = ?
      JOIN boards b ON b.id = c.board_id AND b.archived = 0 AND b.deleted_at IS NULL
      JOIN columns col ON col.id = c.column_id
      WHERE c.completed_at IS NULL AND c.deleted_at IS NULL
      ORDER BY c.due_date IS NULL, c.due_date, c.priority DESC`).all(user.id),
  }));

  r.post('/api/cards', async ({ req, user }) => {
    const b = await readJson(req);
    const columnId = intId(b.column_id);
    const col = db.prepare('SELECT * FROM columns WHERE id = ?').get(columnId);
    if (!col) fail(400, 'Coluna inválida.');
    getBoardOr404(col.board_id);
    const title = str(b.title, 'título', 300);
    const id = tx(() => {
      const max = db.prepare('SELECT COALESCE(MAX(position), 0) AS m FROM cards WHERE column_id = ?').get(columnId).m;
      const { lastInsertRowid } = db.prepare(`INSERT INTO cards (board_id, column_id, title, description, priority, due_date, position, created_by)
        VALUES (?,?,?,?,?,?,?,?)`).run(col.board_id, columnId, title, String(b.description || '').slice(0, 20000),
        Math.min(4, Math.max(0, Number(b.priority) || 0)), dateOrNull(b.due_date, 'prazo'), max + 1, user.id);
      const cardId = Number(lastInsertRowid);
      if (Array.isArray(b.assignees)) {
        const ins = db.prepare('INSERT INTO card_assignees (card_id, user_id) VALUES (?,?)');
        for (const uid of idList(b.assignees, 'users')) ins.run(cardId, uid);
      }
      logActivity({ boardId: col.board_id, cardId, userId: user.id, action: 'card.created', detail: `em "${col.name}"` });
      return cardId;
    });
    return cardDetail(id);
  });

  r.get('/api/cards/:id', ({ params }) => cardDetail(intId(params.id)));

  r.patch('/api/cards/:id', async ({ req, params, user }) => {
    const id = intId(params.id);
    const card = getCardOr404(id);
    const b = await readJson(req);
    const log = (action, detail = '') => logActivity({ boardId: card.board_id, cardId: id, userId: user.id, action, detail });

    tx(() => {
      const set = (field, value) => db.prepare(`UPDATE cards SET ${field} = ?, updated_at = datetime('now') WHERE id = ?`).run(value, id);

      if (b.title !== undefined) {
        const t = str(b.title, 'título', 300);
        if (t !== card.title) { set('title', t); log('card.renamed', t); }
      }
      if (b.description !== undefined && b.description !== card.description) {
        set('description', String(b.description).slice(0, 20000));
        log('card.description');
      }
      if (b.priority !== undefined) {
        const p = Math.min(4, Math.max(0, Number(b.priority) || 0));
        if (p !== card.priority) { set('priority', p); log('card.priority', PRIORITY_NAMES[p]); }
      }
      if (b.start_date !== undefined) {
        const d = dateOrNull(b.start_date, 'início');
        if (d !== card.start_date) { set('start_date', d); log('card.start_date', d || 'removida'); }
      }
      if (b.due_date !== undefined) {
        const d = dateOrNull(b.due_date, 'prazo');
        if (d !== card.due_date) { set('due_date', d); log('card.due_date', d || 'removido'); }
      }
      if (b.column_id !== undefined) {
        const colId = intId(b.column_id);
        const col = db.prepare('SELECT * FROM columns WHERE id = ? AND board_id = ?').get(colId, card.board_id);
        if (!col) fail(400, 'Coluna inválida.');
        if (colId !== card.column_id) { set('column_id', colId); log('card.moved', col.name); }
      }
      if (typeof b.position === 'number' && Number.isFinite(b.position)) set('position', b.position);
      if (b.completed !== undefined) {
        const done = !!b.completed;
        if (done !== !!card.completed_at) {
          set('completed_at', done ? new Date().toISOString() : null);
          log(done ? 'card.completed' : 'card.reopened');
        }
      }
      if (b.assignees !== undefined) {
        const ids = idList(b.assignees, 'users');
        const before = db.prepare('SELECT user_id FROM card_assignees WHERE card_id = ?').all(id).map((r) => r.user_id);
        db.prepare('DELETE FROM card_assignees WHERE card_id = ?').run(id);
        const ins = db.prepare('INSERT INTO card_assignees (card_id, user_id) VALUES (?,?)');
        ids.forEach((uid) => ins.run(id, uid));
        const name = (uid) => db.prepare('SELECT name FROM users WHERE id = ?').get(uid)?.name || '?';
        ids.filter((u) => !before.includes(u)).forEach((u) => log('card.assigned', name(u)));
        before.filter((u) => !ids.includes(u)).forEach((u) => log('card.unassigned', name(u)));
      }
      if (b.labels !== undefined) {
        const ids = idList(b.labels, 'labels', card.board_id);
        db.prepare('DELETE FROM card_labels WHERE card_id = ?').run(id);
        const ins = db.prepare('INSERT INTO card_labels (card_id, label_id) VALUES (?,?)');
        ids.forEach((lid) => ins.run(id, lid));
      }
    });
    return cardDetail(id);
  });

  r.delete('/api/cards/:id', ({ params, user }) => {
    const id = intId(params.id);
    const card = getCardOr404(id);
    requireAdminOrOwner(user, card.created_by, 'a tarefa');
    // Vai para a lixeira: anexos, comentários e checklist ficam guardados e voltam se a tarefa for restaurada.
    db.prepare("UPDATE cards SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?").run(user.id, id);
    logActivity({ boardId: card.board_id, cardId: id, userId: user.id, action: 'card.trashed', detail: card.title });
    return { ok: true, trashed: true };
  });

  // Firmware vinculado
  const fwLabel = (versionId) => db.prepare(`SELECT m.name || ' ' || v.version AS l FROM firmware_versions v
    JOIN equipment_models m ON m.id = v.model_id WHERE v.id = ? AND v.deleted_at IS NULL AND m.deleted_at IS NULL`).get(versionId)?.l;

  r.post('/api/cards/:id/firmware', async ({ req, params, user }) => {
    const card = getCardOr404(intId(params.id));
    const b = await readJson(req);
    const versionId = intId(b.version_id);
    const label = fwLabel(versionId);
    if (!label) fail(400, 'Versão de firmware não encontrada.');
    const { changes } = db.prepare('INSERT OR IGNORE INTO card_firmware (card_id, version_id, created_by) VALUES (?,?,?)').run(card.id, versionId, user.id);
    if (changes) logActivity({ boardId: card.board_id, cardId: card.id, userId: user.id, action: 'card.firmware_linked', detail: label });
    return cardDetail(card.id);
  });

  r.delete('/api/cards/:id/firmware/:versionId', ({ params, user }) => {
    const card = getCardOr404(intId(params.id));
    const versionId = intId(params.versionId);
    const label = fwLabel(versionId);
    const { changes } = db.prepare('DELETE FROM card_firmware WHERE card_id = ? AND version_id = ?').run(card.id, versionId);
    if (changes) logActivity({ boardId: card.board_id, cardId: card.id, userId: user.id, action: 'card.firmware_unlinked', detail: label || 'versão' });
    return cardDetail(card.id);
  });

  // Checklist
  r.post('/api/cards/:id/checklist', async ({ req, params }) => {
    const cardId = intId(params.id);
    getCardOr404(cardId);
    const b = await readJson(req);
    const max = db.prepare('SELECT COALESCE(MAX(position), 0) AS m FROM checklist_items WHERE card_id = ?').get(cardId).m;
    db.prepare('INSERT INTO checklist_items (card_id, text, position) VALUES (?,?,?)').run(cardId, str(b.text, 'texto', 500), max + 1);
    return cardDetail(cardId);
  });

  r.patch('/api/checklist/:id', async ({ req, params }) => {
    const id = intId(params.id);
    const item = db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(id);
    if (!item) fail(404, 'Item não encontrado.');
    getCardOr404(item.card_id);
    const b = await readJson(req);
    if (b.text !== undefined) db.prepare('UPDATE checklist_items SET text = ? WHERE id = ?').run(str(b.text, 'texto', 500), id);
    if (b.done !== undefined) db.prepare('UPDATE checklist_items SET done = ? WHERE id = ?').run(b.done ? 1 : 0, id);
    return cardDetail(item.card_id);
  });

  r.delete('/api/checklist/:id', ({ params }) => {
    const id = intId(params.id);
    const item = db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(id);
    if (!item) fail(404, 'Item não encontrado.');
    getCardOr404(item.card_id);
    db.prepare('DELETE FROM checklist_items WHERE id = ?').run(id);
    return cardDetail(item.card_id);
  });

  // Comentários
  r.post('/api/cards/:id/comments', async ({ req, params, user }) => {
    const cardId = intId(params.id);
    getCardOr404(cardId);
    const b = await readJson(req);
    db.prepare('INSERT INTO comments (card_id, user_id, body) VALUES (?,?,?)').run(cardId, user.id, str(b.body, 'comentário', 10000));
    return cardDetail(cardId);
  });

  r.delete('/api/comments/:id', ({ params, user }) => {
    const id = intId(params.id);
    const c = db.prepare('SELECT * FROM comments WHERE id = ?').get(id);
    if (!c) fail(404, 'Comentário não encontrado.');
    getCardOr404(c.card_id);
    if (c.user_id !== user.id && !hasFullContent(user)) fail(403, 'Você só pode excluir seus próprios comentários.');
    db.prepare('DELETE FROM comments WHERE id = ?').run(id);
    return cardDetail(c.card_id);
  });

  // Anexos — corpo bruto, nome do arquivo no cabeçalho X-Filename (URI-encoded).
  r.post('/api/cards/:id/attachments', async ({ req, params, user }) => {
    const cardId = intId(params.id);
    const card = getCardOr404(cardId);
    let filename;
    try { filename = decodeURIComponent(String(req.headers['x-filename'] || '')); } catch { filename = ''; }
    filename = filename.replace(/[\\/\r\n"]/g, '_').trim().slice(0, 200);
    if (!filename) fail(400, 'Nome do arquivo ausente.');
    const buf = await readBody(req, MAX_UPLOAD);
    if (!buf.length) fail(400, 'Arquivo vazio.');
    const mime = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].slice(0, 100);
    const stored = randomBytes(16).toString('hex');
    writeFileSync(join(UPLOAD_DIR, stored), buf);
    db.prepare('INSERT INTO attachments (card_id, user_id, filename, mime, size, stored_name) VALUES (?,?,?,?,?,?)')
      .run(cardId, user.id, filename, mime, buf.length, stored);
    logActivity({ boardId: card.board_id, cardId, userId: user.id, action: 'card.attachment', detail: filename });
    return cardDetail(cardId);
  });

  r.get('/api/attachments/:id', ({ params, query, res }) => {
    const a = db.prepare('SELECT * FROM attachments WHERE id = ?').get(intId(params.id));
    if (a) getCardOr404(a.card_id);
    const path = a && join(UPLOAD_DIR, a.stored_name);
    if (!a || !existsSync(path)) fail(404, 'Anexo não encontrado.');
    const inline = query.get('inline') === '1' && INLINE_MIME.has(a.mime);
    res.writeHead(200, {
      'Content-Type': inline ? a.mime : 'application/octet-stream',
      'Content-Length': a.size,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    createReadStream(path).pipe(res);
  });

  r.delete('/api/attachments/:id', ({ params, user }) => {
    const a = db.prepare('SELECT * FROM attachments WHERE id = ?').get(intId(params.id));
    if (a) getCardOr404(a.card_id);
    if (!a) fail(404, 'Anexo não encontrado.');
    db.prepare('DELETE FROM attachments WHERE id = ?').run(a.id);
    try { unlinkSync(join(UPLOAD_DIR, a.stored_name)); } catch {}
    const boardId = db.prepare('SELECT board_id FROM cards WHERE id = ?').get(a.card_id)?.board_id ?? null;
    logActivity({ boardId, cardId: a.card_id, userId: user.id, action: 'card.attachment_removed', detail: a.filename });
    return cardDetail(a.card_id);
  });

  // Registro de atividades de um quadro
  r.get('/api/boards/:id/activity', ({ params }) => {
    const id = intId(params.id);
    getBoardOr404(id);
    return {
      activity: db.prepare(`SELECT a.*, u.name AS user_name, c.title AS card_title FROM activity a
        LEFT JOIN users u ON u.id = a.user_id LEFT JOIN cards c ON c.id = a.card_id
        WHERE a.board_id = ? ORDER BY a.id DESC LIMIT 200`).all(id),
    };
  });
}
