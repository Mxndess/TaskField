// Configuração: planner.config.json na raiz do projeto (opcional), com variáveis de ambiente por cima.
//   {
//     "dataDir": "C:\\TaskField\\data",         // banco + anexos (fora de pastas sincronizadas!)
//     "backupDir": "C:\\Users\\...\\OneDrive\\Backups",  // onde salvar os backups automáticos (null = desligado)
//     "backupKeep": 30,                                // quantas cópias do banco manter
//     "backupEveryHours": 24,                          // intervalo entre backups automáticos
//     "trustProxy": false                              // true só se um proxy/túnel NESTE PC (Cloudflare Tunnel, Caddy...)
//                                                      // repassa os acessos da internet: aí o IP real e o HTTPS vêm dos cabeçalhos
//   }
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const CONFIG_FILE = join(ROOT, 'planner.config.json');

let file = {};
if (existsSync(CONFIG_FILE)) {
  try {
    file = JSON.parse(readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    console.error(`planner.config.json inválido: ${e.message}`);
    process.exit(1);
  }
}

const num = (v, def) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : def);

export const config = {
  dataDir: resolve(ROOT, process.env.DATA_DIR || file.dataDir || 'data'),
  backupDir: process.env.BACKUP_DIR || file.backupDir || null,
  backupKeep: num(process.env.BACKUP_KEEP ?? file.backupKeep, 30),
  backupEveryHours: num(process.env.BACKUP_EVERY_HOURS ?? file.backupEveryHours, 24),
  // Acesso pela internet (ligado em Usuários → "Acesso pela internet"): portas do HTTPS e da conferência do certificado.
  httpsPort: num(process.env.HTTPS_PORT ?? file.httpsPort, 443),
  acmePort: num(process.env.ACME_HTTP_PORT ?? file.acmePort, 80),
  trustProxy: ['1', 'true'].includes(String(process.env.TRUST_PROXY ?? file.trustProxy ?? '').toLowerCase()),
};
