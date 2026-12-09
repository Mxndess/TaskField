// Lixeira: tarefas, quadros, modelos, versões de firmware, scripts e materiais de marca excluídos ficam restauráveis por 30 dias.
// Restaurar: o setor responsável pelo item (quadros/tarefas: qualquer setor). Excluir definitivamente / esvaziar: só administrador.
import { db, tx, logActivity, TRASH_DAYS } from '../db.js';
import { fail, intId } from '../http.js';
import { requireAdmin, requireSector, sectorsOf } from '../auth.js';
import { hardDeleteBoard, hardDeleteCard, hardDeleteModel, hardDeleteVersion, hardDeleteScript, hardDeleteBrandAsset } from '../purge.js';

const TYPES = {
  board: { table: 'boards', hard: hardDeleteBoard, label: 'Quadro' },
  card: { table: 'cards', hard: hardDeleteCard, label: 'Tarefa' },
  model: { table: 'equipment_models', hard: hardDeleteModel, label: 'Modelo de firmware', sector: 'suporte' },
  version: { table: 'firmware_versions', hard: hardDeleteVersion, label: 'Versão de firmware', sector: 'suporte' },
  script: { table: 'equipment_scripts', hard: hardDeleteScript, label: 'Script de equipamento', sector: 'suporte' },
  brand: { table: 'brand_assets', hard: hardDeleteBrandAsset, label: 'Material de marca', sector: 'marketing' },
};

const purgeAt = `datetime(t.deleted_at, '+${TRASH_DAYS} days')`;

/** Itens na lixeira. Itens "dentro" de algo também excluído aparecem só pelo pai (ex.: tarefas de um quadro excluído). */
function listTrash() {
  const q = (sql) => db.prepare(sql).all();
  return [
    ...q(`SELECT 'board' AS type, t.id, t.name AS label, '' AS context, t.deleted_at, ${purgeAt} AS purge_at, u.name AS deleted_by_name,
          (SELECT COUNT(*) FROM cards c WHERE c.board_id = t.id AND c.deleted_at IS NULL) AS children
        FROM boards t LEFT JOIN users u ON u.id = t.deleted_by WHERE t.deleted_at IS NOT NULL`),
    ...q(`SELECT 'card' AS type, t.id, t.title AS label, b.name AS context, t.deleted_at, ${purgeAt} AS purge_at, u.name AS deleted_by_name, 0 AS children
        FROM cards t JOIN boards b ON b.id = t.board_id LEFT JOIN users u ON u.id = t.deleted_by
        WHERE t.deleted_at IS NOT NULL AND b.deleted_at IS NULL`),
    ...q(`SELECT 'model' AS type, t.id, t.name AS label, t.category AS context, t.deleted_at, ${purgeAt} AS purge_at, u.name AS deleted_by_name,
          (SELECT COUNT(*) FROM firmware_versions v WHERE v.model_id = t.id AND v.deleted_at IS NULL) AS children
        FROM equipment_models t LEFT JOIN users u ON u.id = t.deleted_by WHERE t.deleted_at IS NOT NULL`),
    ...q(`SELECT 'version' AS type, t.id, m.name || ' ' || t.version AS label, m.name AS context, t.deleted_at, ${purgeAt} AS purge_at, u.name AS deleted_by_name, 0 AS children
        FROM firmware_versions t JOIN equipment_models m ON m.id = t.model_id LEFT JOIN users u ON u.id = t.deleted_by
        WHERE t.deleted_at IS NOT NULL AND m.deleted_at IS NULL`),
    ...q(`SELECT 'script' AS type, t.id, m.name || ' · ' || t.name AS label, m.name AS context, t.deleted_at, ${purgeAt} AS purge_at, u.name AS deleted_by_name, 0 AS children
        FROM equipment_scripts t JOIN equipment_models m ON m.id = t.model_id LEFT JOIN users u ON u.id = t.deleted_by
        WHERE t.deleted_at IS NOT NULL AND m.deleted_at IS NULL`),
    ...q(`SELECT 'brand' AS type, t.id, t.name AS label, '' AS context, t.deleted_at, ${purgeAt} AS purge_at, u.name AS deleted_by_name,
          (SELECT COUNT(*) FROM brand_asset_files f WHERE f.asset_id = t.id) AS children
        FROM brand_assets t LEFT JOIN users u ON u.id = t.deleted_by WHERE t.deleted_at IS NOT NULL`),
  ].sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));
}

function getTrashed(type, id) {
  const T = TYPES[type] || fail(404, 'Tipo inválido.');
  const row = db.prepare(`SELECT * FROM ${T.table} WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
  if (!row) fail(404, 'Item não está na lixeira.');
  return { T, row };
}

/** Apaga de vez o que está na lixeira há mais de 30 dias. Retorna quantos itens foram apagados. */
export function purgeExpired() {
  let n = 0;
  for (const [type, T] of Object.entries(TYPES)) {
    const rows = db.prepare(`SELECT id FROM ${T.table} WHERE deleted_at IS NOT NULL AND deleted_at < datetime('now', '-${TRASH_DAYS} days')`).all();
    for (const r of rows) { TYPES[type].hard(r.id); n++; }
  }
  return n;
}

export default function register(r) {
  r.get('/api/trash', () => ({ items: listTrash().map((it) => ({ ...it, sector: TYPES[it.type].sector || null })), days: TRASH_DAYS }));

  r.post('/api/trash/:type/:id/restore', ({ params, user }) => {
    const { T, row } = getTrashed(params.type, intId(params.id));
    if (T.sector) requireSector(user, T.sector);
    else if (!sectorsOf(user).length) fail(403, 'Seu usuário ainda não tem setor definido. Peça a um administrador.');
    tx(() => {
      if (params.type === 'card') {
        const board = db.prepare('SELECT deleted_at FROM boards WHERE id = ?').get(row.board_id);
        if (board?.deleted_at) fail(400, 'O quadro desta tarefa também está na lixeira. Restaure o quadro primeiro.');
      }
      if (params.type === 'version' || params.type === 'script') {
        const model = db.prepare('SELECT deleted_at FROM equipment_models WHERE id = ?').get(row.model_id);
        if (model?.deleted_at) fail(400, `O modelo ${params.type === 'script' ? 'deste script' : 'desta versão'} também está na lixeira. Restaure o modelo primeiro.`);
      }
      db.prepare(`UPDATE ${T.table} SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(row.id);
      if (params.type === 'card') logActivity({ boardId: row.board_id, cardId: row.id, userId: user.id, action: 'card.restored', detail: row.title });
      if (params.type === 'board') logActivity({ boardId: row.id, userId: user.id, action: 'board.restored_trash', detail: row.name });
    });
    return { ok: true, type: params.type, id: row.id, label: row.name || row.title || row.version };
  });

  r.delete('/api/trash/:type/:id', ({ params, user }) => {
    requireAdmin(user);
    const { T, row } = getTrashed(params.type, intId(params.id));
    T.hard(row.id);
    return { ok: true };
  });

  r.delete('/api/trash', ({ user }) => {
    requireAdmin(user);
    const items = listTrash();
    tx(() => {
      for (const it of items) {
        // Pode já ter sido apagado em cascata (ex.: versão de um modelo apagado antes).
        if (db.prepare(`SELECT 1 FROM ${TYPES[it.type].table} WHERE id = ?`).get(it.id)) TYPES[it.type].hard(it.id);
      }
    });
    return { ok: true, deleted: items.length };
  });
}
