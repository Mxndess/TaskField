// Servidor MCP (Model Context Protocol) via HTTP "streamable", sem estado, respostas JSON.
// Endpoint: POST /api/mcp  com  Authorization: Bearer ep_...
// As ferramentas chamam a própria API REST internamente (mesmas validações, permissões e histórico).
import { Readable } from 'node:stream';
import { db } from './db.js';
import { HttpError, readJson, sendJson } from './http.js';
import { accessError } from './auth.js';
import { publish } from './live.js';
import { scheduleTools } from './mcp-schedule.js';

const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'taskfield', title: 'TaskField', version: '0.7.0' };
const PRIORITIES = ['nenhuma', 'baixa', 'media', 'alta', 'urgente'];
const STATUS = ['dev', 'testing', 'stable', 'deprecated'];

class ToolError extends Error {}
const toolFail = (msg) => { throw new ToolError(msg); };

// ---------- Chamada interna à API REST ----------
function makeInvoker(router) {
  return async function invoke(user, method, path, body) {
    const [pathname, qs = ''] = path.split('?');
    const m = router.match(method, pathname);
    if (!m) throw new ToolError(`Rota interna não encontrada: ${method} ${pathname}`);
    const denied = accessError(user, method, pathname);
    if (denied) throw new ToolError(denied);
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.headers = { 'content-type': 'application/json' };
    req.socket = { remoteAddress: 'mcp' };
    const res = { headersSent: false, writeHead() { throw new ToolError('Rota não suportada pela integração.'); } };
    try {
      const result = await m.handler({ req, res, params: m.params, query: new URLSearchParams(qs), user });
      if (method !== 'GET') publish(pathname, user, null); // alterações feitas pela IA também aparecem na hora
      return result;
    } catch (e) {
      if (e instanceof HttpError) throw new ToolError(e.message);
      throw e;
    }
  };
}

// ---------- Resolução de nomes ----------
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

function findOne(list, value, label, keys) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number' || /^\d+$/.test(String(value))) {
    const hit = list.find((x) => x.id === Number(value));
    if (hit) return hit;
  }
  const v = norm(value);
  const exact = list.filter((x) => keys.some((k) => norm(x[k]) === v));
  if (exact.length === 1) return exact[0];
  const partial = list.filter((x) => keys.some((k) => norm(x[k]).includes(v)));
  if (partial.length === 1) return partial[0];
  const opts = list.map((x) => x[keys[0]]).join(', ');
  toolFail(partial.length > 1 ? `"${value}" é ambíguo para ${label}. Opções: ${partial.map((x) => x[keys[0]]).join(', ')}` : `${label} "${value}" não encontrado. Opções: ${opts || 'nenhuma'}`);
}

const users = () => db.prepare('SELECT id, name, email FROM users WHERE active = 1').all();
const resolveUser = (v, me) => (norm(v) === 'me' || norm(v) === 'eu' ? me.id : findOne(users(), v, 'Usuário', ['name', 'email']).id);
const resolveBoard = (v) => findOne(db.prepare('SELECT id, name FROM boards WHERE archived = 0 AND deleted_at IS NULL').all(), v, 'Quadro', ['name']);
const resolveColumn = (boardId, v) => findOne(db.prepare('SELECT id, name FROM columns WHERE board_id = ? ORDER BY position').all(boardId), v, 'Coluna', ['name']);
const resolveLabel = (boardId, v) => findOne(db.prepare('SELECT id, name FROM labels WHERE board_id = ?').all(boardId), v, 'Etiqueta', ['name']);
const resolveModel = (v) => findOne(db.prepare('SELECT id, name FROM equipment_models WHERE deleted_at IS NULL').all(), v, 'Modelo', ['name']);
function resolveVersion(model, v) {
  const m = resolveModel(model);
  const versions = db.prepare('SELECT id, version FROM firmware_versions WHERE model_id = ? AND deleted_at IS NULL').all(m.id);
  const want = norm(v).replace(/^v/, '');
  const hit = versions.find((x) => norm(x.version).replace(/^v/, '') === want);
  if (!hit) toolFail(`Versão "${v}" não encontrada para ${m.name}. Versões: ${versions.map((x) => x.version).join(', ') || 'nenhuma'}`);
  return { model: m, version: hit };
}
function priorityValue(p) {
  if (p === undefined) return undefined;
  if (typeof p === 'number') return p;
  const i = PRIORITIES.indexOf(norm(p));
  if (i < 0) toolFail(`Prioridade inválida. Use: ${PRIORITIES.join(', ')}`);
  return i;
}

// ---------- Formatação compacta para a IA ----------
const userName = (id) => db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || `#${id}`;
function taskSummary(detail) {
  const c = detail.card;
  const board = db.prepare('SELECT name FROM boards WHERE id = ?').get(c.board_id)?.name;
  const column = db.prepare('SELECT name FROM columns WHERE id = ?').get(c.column_id)?.name;
  const labels = c.labels.map((id) => db.prepare('SELECT name FROM labels WHERE id = ?').get(id)?.name).filter(Boolean);
  return {
    id: c.id, title: c.title, board, column,
    status: c.completed_at ? 'concluída' : (c.due_date && c.due_date < new Date().toLocaleDateString('sv-SE') ? 'atrasada' : 'aberta'),
    priority: PRIORITIES[c.priority], start_date: c.start_date, due_date: c.due_date,
    assignees: c.assignees.map(userName), labels,
    description: c.description || undefined,
    firmware: detail.firmware?.map((f) => `${f.model_name} ${f.version}`),
    checklist: detail.checklist?.map((i) => ({ id: i.id, text: i.text, done: !!i.done })),
    comments: detail.comments?.slice(-10).map((m) => ({ by: m.user_name, at: m.created_at, text: m.body })),
    attachments: detail.attachments?.map((a) => a.filename),
    url_path: `#/board/${c.board_id}/card/${c.id}`,
  };
}

// ---------- Ferramentas ----------
const S = (props, required = []) => ({ type: 'object', properties: props, required, additionalProperties: false });
const str = (description) => ({ type: 'string', description });
const strOrNum = (description) => ({ type: ['string', 'number'], description });
const date = (description) => ({ type: 'string', description: `${description} (AAAA-MM-DD)`, pattern: '^\\d{4}-\\d{2}-\\d{2}$' });

function buildTools(invoke) {
  const T = [];
  const tool = (name, description, inputSchema, run, readOnly = false) =>
    T.push({ name, description, inputSchema, run, annotations: { readOnlyHint: readOnly } });

  tool('list_boards', 'Lista os quadros ativos com contagem de tarefas, concluídas e atrasadas.', S({}), async (_, u) =>
    (await invoke(u, 'GET', '/api/boards')).boards.map((b) => ({ id: b.id, name: b.name, description: b.description || undefined, tasks: b.cards_total, done: b.cards_done, late: b.cards_late })), true);

  tool('get_board', 'Mostra um quadro: colunas (em ordem), etiquetas e tarefas resumidas por coluna.',
    S({ board: strOrNum('Nome ou id do quadro') }, ['board']), async (a, u) => {
      const d = await invoke(u, 'GET', `/api/boards/${resolveBoard(a.board).id}`);
      const lab = new Map(d.labels.map((l) => [l.id, l.name]));
      return {
        board: d.board.name,
        labels: d.labels.map((l) => l.name),
        columns: d.columns.map((col) => ({
          column: col.name,
          tasks: d.cards.filter((c) => c.column_id === col.id).map((c) => ({
            id: c.id, title: c.title, done: !!c.completed_at, priority: PRIORITIES[c.priority], due_date: c.due_date,
            assignees: c.assignees.map(userName), labels: c.labels.map((id) => lab.get(id)),
            firmware: c.firmware.length ? c.firmware.map((f) => `${f.model_name} ${f.version}`) : undefined,
          })),
        })),
      };
    }, true);

  tool('search_tasks', 'Busca tarefas em todos os quadros por texto, quadro, responsável, status, etiqueta ou modelo de firmware.',
    S({
      query: str('Texto no título (opcional)'),
      board: strOrNum('Nome ou id do quadro (opcional)'),
      assignee: str('Nome, e-mail ou "me" (opcional)'),
      status: { type: 'string', enum: ['open', 'late', 'done', 'all'], description: 'Padrão: open' },
      label: str('Nome da etiqueta (opcional)'),
      firmware_model: str('Modelo de equipamento vinculado (opcional)'),
      limit: { type: 'number', description: 'Máximo de resultados (padrão 50)' },
    }), async (a, u) => {
      const where = ['b.archived = 0', 'b.deleted_at IS NULL', 'c.deleted_at IS NULL'];
      const args = [];
      if (a.query) { where.push('c.title LIKE ?'); args.push(`%${a.query}%`); }
      if (a.board) { where.push('c.board_id = ?'); args.push(resolveBoard(a.board).id); }
      if (a.assignee) { where.push('EXISTS (SELECT 1 FROM card_assignees x WHERE x.card_id = c.id AND x.user_id = ?)'); args.push(resolveUser(a.assignee, u)); }
      const st = a.status || 'open';
      const t = new Date().toLocaleDateString('sv-SE');
      if (st === 'open') where.push('c.completed_at IS NULL');
      if (st === 'done') where.push('c.completed_at IS NOT NULL');
      if (st === 'late') { where.push('c.completed_at IS NULL AND c.due_date < ?'); args.push(t); }
      if (a.label) { where.push('EXISTS (SELECT 1 FROM card_labels cl JOIN labels l ON l.id = cl.label_id WHERE cl.card_id = c.id AND l.name LIKE ?)'); args.push(a.label); }
      if (a.firmware_model) {
        where.push('EXISTS (SELECT 1 FROM card_firmware cf JOIN firmware_versions v ON v.id = cf.version_id WHERE cf.card_id = c.id AND v.model_id = ? AND v.deleted_at IS NULL)');
        args.push(resolveModel(a.firmware_model).id);
      }
      const rows = db.prepare(`SELECT c.id, c.title, c.due_date, c.priority, c.completed_at, b.name AS board, col.name AS column_name
        FROM cards c JOIN boards b ON b.id = c.board_id JOIN columns col ON col.id = c.column_id
        WHERE ${where.join(' AND ')} ORDER BY c.completed_at IS NOT NULL, c.due_date IS NULL, c.due_date LIMIT ?`).all(...args, Math.min(200, a.limit || 50));
      return rows.map((r) => ({
        id: r.id, title: r.title, board: r.board, column: r.column_name, due_date: r.due_date, priority: PRIORITIES[r.priority],
        done: !!r.completed_at,
        assignees: db.prepare('SELECT user_id FROM card_assignees WHERE card_id = ?').all(r.id).map((x) => userName(x.user_id)),
      }));
    }, true);

  tool('get_task', 'Detalhes completos de uma tarefa: descrição, checklist, comentários, anexos, firmware.',
    S({ task_id: { type: 'number' } }, ['task_id']), async (a, u) => taskSummary(await invoke(u, 'GET', `/api/cards/${a.task_id}`)), true);

  tool('my_tasks', 'Tarefas em aberto atribuídas ao usuário do token, ordenadas por prazo.', S({}), async (_, u) =>
    (await invoke(u, 'GET', '/api/my-tasks')).cards.map((c) => ({ id: c.id, title: c.title, board: c.board_name, column: c.column_name, due_date: c.due_date, priority: PRIORITIES[c.priority] })), true);

  tool('list_users', 'Lista as pessoas ativas (para atribuir tarefas).', S({}), async () => users(), true);

  tool('create_task', 'Cria uma tarefa num quadro. Coluna padrão: a primeira.',
    S({
      board: strOrNum('Nome ou id do quadro'), title: str('Título'),
      column: strOrNum('Nome ou id da coluna (opcional)'), description: str('Descrição (opcional)'),
      due_date: date('Prazo'), start_date: date('Início'),
      priority: { type: 'string', enum: PRIORITIES },
      assignees: { type: 'array', items: { type: 'string' }, description: 'Nomes, e-mails ou "me"' },
      labels: { type: 'array', items: { type: 'string' }, description: 'Nomes das etiquetas do quadro' },
    }, ['board', 'title']), async (a, u) => {
      const board = resolveBoard(a.board);
      const col = a.column !== undefined ? resolveColumn(board.id, a.column)
        : db.prepare('SELECT id FROM columns WHERE board_id = ? ORDER BY position LIMIT 1').get(board.id) || toolFail('Quadro sem colunas.');
      const created = await invoke(u, 'POST', '/api/cards', { column_id: col.id, title: a.title });
      const patch = {};
      if (a.description) patch.description = a.description;
      if (a.due_date) patch.due_date = a.due_date;
      if (a.start_date) patch.start_date = a.start_date;
      if (a.priority) patch.priority = priorityValue(a.priority);
      if (a.assignees) patch.assignees = a.assignees.map((x) => resolveUser(x, u));
      if (a.labels) patch.labels = a.labels.map((x) => resolveLabel(board.id, x).id);
      const d = Object.keys(patch).length ? await invoke(u, 'PATCH', `/api/cards/${created.card.id}`, patch) : created;
      return taskSummary(d);
    });

  tool('update_task', 'Altera uma tarefa: título, descrição, coluna (move), prazo, prioridade, responsáveis, etiquetas ou conclusão. Envie só o que muda.',
    S({
      task_id: { type: 'number' }, title: str('Novo título'), description: str('Nova descrição'),
      column: strOrNum('Mover para esta coluna (nome ou id)'),
      due_date: { type: ['string', 'null'], description: 'Prazo AAAA-MM-DD, ou null para remover' },
      start_date: { type: ['string', 'null'], description: 'Início AAAA-MM-DD, ou null' },
      priority: { type: 'string', enum: PRIORITIES },
      completed: { type: 'boolean', description: 'true conclui, false reabre' },
      assignees: { type: 'array', items: { type: 'string' }, description: 'Substitui a lista de responsáveis' },
      labels: { type: 'array', items: { type: 'string' }, description: 'Substitui a lista de etiquetas' },
    }, ['task_id']), async (a, u) => {
      const card = (await invoke(u, 'GET', `/api/cards/${a.task_id}`)).card;
      const patch = {};
      for (const k of ['title', 'description', 'due_date', 'start_date', 'completed']) if (a[k] !== undefined) patch[k] = a[k];
      if (a.priority !== undefined) patch.priority = priorityValue(a.priority);
      if (a.column !== undefined) {
        const col = resolveColumn(card.board_id, a.column);
        patch.column_id = col.id;
        patch.position = (db.prepare('SELECT COALESCE(MAX(position), 0) AS m FROM cards WHERE column_id = ?').get(col.id).m) + 1;
      }
      if (a.assignees) patch.assignees = a.assignees.map((x) => resolveUser(x, u));
      if (a.labels) patch.labels = a.labels.map((x) => resolveLabel(card.board_id, x).id);
      return taskSummary(await invoke(u, 'PATCH', `/api/cards/${a.task_id}`, patch));
    });

  tool('add_comment', 'Adiciona um comentário a uma tarefa (assinado pelo usuário do token).',
    S({ task_id: { type: 'number' }, text: str('Comentário') }, ['task_id', 'text']), async (a, u) => {
      await invoke(u, 'POST', `/api/cards/${a.task_id}/comments`, { body: a.text });
      return { ok: true };
    });

  tool('add_checklist_item', 'Adiciona um item ao checklist de uma tarefa.',
    S({ task_id: { type: 'number' }, text: str('Texto do item') }, ['task_id', 'text']), async (a, u) =>
      taskSummary(await invoke(u, 'POST', `/api/cards/${a.task_id}/checklist`, { text: a.text })).checklist);

  tool('set_checklist_item', 'Marca ou desmarca um item do checklist (id vem de get_task).',
    S({ item_id: { type: 'number' }, done: { type: 'boolean' } }, ['item_id', 'done']), async (a, u) =>
      taskSummary(await invoke(u, 'PATCH', `/api/checklist/${a.item_id}`, { done: a.done })).checklist);

  // ----- Firmware -----
  tool('list_firmware_models', 'Lista os modelos de equipamento com a versão atual e a quantidade de versões.', S({}), async (_, u) =>
    (await invoke(u, 'GET', '/api/models')).models.map((m) => ({ id: m.id, name: m.name, manufacturer: m.manufacturer || undefined, category: m.category || undefined, current_version: m.current_version, versions: m.versions_count, last_field_update: m.last_update })), true);

  tool('get_firmware_model', 'Versões de um modelo (status, atual, notas, arquivos, tarefas vinculadas) e últimas atualizações em campo.',
    S({ model: strOrNum('Nome ou id do modelo') }, ['model']), async (a, u) => {
      const d = await invoke(u, 'GET', `/api/models/${resolveModel(a.model).id}`);
      return {
        model: d.model.name, manufacturer: d.model.manufacturer || undefined, category: d.model.category || undefined, description: d.model.description || undefined,
        versions: d.versions.sort((x, y) => (y.release_date || '').localeCompare(x.release_date || '')).map((v) => ({
          version: v.version, status: v.status, current: !!v.is_current, release_date: v.release_date, changelog: v.changelog || undefined,
          source_zip: v.has_source ? { name: v.source_name, sha256: v.source_sha256 } : undefined,
          binary: v.has_binary ? { name: v.binary_name, sha256: v.binary_sha256 } : undefined,
          tasks: v.tasks.map((t) => ({ id: t.card_id, title: t.title, done: !!t.completed_at })),
        })),
        field_updates: d.updates.slice(0, 20).map((x) => ({ date: x.update_date, from: x.from_version || undefined, to: x.version_text, target: x.target, quantity: x.quantity, by: x.user_name, notes: x.notes || undefined })),
      };
    }, true);

  tool('create_firmware_model', 'Cadastra um novo modelo de equipamento.',
    S({ name: str('Nome do modelo'), manufacturer: str('Fabricante'), category: str('Categoria'), description: str('Descrição') }, ['name']),
    async (a, u) => (await invoke(u, 'POST', '/api/models', a)).model);

  tool('create_firmware_version', 'Cadastra uma versão de firmware para um modelo. Arquivos (.zip/binário) devem ser enviados pela interface web.',
    S({
      model: strOrNum('Nome ou id do modelo'), version: str('Ex.: 2.3.1'), release_date: date('Data de lançamento'),
      status: { type: 'string', enum: STATUS, description: 'dev, testing (padrão), stable, deprecated' },
      changelog: str('Notas da versão'), is_current: { type: 'boolean', description: 'Marcar como versão atual' },
    }, ['model', 'version']), async (a, u) => {
      const m = resolveModel(a.model);
      const { version } = await invoke(u, 'POST', `/api/models/${m.id}/versions`, {
        version: a.version, release_date: a.release_date || null, status: a.status || 'testing', changelog: a.changelog || '', is_current: !!a.is_current,
      });
      return { model: m.name, version: version.version, status: version.status, current: !!version.is_current };
    });

  tool('update_firmware_version', 'Altera status, notas, data ou marca/desmarca como versão atual.',
    S({
      model: strOrNum('Modelo'), version: str('Versão'), status: { type: 'string', enum: STATUS },
      changelog: str('Novas notas'), release_date: date('Data'), is_current: { type: 'boolean' },
    }, ['model', 'version']), async (a, u) => {
      const { model, version } = resolveVersion(a.model, a.version);
      const patch = {};
      for (const k of ['status', 'changelog', 'release_date', 'is_current']) if (a[k] !== undefined) patch[k] = a[k];
      const { version: v } = await invoke(u, 'PATCH', `/api/versions/${version.id}`, patch);
      return { model: model.name, version: v.version, status: v.status, current: !!v.is_current };
    });

  tool('register_firmware_update', 'Registra uma atualização feita em campo (versão instalada em cliente/equipamentos).',
    S({
      model: strOrNum('Modelo'), version: str('Versão instalada'), target: str('Cliente / equipamentos / nº de série'),
      quantity: { type: 'number' }, update_date: date('Data (padrão: hoje)'), from_version: str('Versão anterior'), notes: str('Observações'),
    }, ['model', 'version', 'target']), async (a, u) => {
      const { model, version } = resolveVersion(a.model, a.version);
      const { update } = await invoke(u, 'POST', `/api/models/${model.id}/updates`, {
        version_id: version.id, target: a.target, quantity: a.quantity ?? null,
        update_date: a.update_date || new Date().toLocaleDateString('sv-SE'), from_version: a.from_version || '', notes: a.notes || '',
      });
      return { ok: true, model: model.name, version: update.version_text, target: update.target, date: update.update_date };
    });

  tool('link_firmware_to_task', 'Vincula uma versão de firmware a uma tarefa.',
    S({ task_id: { type: 'number' }, model: strOrNum('Modelo'), version: str('Versão') }, ['task_id', 'model', 'version']), async (a, u) => {
      const { version } = resolveVersion(a.model, a.version);
      return taskSummary(await invoke(u, 'POST', `/api/cards/${a.task_id}/firmware`, { version_id: version.id })).firmware;
    });

  tool('unlink_firmware_from_task', 'Remove o vínculo de uma versão de firmware com uma tarefa.',
    S({ task_id: { type: 'number' }, model: strOrNum('Modelo'), version: str('Versão') }, ['task_id', 'model', 'version']), async (a, u) => {
      const { version } = resolveVersion(a.model, a.version);
      return taskSummary(await invoke(u, 'DELETE', `/api/cards/${a.task_id}/firmware/${version.id}`)).firmware;
    });

  tool('report_summary', 'Resumo do período: indicadores, por pessoa, por quadro e firmware. Padrão: últimos 30 dias.',
    S({ from: date('Início'), to: date('Fim'), board: strOrNum('Quadro (opcional)') }), async (a, u) => {
      const p = new URLSearchParams();
      if (a.from) p.set('from', a.from);
      if (a.to) p.set('to', a.to);
      if (a.board) p.set('board', resolveBoard(a.board).id);
      const r = await invoke(u, 'GET', `/api/reports?${p}`);
      return { period: { from: r.from, to: r.to }, kpis: r.kpis, by_user: r.by_user, by_board: r.by_board, firmware: r.firmware, weekly: r.weekly };
    }, true);

  scheduleTools(tool, { invoke, S, str, strOrNum, date, toolFail, findOne, norm, resolveModel, resolveVersion });
  return T;
}

// ---------- Protocolo JSON-RPC ----------
export function registerMcp(router) {
  const invoke = makeInvoker(router);
  const tools = buildTools(invoke);
  const byName = new Map(tools.map((t) => [t.name, t]));

  async function handle(msg, user) {
    const { id, method, params = {} } = msg || {};
    const isNotification = id === undefined || id === null;
    const ok = (result) => ({ jsonrpc: '2.0', id, result });
    const err = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof method !== 'string') return err(-32600, 'Requisição JSON-RPC inválida');
    if (isNotification) return null; // notifications/initialized etc.

    switch (method) {
      case 'initialize': {
        const v = SUPPORTED_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED_VERSIONS[0];
        return ok({
          protocolVersion: v,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: `Planner interno da TaskField. Você está agindo como ${user.name}. Use list_boards/get_board para descobrir nomes de quadros e colunas antes de criar ou mover tarefas. Para a agenda de técnicos: list_appointments, suggest_technicians (técnico mais perto e mais barato) e create_appointment/update_appointment; clientes, técnicos e serviços podem ser informados pelo nome. Logos, cores e materiais de marketing: list_brand_assets. Cada pessoa só altera o que é do setor dela (Suporte: equipamentos, firmwares e scripts; Agendamento: técnicos, clientes e agenda; Marketing: marca e materiais; quadros: todos). Valores em dinheiro só aparecem para Agendamento e administradores; para os outros vêm vazios (null): diga que são restritos, nunca invente valores. Confirme com a pessoa antes de criar, remarcar, cancelar ou marcar visitas como pagas. Datas no formato AAAA-MM-DD. Hoje é ${new Date().toLocaleDateString('sv-SE')}.`,
        });
      }
      case 'ping': return ok({});
      case 'tools/list':
        // Todas as ferramentas aparecem; cada chamada interna confere o setor (e os valores em dinheiro).
        return ok({ tools: tools
          .map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) });
      case 'tools/call': {
        const t = byName.get(params.name);
        if (!t) return err(-32602, `Ferramenta desconhecida: ${params.name}`);
        try {
          const result = await t.run(params.arguments || {}, user);
          return ok({ content: [{ type: 'text', text: JSON.stringify(result ?? { ok: true }, null, 2) }], isError: false });
        } catch (e) {
          if (e instanceof ToolError) return ok({ content: [{ type: 'text', text: e.message }], isError: true });
          console.error('[mcp]', e);
          return ok({ content: [{ type: 'text', text: 'Erro interno ao executar a ferramenta.' }], isError: true });
        }
      }
      default:
        return err(-32601, `Método não suportado: ${method}`);
    }
  }

  router.post('/api/mcp', async ({ req, res, user }) => {
    if (!user || user.via !== 'token') {
      sendJson(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Token ausente ou inválido. Envie Authorization: Bearer ep_...' } },
        { 'WWW-Authenticate': 'Bearer realm="taskfield"' });
      return;
    }
    const body = await readJson(req);
    const batch = Array.isArray(body);
    const replies = (await Promise.all((batch ? body : [body]).map((m) => handle(m, user)))).filter(Boolean);
    if (!replies.length) { res.writeHead(202).end(); return; }
    sendJson(res, 200, batch ? replies : replies[0]);
  }, { public: true });

  const notAllowed = ({ res }) => { res.writeHead(405, { Allow: 'POST' }).end(); };
  router.get('/api/mcp', notAllowed, { public: true });
  router.delete('/api/mcp', notAllowed, { public: true });
}
