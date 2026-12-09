// Exclusão definitiva (sem volta) — usada pela lixeira e pela exclusão de colunas.
// Remove também os arquivos em disco (anexos, .zip e binários) que o CASCADE do banco não alcança.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { db, UPLOAD_DIR } from './db.js';

const removeFiles = (names) => names.filter(Boolean).forEach((n) => rm(join(UPLOAD_DIR, n), { force: true }).catch(() => {}));

const attachmentsOfCards = (where, ...args) =>
  db.prepare(`SELECT a.stored_name FROM attachments a JOIN cards c ON c.id = a.card_id WHERE ${where}`).all(...args).map((r) => r.stored_name);

const filesOfVersions = (where, ...args) =>
  db.prepare(`SELECT source_stored, binary_stored FROM firmware_versions WHERE ${where}`).all(...args).flatMap((r) => [r.source_stored, r.binary_stored]);

export function hardDeleteCard(id) {
  const files = attachmentsOfCards('c.id = ?', id);
  db.prepare('DELETE FROM cards WHERE id = ?').run(id);
  removeFiles(files);
}

export function hardDeleteBoard(id) {
  const files = attachmentsOfCards('c.board_id = ?', id);
  db.prepare('DELETE FROM boards WHERE id = ?').run(id);
  removeFiles(files);
}

/** Apaga de vez as tarefas (normalmente as que estão na lixeira) de uma coluna, antes de excluir a coluna. */
export function hardDeleteCardsInColumn(columnId) {
  const files = attachmentsOfCards('c.column_id = ?', columnId);
  db.prepare('DELETE FROM cards WHERE column_id = ?').run(columnId);
  removeFiles(files);
}

export function hardDeleteVersion(id) {
  const files = filesOfVersions('id = ?', id);
  db.prepare('DELETE FROM firmware_versions WHERE id = ?').run(id);
  removeFiles(files);
}

const filesOfScripts = (where, ...args) =>
  db.prepare(`SELECT file_stored FROM equipment_scripts WHERE ${where}`).all(...args).map((r) => r.file_stored);

export function hardDeleteScript(id) {
  const files = filesOfScripts('id = ?', id);
  db.prepare('DELETE FROM equipment_scripts WHERE id = ?').run(id);
  removeFiles(files);
}

export function hardDeleteBrandAsset(id) {
  const files = db.prepare('SELECT stored_name FROM brand_asset_files WHERE asset_id = ?').all(id).map((r) => r.stored_name);
  db.prepare('DELETE FROM brand_assets WHERE id = ?').run(id);
  removeFiles(files);
}

export function hardDeleteModel(id) {
  const files = [...filesOfVersions('model_id = ?', id), ...filesOfScripts('model_id = ?', id)];
  db.prepare('DELETE FROM equipment_models WHERE id = ?').run(id);
  removeFiles(files);
}

export { removeFiles };
