// Backup automático: cópia consistente do banco (VACUUM INTO, funciona com o servidor ligado)
// + cópia incremental dos anexos/arquivos de firmware. Mantém as últimas N cópias do banco.
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { db, UPLOAD_DIR } from './db.js';
import { config } from './config.js';

const PREFIX = 'planner-';
const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

function listBackups() {
  if (!config.backupDir || !existsSync(config.backupDir)) return [];
  return readdirSync(config.backupDir)
    .filter((f) => f.startsWith(PREFIX) && f.endsWith('.db'))
    .map((f) => { const st = statSync(join(config.backupDir, f)); return { file: f, at: st.mtime.toISOString(), size: st.size }; })
    .sort((a, b) => b.at.localeCompare(a.at));
}

let running = false;

/** Faz um backup agora. Retorna o resumo. */
export function runBackup() {
  if (!config.backupDir) throw new Error('Backup desligado: defina "backupDir" em planner.config.json.');
  if (running) throw new Error('Já existe um backup em andamento.');
  running = true;
  try {
    mkdirSync(config.backupDir, { recursive: true });
    const final = join(config.backupDir, `${PREFIX}${stamp()}.db`);
    const tmp = `${final}.tmp`;
    rmSync(tmp, { force: true });
    // Grava num arquivo temporário e só depois renomeia: o OneDrive nunca sincroniza um arquivo pela metade.
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    renameSync(tmp, final);

    // Anexos: os nomes são únicos e não mudam, então basta copiar os que ainda não estão no backup.
    const upDest = join(config.backupDir, 'uploads');
    mkdirSync(upDest, { recursive: true });
    let copied = 0;
    for (const f of readdirSync(UPLOAD_DIR)) {
      const src = join(UPLOAD_DIR, f);
      const dst = join(upDest, f);
      if (!statSync(src).isFile()) continue;
      if (!existsSync(dst) || statSync(dst).size !== statSync(src).size) { copyFileSync(src, dst); copied++; }
    }

    // Mantém só as últimas N cópias do banco.
    const all = listBackups();
    for (const old of all.slice(config.backupKeep)) rmSync(join(config.backupDir, old.file), { force: true });

    const size = statSync(final).size;
    console.log(`Backup feito: ${final} (${Math.round(size / 1024)} KB, ${copied} arquivo(s) novo(s))`);
    return { file: final, size, uploadsCopied: copied };
  } finally {
    running = false;
  }
}

export function backupStatus() {
  const list = listBackups();
  return {
    enabled: !!config.backupDir,
    dir: config.backupDir,
    dataDir: config.dataDir,
    keep: config.backupKeep,
    everyHours: config.backupEveryHours,
    count: list.length,
    last: list[0] || null,
  };
}

/** Faz backup ao iniciar (se o último for antigo) e confere de hora em hora. */
export function scheduleBackups() {
  if (!config.backupDir) {
    console.log('Backup automático desligado (sem "backupDir" em planner.config.json).');
    return;
  }
  const check = () => {
    try {
      const last = listBackups()[0];
      const ageH = last ? (Date.now() - new Date(last.at).getTime()) / 3600e3 : Infinity;
      if (ageH >= config.backupEveryHours) runBackup();
    } catch (e) {
      console.error('Backup automático falhou:', e.message);
    }
  };
  setTimeout(check, 15_000).unref();
  setInterval(check, 3600e3).unref();
  console.log(`Backup automático: a cada ${config.backupEveryHours}h em ${config.backupDir} (mantém ${config.backupKeep}).`);
}
