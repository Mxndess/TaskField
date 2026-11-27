import { db, tx, logActivity } from '../db.js';
import { fail, intId, readJson, str } from '../http.js';
import { requireAdminOrOwner } from '../auth.js';
import { hardDeleteCardsInColumn } from '../purge.js';

const DEFAULT_COLUMNS = ['A fazer', 'Em andamento', 'Concluído'];
const DEFAULT_LABELS = [
  ['Firmware', '#2DD4BF'], ['Hardware', '#F59E0B'], ['Cliente', '#3ecf8e'],
  ['Bug', '#ff6b6b'], ['Melhoria', '#C9BCFF'], ['Instalação', '#FFB547'],
];
const HEX = /^#[0-9a-fA-F]{6}$/;
const color = (v, fallback) => (typeof v === 'string' && HEX.test(v) ? v : fallback);

export function getBoardOr404(id) {
  const b = db.prepare('SELECT * FROM boards WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!b) fail(404, 'Quadro não encontrado.');
  return b;
}

/** Resumo de cartões de um quadro (para a visão em colunas). */
export function boardCards(boardId) {
  const cards = db.prepare(`
    SELECT c.id, c.column_id, c.title, c.priority, c.start_date, c.due_date, c.position, c.completed_at,
      (c.description <> '') AS has_description,
      (SELECT COUNT(*) FROM checklist_items i WHERE i.card_id = c.id) AS checklist_total,
      (SELECT COUNT(*) FROM checklist_items i WHERE i.card_id = c.id AND i.done = 1) AS checklist_done,
      (SELECT COUNT(*) FROM comments m WHERE m.card_id = c.id) AS comments_count,
      (SELECT COUNT(*) FROM attachments a WHERE a.card_id = c.id) AS attachments_count
    FROM cards c WHERE c.board_id = ? AND c.deleted_at IS NULL ORDER BY c.position`).all(boardId);
  const assignees = db.prepare(`SELECT ca.card_id, ca.user_id FROM card_assignees ca JOIN cards c ON c.id = ca.card_id WHERE c.board_id = ?`).all(boardId);
  const labels = db.prepare(`SELECT cl.card_id, cl.label_id FROM card_labels cl JOIN cards c ON c.id = cl.card_id WHERE c.board_id = ?`).all(boardId);
  const firmware = db.prepare(`SELECT cf.card_id, v.id AS version_id, v.version, m.id AS model_id, m.name AS model_name
    FROM card_firmware cf JOIN cards c ON c.id = cf.card_id
    JOIN firmware_versions v ON v.id = cf.version_id JOIN equipment_models m ON m.id = v.model_id
    WHERE c.board_id = ? AND v.deleted_at IS NULL AND m.deleted_at IS NULL ORDER BY m.name, v.version`).all(boardId);
  const byCard = new Map(cards.map((c) => [c.id, { ...c, has_description: !!c.has_description, assignees: [], labels: [], firmware: [] }]));
  for (const a of assignees) byCard.get(a.card_id)?.assignees.push(a.user_id);
  for (const l of labels) byCard.get(l.card_id)?.labels.push(l.label_id);
  for (const { card_id, ...f } of firmware) byCard.get(card_id)?.firmware.push(f);
  return [...byCard.values()];
}

export default function register(r) {
  r.get('/api/boards', ({ query }) => {
    const archived = query.get('archived') === '1' ? 1 : 0;
    const boards = db.prepare(`
      SELECT b.*,
        (SELECT COUNT(*) FROM cards c WHERE c.board_id = b.id AND c.deleted_at IS NULL) AS cards_total,
        (SELECT COUNT(*) FROM cards c WHERE c.board_id = b.id AND c.deleted_at IS NULL AND c.completed_at IS NOT NULL) AS cards_done,
        (SELECT COUNT(*) FROM cards c WHERE c.board_id = b.id AND c.deleted_at IS NULL AND c.completed_at IS NULL AND c.due_date < date('now','localtime')) AS cards_late
      FROM boards b WHERE b.archived = ? AND b.deleted_at IS NULL ORDER BY b.name COLLATE NOCASE`).all(archived);
    const archived_count = db.prepare('SELECT COUNT(*) AS n FROM boards WHERE archived = 1 AND deleted_at IS NULL').get().n;
    return { boards, archived_count };
  });

  r.post('/api/boards', async ({ req, user }) => {
    const b = await readJson(req);
    const name = str(b.name, 'nome', 120);
    const id = tx(() => {
      const { lastInsertRowid } = db.prepare('INSERT INTO boards (name, description, color, created_by) VALUES (?,?,?,?)')
        .run(name, String(b.description || '').slice(0, 2000), color(b.color, '#0D9488'), user.id);
      const boardId = Number(lastInsertRowid);
      const insCol = db.prepare('INSERT INTO columns (board_id, name, position) VALUES (?,?,?)');
      DEFAULT_COLUMNS.forEach((n, i) => insCol.run(boardId, n, i + 1));
      const insLabel = db.prepare('INSERT INTO labels (board_id, name, color) VALUES (?,?,?)');
      DEFAULT_LABELS.forEach(([n, c]) => insLabel.run(boardId, n, c));
      logActivity({ boardId, userId: user.id, action: 'board.created', detail: name });
      return boardId;
    });
    return { board: getBoardOr404(id) };
  });

  r.get('/api/boards/:id', ({ params }) => {
    const id = intId(params.id);
    const board = getBoardOr404(id);
    return {
      board,
      columns: db.prepare('SELECT * FROM columns WHERE board_id = ? ORDER BY position').all(id),
      labels: db.prepare('SELECT * FROM labels WHERE board_id = ? ORDER BY id').all(id),
      cards: boardCards(id),
    };
  });

  r.patch('/api/boards/:id', async ({ req, params, user }) => {
    const id = intId(params.id);
    getBoardOr404(id);
    const b = await readJson(req);
    if (b.name !== undefined) db.prepare('UPDATE boards SET name = ? WHERE id = ?').run(str(b.name, 'nome', 120), id);
    if (b.description !== undefined) db.prepare('UPDATE boards SET description = ? WHERE id = ?').run(String(b.description).slice(0, 2000), id);
    if (b.color !== undefined) db.prepare('UPDATE boards SET color = ? WHERE id = ?').run(color(b.color, '#0D9488'), id);
    if (b.archived !== undefined) {
      db.prepare('UPDATE boards SET archived = ? WHERE id = ?').run(b.archived ? 1 : 0, id);
      logActivity({ boardId: id, userId: user.id, action: b.archived ? 'board.archived' : 'board.restored' });
    }
    return { board: getBoardOr404(id) };
  });

  r.delete('/api/boards/:id', ({ params, user }) => {
    const id = intId(params.id);
    const board = getBoardOr404(id);
    requireAdminOrOwner(user, board.created_by, 'o quadro');
    // Vai para a lixeira (restaurável por 30 dias), junto com tudo o que está dentro dele.
    db.prepare("UPDATE boards SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?").run(user.id, id);
    logActivity({ boardId: id, userId: user.id, action: 'board.trashed', detail: board.name });
    return { ok: true, trashed: true };
  });

  // Colunas
  r.post('/api/boards/:id/columns', async ({ req, params }) => {
    const boardId = intId(params.id);
    getBoardOr404(boardId);
    const b = await readJson(req);
    const max = db.prepare('SELECT COALESCE(MAX(position), 0) AS m FROM columns WHERE board_id = ?').get(boardId).m;
    const { lastInsertRowid } = db.prepare('INSERT INTO columns (board_id, name, position) VALUES (?,?,?)')
      .run(boardId, str(b.name, 'nome', 80), max + 1);
    return { column: db.prepare('SELECT * FROM columns WHERE id = ?').get(lastInsertRowid) };
  });

  r.patch('/api/columns/:id', async ({ req, params }) => {
    const id = intId(params.id);
    if (!db.prepare('SELECT 1 FROM columns WHERE id = ?').get(id)) fail(404, 'Coluna não encontrada.');
    const b = await readJson(req);
    if (b.name !== undefined) db.prepare('UPDATE columns SET name = ? WHERE id = ?').run(str(b.name, 'nome', 80), id);
    if (typeof b.position === 'number' && Number.isFinite(b.position)) db.prepare('UPDATE columns SET position = ? WHERE id = ?').run(b.position, id);
    return { column: db.prepare('SELECT * FROM columns WHERE id = ?').get(id) };
  });

  r.delete('/api/columns/:id', ({ params }) => {
    const id = intId(params.id);
    const col = db.prepare('SELECT * FROM columns WHERE id = ?').get(id);
    if (!col) fail(404, 'Coluna não encontrada.');
    getBoardOr404(col.board_id);
    const n = db.prepare('SELECT COUNT(*) AS n FROM cards WHERE column_id = ? AND deleted_at IS NULL').get(id).n;
    if (n > 0) fail(400, 'Mova ou exclua as tarefas desta coluna antes de excluí-la.');
    // Tarefas desta coluna que estavam na lixeira não teriam para onde voltar: são apagadas de vez.
    hardDeleteCardsInColumn(id);
    db.prepare('DELETE FROM columns WHERE id = ?').run(id);
    return { ok: true };
  });

  // Etiquetas
  r.post('/api/boards/:id/labels', async ({ req, params }) => {
    const boardId = intId(params.id);
    getBoardOr404(boardId);
    const b = await readJson(req);
    const { lastInsertRowid } = db.prepare('INSERT INTO labels (board_id, name, color) VALUES (?,?,?)')
      .run(boardId, str(b.name, 'nome', 40), color(b.color, '#2DD4BF'));
    return { label: db.prepare('SELECT * FROM labels WHERE id = ?').get(lastInsertRowid) };
  });

  r.patch('/api/labels/:id', async ({ req, params }) => {
    const id = intId(params.id);
    if (!db.prepare('SELECT 1 FROM labels WHERE id = ?').get(id)) fail(404, 'Etiqueta não encontrada.');
    const b = await readJson(req);
    if (b.name !== undefined) db.prepare('UPDATE labels SET name = ? WHERE id = ?').run(str(b.name, 'nome', 40), id);
    if (b.color !== undefined) db.prepare('UPDATE labels SET color = ? WHERE id = ?').run(color(b.color, '#2DD4BF'), id);
    return { label: db.prepare('SELECT * FROM labels WHERE id = ?').get(id) };
  });

  r.delete('/api/labels/:id', ({ params }) => {
    db.prepare('DELETE FROM labels WHERE id = ?').run(intId(params.id));
    return { ok: true };
  });
}
