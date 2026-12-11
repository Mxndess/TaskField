// Banco de dados SQLite embutido no Node (node:sqlite) — sem dependências externas.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { config } from './config.js';

export const DATA_DIR = config.dataDir;
export const UPLOAD_DIR = join(DATA_DIR, 'uploads');
mkdirSync(UPLOAD_DIR, { recursive: true });

export const db = new DatabaseSync(join(DATA_DIR, 'planner.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member','viewer','content')),
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS boards (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color       TEXT NOT NULL DEFAULT '#0D9488',
  archived    INTEGER NOT NULL DEFAULT 0,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS columns (
  id       INTEGER PRIMARY KEY,
  board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  name     TEXT NOT NULL,
  position REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS labels (
  id       INTEGER PRIMARY KEY,
  board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  name     TEXT NOT NULL,
  color    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cards (
  id           INTEGER PRIMARY KEY,
  board_id     INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  column_id    INTEGER NOT NULL REFERENCES columns(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  priority     INTEGER NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 4),
  start_date   TEXT,
  due_date     TEXT,
  position     REAL NOT NULL DEFAULT 0,
  completed_at TEXT,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cards_board ON cards(board_id);

CREATE TABLE IF NOT EXISTS card_assignees (
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id, user_id)
);

CREATE TABLE IF NOT EXISTS card_labels (
  card_id  INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id, label_id)
);

CREATE TABLE IF NOT EXISTS checklist_items (
  id       INTEGER PRIMARY KEY,
  card_id  INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  text     TEXT NOT NULL,
  done     INTEGER NOT NULL DEFAULT 0,
  position REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS comments (
  id         INTEGER PRIMARY KEY,
  card_id    INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS attachments (
  id          INTEGER PRIMARY KEY,
  card_id     INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  filename    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  stored_name TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Registro de atividades (quem fez o quê e quando)
CREATE TABLE IF NOT EXISTS activity (
  id         INTEGER PRIMARY KEY,
  board_id   INTEGER REFERENCES boards(id) ON DELETE CASCADE,
  card_id    INTEGER REFERENCES cards(id) ON DELETE CASCADE,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_activity_card ON activity(card_id);

-- ---------- Firmware ----------
CREATE TABLE IF NOT EXISTS equipment_models (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  manufacturer TEXT NOT NULL DEFAULT '',
  category     TEXT NOT NULL DEFAULT '',
  description  TEXT NOT NULL DEFAULT '',
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS firmware_versions (
  id              INTEGER PRIMARY KEY,
  model_id        INTEGER NOT NULL REFERENCES equipment_models(id) ON DELETE CASCADE,
  version         TEXT NOT NULL,
  release_date    TEXT,
  status          TEXT NOT NULL DEFAULT 'testing' CHECK (status IN ('dev','testing','stable','deprecated')),
  is_current      INTEGER NOT NULL DEFAULT 0,
  changelog       TEXT NOT NULL DEFAULT '',
  source_stored   TEXT, source_name TEXT, source_size INTEGER, source_sha256 TEXT,
  binary_stored   TEXT, binary_name TEXT, binary_size INTEGER, binary_sha256 TEXT,
  created_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (model_id, version)
);

-- Registro manual de atualizações feitas em campo
CREATE TABLE IF NOT EXISTS firmware_updates (
  id           INTEGER PRIMARY KEY,
  model_id     INTEGER NOT NULL REFERENCES equipment_models(id) ON DELETE CASCADE,
  version_id   INTEGER REFERENCES firmware_versions(id) ON DELETE SET NULL,
  version_text TEXT NOT NULL,
  from_version TEXT NOT NULL DEFAULT '',
  target       TEXT NOT NULL,
  quantity     INTEGER,
  update_date  TEXT NOT NULL,
  notes        TEXT NOT NULL DEFAULT '',
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_fw_updates_model ON firmware_updates(model_id);

-- Vínculo entre tarefas e versões de firmware
CREATE TABLE IF NOT EXISTS card_firmware (
  card_id    INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  version_id INTEGER NOT NULL REFERENCES firmware_versions(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (card_id, version_id)
);
CREATE INDEX IF NOT EXISTS idx_card_firmware_version ON card_firmware(version_id);

-- Tokens de API pessoais (integração com IA / MCP). Guardamos só o hash SHA-256.
CREATE TABLE IF NOT EXISTS api_tokens (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  prefix       TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);

-- ---------- Agendamento de técnicos (os técnicos NÃO têm login) ----------
CREATE TABLE IF NOT EXISTS technicians (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'outsourced' CHECK (kind IN ('own','outsourced')),
  phone        TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL DEFAULT '',
  document     TEXT NOT NULL DEFAULT '',
  pix          TEXT NOT NULL DEFAULT '',
  address      TEXT NOT NULL DEFAULT '',
  lat          REAL,
  lng          REAL,
  price_per_km REAL NOT NULL DEFAULT 0,
  services     TEXT NOT NULL DEFAULT '',
  notes        TEXT NOT NULL DEFAULT '',
  active       INTEGER NOT NULL DEFAULT 1,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS clients (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  phone        TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL DEFAULT '',
  address      TEXT NOT NULL DEFAULT '',
  lat          REAL,
  lng          REAL,
  notes        TEXT NOT NULL DEFAULT '',
  active       INTEGER NOT NULL DEFAULT 1,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS appointments (
  id                 INTEGER PRIMARY KEY,
  type               TEXT NOT NULL DEFAULT 'installation' CHECK (type IN ('installation','maintenance','removal','swap','other')),
  status             TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','confirmed','in_progress','done','canceled')),
  client_id          INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  technician_id      INTEGER REFERENCES technicians(id) ON DELETE SET NULL,
  date               TEXT NOT NULL,
  start_time         TEXT,
  end_time           TEXT,
  address            TEXT NOT NULL DEFAULT '',
  lat                REAL,
  lng                REAL,
  vehicles           TEXT NOT NULL DEFAULT '',
  vehicles_count     INTEGER NOT NULL DEFAULT 1,
  model_id           INTEGER REFERENCES equipment_models(id) ON DELETE SET NULL,
  version_id         INTEGER REFERENCES firmware_versions(id) ON DELETE SET NULL,
  notes              TEXT NOT NULL DEFAULT '',
  distance_km        REAL,
  distance_source    TEXT,
  round_trip         INTEGER NOT NULL DEFAULT 1,
  price_per_km       REAL,
  estimated_cost     REAL,
  final_cost         REAL,
  paid_at            TEXT,
  firmware_update_id INTEGER REFERENCES firmware_updates(id) ON DELETE SET NULL,
  completed_at       TEXT,
  created_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_appt_date ON appointments(date);
CREATE INDEX IF NOT EXISTS idx_appt_tech ON appointments(technician_id, date);
`);

// ---------- Migrações de bancos criados por versões anteriores ----------

// 1) Perfil "viewer" (somente leitura): o CHECK antigo só aceitava admin/member.
//    SQLite não altera CHECK, então a tabela é recriada (procedimento oficial com foreign_keys OFF).
{
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()?.sql || '';
  if (!sql.includes("'viewer'")) {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE TABLE users_new (
          id            INTEGER PRIMARY KEY,
          name          TEXT NOT NULL,
          email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member','viewer')),
          active        INTEGER NOT NULL DEFAULT 1,
          created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO users_new (id, name, email, password_hash, role, active, created_at)
          SELECT id, name, email, password_hash, role, active, created_at FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
      `);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

// 2) Lixeira: exclusão "suave" com data e autor, para restaurar em até 30 dias.
for (const table of ['boards', 'cards', 'equipment_models', 'firmware_versions']) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes('deleted_at')) db.exec(`ALTER TABLE ${table} ADD COLUMN deleted_at TEXT`);
  if (!cols.includes('deleted_by')) db.exec(`ALTER TABLE ${table} ADD COLUMN deleted_by INTEGER`);
}

// 3) Preço por tipo de serviço (além do valor por km): tabela no técnico e valores gravados na visita.
{
  const addCols = (table, defs) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    for (const [name, def] of defs) if (!cols.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  };
  addCols('technicians', [['service_prices', "TEXT NOT NULL DEFAULT '{}'"]]);
  addCols('appointments', [['service_price', 'REAL'], ['service_unit', 'TEXT'], ['service_cost', 'REAL'], ['travel_cost', 'REAL'],
    ['block_override_by', 'INTEGER'], ['block_override_at', 'TEXT']]);
}

// 4) Indisponibilidade de técnicos (folga, férias...). Período simples ou recorrente por dia da semana.
//    Exclusão "suave" para manter o registro de quem criou e quem removeu.
db.exec(`
CREATE TABLE IF NOT EXISTS technician_blocks (
  id            INTEGER PRIMARY KEY,
  technician_id INTEGER NOT NULL REFERENCES technicians(id) ON DELETE CASCADE,
  start_date    TEXT NOT NULL,
  end_date      TEXT,
  start_time    TEXT,
  end_time      TEXT,
  weekdays      TEXT,
  reason        TEXT NOT NULL DEFAULT 'other' CHECK (reason IN ('day_off','vacation','sick','other_job','other')),
  notes         TEXT NOT NULL DEFAULT '',
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at    TEXT,
  deleted_by    INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_blocks_tech ON technician_blocks(technician_id, start_date);
`);

// 5) Status "Em execução" foi removido (os técnicos não usam o site, ninguém atualizava em tempo real).
db.exec("UPDATE appointments SET status = 'confirmed' WHERE status = 'in_progress'");

// 6) Tipos de serviço editáveis + vários serviços por visita.
db.exec(`
CREATE TABLE IF NOT EXISTS service_types (
  key        TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  active     INTEGER NOT NULL DEFAULT 1,
  builtin    INTEGER NOT NULL DEFAULT 0,
  position   REAL NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS appointment_services (
  id             INTEGER PRIMARY KEY,
  appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  service_key    TEXT NOT NULL,
  name           TEXT NOT NULL,
  quantity       REAL NOT NULL DEFAULT 1,
  unit           TEXT NOT NULL DEFAULT 'vehicle' CHECK (unit IN ('vehicle','visit')),
  unit_price     REAL,
  cost           REAL,
  position       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_appt_services ON appointment_services(appointment_id);
`);
{
  const seed = db.prepare('INSERT OR IGNORE INTO service_types (key, name, active, builtin, position) VALUES (?,?,?,1,?)');
  [['installation', 'Instalação', 1], ['maintenance', 'Manutenção', 1], ['removal', 'Retirada', 1], ['swap', 'Troca de equipamento', 1], ['other', 'Outro', 0]]
    .forEach(([k, n, act], i) => seed.run(k, n, act, i + 1));

  // A coluna appointments.type tinha um CHECK com os tipos fixos: recria a tabela sem ele (procedimento oficial do SQLite).
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'appointments'").get()?.sql || '';
  if (/CHECK\s*\(\s*type\s+IN/i.test(sql)) {
    const cols = db.prepare('PRAGMA table_info(appointments)').all().map((c) => c.name).join(', ');
    const newSql = sql.replace(/CHECK\s*\(\s*type\s+IN\s*\([^)]*\)\s*\)/i, '').replace(/CREATE TABLE\s+"?appointments"?/i, 'CREATE TABLE appointments_new');
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(newSql);
      db.exec(`INSERT INTO appointments_new (${cols}) SELECT ${cols} FROM appointments`);
      db.exec('DROP TABLE appointments');
      db.exec('ALTER TABLE appointments_new RENAME TO appointments');
      db.exec('CREATE INDEX IF NOT EXISTS idx_appt_date ON appointments(date)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_appt_tech ON appointments(technician_id, date)');
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }

  // Visitas antigas (um tipo só) ganham a linha de serviço equivalente, com os mesmos valores.
  const orphans = db.prepare(`SELECT a.* FROM appointments a WHERE NOT EXISTS (SELECT 1 FROM appointment_services s WHERE s.appointment_id = a.id)`).all();
  if (orphans.length) {
    const names = Object.fromEntries(db.prepare('SELECT key, name FROM service_types').all().map((t) => [t.key, t.name]));
    const ins = db.prepare('INSERT INTO appointment_services (appointment_id, service_key, name, quantity, unit, unit_price, cost, position) VALUES (?,?,?,?,?,?,?,0)');
    for (const a of orphans) {
      const unit = a.service_unit === 'visit' ? 'visit' : 'vehicle';
      ins.run(a.id, a.type, names[a.type] || a.type, unit === 'visit' ? 1 : (a.vehicles_count || 1), unit, a.service_price ?? null, a.service_cost ?? null);
    }
  }
}

// 7) Scripts de equipamento: arquivo por versão de script, ligado a um modelo e (opcionalmente) a clientes.
db.exec(`
CREATE TABLE IF NOT EXISTS equipment_scripts (
  id          INTEGER PRIMARY KEY,
  model_id    INTEGER NOT NULL REFERENCES equipment_models(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  notes       TEXT NOT NULL DEFAULT '',
  file_stored TEXT, file_name TEXT, file_size INTEGER, file_sha256 TEXT,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at  TEXT,
  deleted_by  INTEGER,
  UNIQUE (model_id, name)
);
CREATE TABLE IF NOT EXISTS script_clients (
  script_id  INTEGER NOT NULL REFERENCES equipment_scripts(id) ON DELETE CASCADE,
  client_id  INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (script_id, client_id)
);
CREATE INDEX IF NOT EXISTS idx_script_clients_client ON script_clients(client_id);
`);

// 8) Configurações do sistema guardadas no banco (ex.: chave do Google Maps). Vão junto no backup e na migração.
db.exec(`
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// 9) Marca e materiais (marketing): cada material tem vários arquivos (ex.: logo em SVG, PNG e PDF),
//    pode estar ligado a um equipamento e, na categoria "cores", guarda a paleta da marca.
db.exec(`
CREATE TABLE IF NOT EXISTS brand_assets (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL DEFAULT 'outro',
  description TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'current' CHECK (status IN ('current','obsolete')),
  model_id    INTEGER REFERENCES equipment_models(id) ON DELETE SET NULL,
  colors      TEXT NOT NULL DEFAULT '[]',
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at  TEXT,
  deleted_by  INTEGER
);
CREATE TABLE IF NOT EXISTS brand_asset_files (
  id          INTEGER PRIMARY KEY,
  asset_id    INTEGER NOT NULL REFERENCES brand_assets(id) ON DELETE CASCADE,
  stored_name TEXT NOT NULL,
  name        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  sha256      TEXT NOT NULL,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_brand_files_asset ON brand_asset_files(asset_id);
CREATE INDEX IF NOT EXISTS idx_brand_assets_model ON brand_assets(model_id);
`);

// 10) Equipe de Marketing: só ela (e administradores) altera "Marca e materiais".
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'marketing')) {
  db.exec('ALTER TABLE users ADD COLUMN marketing INTEGER NOT NULL DEFAULT 0');
}

// 11) Perfis de acesso por setor (Suporte, Agendamento, Marketing; vários por pessoa). Administrador continua em role.
// Membros e visualizadores existentes viram Suporte (+ Marketing se já eram da equipe). A coluna "marketing" fica sem uso.
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'sectors')) {
  db.exec(`ALTER TABLE users ADD COLUMN sectors TEXT NOT NULL DEFAULT '';
    UPDATE users SET sectors = CASE WHEN marketing = 1 THEN 'suporte,marketing' ELSE 'suporte' END WHERE role <> 'admin';
    UPDATE users SET role = 'member' WHERE role = 'viewer';`);
}

// 12) Perfil Técnico: o usuário fica ligado a um técnico da agenda e só vê o que é dele.
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'technician_id')) {
  db.exec('ALTER TABLE users ADD COLUMN technician_id INTEGER REFERENCES technicians(id) ON DELETE SET NULL');
}

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return fallback; }
}

export function setSetting(key, value, userId = null) {
  if (value === null || value === undefined) { db.prepare('DELETE FROM app_settings WHERE key = ?').run(key); return; }
  db.prepare(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?,?,?,datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(key, JSON.stringify(value), userId);
}

export const TRASH_DAYS = 30;

/** Executa fn dentro de uma transação. */
export function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// Perfil "Acesso total" (role = 'content'): o CHECK antigo da tabela users não aceita esse valor.
// SQLite não altera CHECK: recria a tabela com todas as colunas atuais (procedimento oficial com foreign_keys OFF).
{
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()?.sql || '';
  if (!sql.includes("'content'")) {
    const OLD = /CHECK\s*\(\s*role\s+IN\s*\(([^)]*)\)\s*\)/i;
    if (!OLD.test(sql)) throw new Error('Formato inesperado da tabela users.');
    const newSql = sql.replace(OLD, "CHECK (role IN ('admin','member','viewer','content'))")
      .replace(/^CREATE TABLE\s+"?users"?/i, 'CREATE TABLE users_new');
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => `"${c.name}"`).join(', ');
    const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'users' AND sql IS NOT NULL").all().map((r) => r.sql);
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(newSql);
      db.exec(`INSERT INTO users_new (${cols}) SELECT ${cols} FROM users`);
      db.exec('DROP TABLE users');
      db.exec('ALTER TABLE users_new RENAME TO users');
      for (const ix of indexes) db.exec(ix);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

// Senha fraca descoberta no login: a pessoa precisa criar uma senha forte antes de usar o sistema.
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'must_change_password')) {
  db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
}

// Regra de senha forte (uma única vez): desconecta todo mundo, para cada pessoa entrar de novo e ter a senha
// conferida no login. Quem tiver senha fraca cai na tela de criar uma senha forte; quem já tem senha boa só entra.
if (!getSetting('strong_password_relogin')) {
  tx(() => {
    const n = db.prepare('DELETE FROM sessions').run().changes;
    setSetting('strong_password_relogin', true);
    if (n) console.log(`Senha forte: ${n} sessão(ões) encerrada(s) para conferir as senhas no próximo login.`);
  });
}

// Sessões: o banco guarda só o hash do token (quem pegar um backup não consegue usar as sessões).
// Converte uma única vez as sessões antigas, que estavam guardadas como texto.
if (!getSetting('sessions_hashed')) {
  tx(() => {
    for (const { token } of db.prepare('SELECT token FROM sessions').all()) {
      db.prepare('UPDATE sessions SET token = ? WHERE token = ?').run(createHash('sha256').update(token).digest('hex'), token);
    }
    setSetting('sessions_hashed', true);
  });
}

export function logActivity({ boardId = null, cardId = null, userId, action, detail = '' }) {
  db.prepare('INSERT INTO activity (board_id, card_id, user_id, action, detail) VALUES (?,?,?,?,?)')
    .run(boardId, cardId, userId, action, detail);
}
