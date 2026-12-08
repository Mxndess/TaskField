// Uso: node migracao/verificar-banco.mjs <pasta de dados>
// Confere a integridade do banco, grava no arquivo principal o que ainda está no .wal
// e mostra um resumo (para comparar antes e depois da migração).
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const file = dir && join(dir, 'planner.db');
if (!file || !existsSync(file)) {
  console.error(`Banco não encontrado em: ${file || '(pasta não informada)'}`);
  process.exit(1);
}

const db = new DatabaseSync(file);
const check = db.prepare('PRAGMA integrity_check').get();
const ok = Object.values(check)[0] === 'ok';
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');

const count = (table, where = '') => {
  try { return db.prepare(`SELECT COUNT(*) AS n FROM ${table} ${where}`).get().n; } catch { return '-'; }
};
const summary = {
  'Usuários': count('users'),
  'Quadros': count('boards', 'WHERE deleted_at IS NULL'),
  'Tarefas': count('cards', 'WHERE deleted_at IS NULL'),
  'Modelos de equipamento': count('equipment_models', 'WHERE deleted_at IS NULL'),
  'Versões de firmware': count('firmware_versions', 'WHERE deleted_at IS NULL'),
  'Scripts': count('equipment_scripts', 'WHERE deleted_at IS NULL'),
  'Clientes': count('clients'),
  'Técnicos': count('technicians'),
  'Agendamentos': count('appointments'),
};
db.close();

function folderSize(p) {
  if (!existsSync(p)) return { files: 0, bytes: 0 };
  let files = 0, bytes = 0;
  for (const e of readdirSync(p, { withFileTypes: true })) {
    const full = join(p, e.name);
    if (e.isDirectory()) { const r = folderSize(full); files += r.files; bytes += r.bytes; }
    else { files++; bytes += statSync(full).size; }
  }
  return { files, bytes };
}
const up = folderSize(join(dir, 'uploads'));

console.log(`  Integridade do banco: ${ok ? 'OK' : 'PROBLEMA -> ' + JSON.stringify(check)}`);
for (const [k, v] of Object.entries(summary)) console.log(`  ${k.padEnd(24)} ${v}`);
console.log(`  ${'Arquivos enviados'.padEnd(24)} ${up.files} (${(up.bytes / 1024 / 1024).toFixed(1)} MB)`);
process.exit(ok ? 0 : 2);
