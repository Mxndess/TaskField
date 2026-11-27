// Calendário e relatórios. Os cálculos são feitos em JS (volume pequeno), com datas no fuso local do servidor.
import { db } from '../db.js';
import { fail } from '../http.js';
import { buildXlsx, XLSX_MIME } from '../xlsx.js';

const PRIORITY_NAMES = ['Nenhuma', 'Baixa', 'Média', 'Alta', 'Urgente'];
const DAY = 864e5;

/** Data local AAAA-MM-DD a partir de um timestamp do SQLite (UTC) ou ISO. */
export function localDate(ts) {
  if (!ts) return null;
  const d = new Date(ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z');
  return d.toLocaleDateString('sv-SE');
}
const today = () => new Date().toLocaleDateString('sv-SE');

function range(query, defaultDays = 30) {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  let to = query.get('to');
  let from = query.get('from');
  if (to && !iso.test(to)) fail(400, 'Data final inválida.');
  if (from && !iso.test(from)) fail(400, 'Data inicial inválida.');
  to = to || today();
  from = from || new Date(new Date(to + 'T12:00:00').getTime() - (defaultDays - 1) * DAY).toLocaleDateString('sv-SE');
  if (from > to) fail(400, 'A data inicial deve ser anterior à final.');
  if ((new Date(to) - new Date(from)) / DAY > 731) fail(400, 'Período máximo de 2 anos.');
  return { from, to };
}

function boardFilter(query) {
  const b = query.get('board');
  if (!b) return null;
  const n = Number(b);
  if (!Number.isInteger(n) || n <= 0) fail(400, 'Quadro inválido.');
  return n;
}

/** Todos os cartões (de quadros não arquivados, ou do quadro escolhido) com dados de apoio. */
function loadCards(boardId) {
  const cards = db.prepare(`
    SELECT c.id, c.title, c.board_id, c.column_id, c.priority, c.start_date, c.due_date, c.created_at, c.completed_at,
           b.name AS board_name, b.color AS board_color, col.name AS column_name
    FROM cards c JOIN boards b ON b.id = c.board_id JOIN columns col ON col.id = c.column_id
    WHERE c.deleted_at IS NULL AND b.deleted_at IS NULL AND ${boardId ? 'c.board_id = ?' : 'b.archived = 0'}`).all(...(boardId ? [boardId] : []));
  const assign = db.prepare('SELECT card_id, user_id FROM card_assignees').all();
  const byId = new Map(cards.map((c) => [c.id, { ...c, assignees: [], created_day: localDate(c.created_at), completed_day: localDate(c.completed_at) }]));
  for (const a of assign) byId.get(a.card_id)?.assignees.push(a.user_id);
  return [...byId.values()];
}

const onTime = (c) => c.completed_day && c.due_date && c.completed_day <= c.due_date;

export default function register(r) {
  // ---------- Calendário ----------
  r.get('/api/calendar', ({ query, user }) => {
    const { from, to } = range(query);
    const boardId = boardFilter(query);
    const who = query.get('assignee');
    let cards = loadCards(boardId).filter((c) => c.due_date && c.due_date >= from && c.due_date <= to);
    if (who === 'me') cards = cards.filter((c) => c.assignees.includes(user.id));
    else if (who && /^\d+$/.test(who)) cards = cards.filter((c) => c.assignees.includes(Number(who)));

    const releases = db.prepare(`SELECT v.id, v.version, v.status, v.release_date, m.id AS model_id, m.name AS model_name
      FROM firmware_versions v JOIN equipment_models m ON m.id = v.model_id
      WHERE v.deleted_at IS NULL AND m.deleted_at IS NULL AND v.release_date BETWEEN ? AND ? ORDER BY v.release_date`).all(from, to);
    const updates = db.prepare(`SELECT f.id, f.version_text, f.from_version, f.target, f.quantity, f.update_date, m.id AS model_id, m.name AS model_name
      FROM firmware_updates f JOIN equipment_models m ON m.id = f.model_id
      WHERE m.deleted_at IS NULL AND f.update_date BETWEEN ? AND ? ORDER BY f.update_date`).all(from, to);

    return {
      from, to,
      cards: cards.map(({ created_at, created_day, completed_day, ...c }) => c),
      releases, updates,
    };
  });

  // ---------- Relatórios ----------
  r.get('/api/reports', ({ query }) => reportData(query));

  /** Indicadores e agrupamentos do relatório (usado pela tela e pelo Excel). */
  function reportData(query) {
    const { from, to } = range(query);
    const boardId = boardFilter(query);
    const t = today();
    const all = loadCards(boardId);
    const inRange = (d) => d && d >= from && d <= to;

    const created = all.filter((c) => inRange(c.created_day));
    const completed = all.filter((c) => inRange(c.completed_day));
    const open = all.filter((c) => !c.completed_at);
    const late = open.filter((c) => c.due_date && c.due_date < t);
    const completedWithDue = completed.filter((c) => c.due_date);

    // Série semanal (semanas começando na segunda-feira)
    const weeks = [];
    const start = new Date(from + 'T12:00:00');
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    for (let d = start; d.toLocaleDateString('sv-SE') <= to; d = new Date(d.getTime() + 7 * DAY)) {
      const ws = d.toLocaleDateString('sv-SE');
      const we = new Date(d.getTime() + 6 * DAY).toLocaleDateString('sv-SE');
      const inW = (x) => x && x >= ws && x <= we && x >= from && x <= to;
      weeks.push({ week_start: ws, week_end: we, created: all.filter((c) => inW(c.created_day)).length, completed: all.filter((c) => inW(c.completed_day)).length });
    }

    const users = db.prepare('SELECT id, name, active FROM users ORDER BY name').all();
    const byUser = users.map((u) => {
      const mine = all.filter((c) => c.assignees.includes(u.id));
      const done = mine.filter((c) => inRange(c.completed_day));
      const doneDue = done.filter((c) => c.due_date);
      return {
        user_id: u.id, name: u.name, active: !!u.active,
        open: mine.filter((c) => !c.completed_at).length,
        late: mine.filter((c) => !c.completed_at && c.due_date && c.due_date < t).length,
        completed: done.length,
        on_time_rate: doneDue.length ? doneDue.filter(onTime).length / doneDue.length : null,
      };
    }).filter((u) => u.active || u.open || u.completed);

    const unassignedOpen = open.filter((c) => !c.assignees.length).length;

    const boardsMeta = boardId
      ? db.prepare('SELECT id, name, color FROM boards WHERE id = ? AND deleted_at IS NULL').all(boardId)
      : db.prepare('SELECT id, name, color FROM boards WHERE archived = 0 AND deleted_at IS NULL ORDER BY name').all();
    const byBoard = boardsMeta.map((b) => {
      const cs = all.filter((c) => c.board_id === b.id);
      return {
        board_id: b.id, name: b.name, color: b.color, total: cs.length,
        open: cs.filter((c) => !c.completed_at).length,
        late: cs.filter((c) => !c.completed_at && c.due_date && c.due_date < t).length,
        completed: cs.filter((c) => inRange(c.completed_day)).length,
        done_total: cs.filter((c) => c.completed_at).length,
      };
    });

    const fwUpdates = db.prepare(`SELECT f.*, m.name AS model_name FROM firmware_updates f JOIN equipment_models m ON m.id = f.model_id
      WHERE m.deleted_at IS NULL AND f.update_date BETWEEN ? AND ?`).all(from, to);
    const fwByModel = new Map();
    for (const u of fwUpdates) {
      const e = fwByModel.get(u.model_id) || { model_id: u.model_id, model_name: u.model_name, updates: 0, equipment: 0 };
      e.updates++;
      e.equipment += u.quantity || 0;
      fwByModel.set(u.model_id, e);
    }
    const releases = db.prepare(`SELECT v.id, v.version, v.status, v.release_date, m.id AS model_id, m.name AS model_name
      FROM firmware_versions v JOIN equipment_models m ON m.id = v.model_id
      WHERE v.deleted_at IS NULL AND m.deleted_at IS NULL AND v.release_date BETWEEN ? AND ? ORDER BY v.release_date DESC`).all(from, to);

    return {
      from, to, board_id: boardId, today: t,
      kpis: {
        created: created.length,
        completed: completed.length,
        open: open.length,
        late: late.length,
        unassigned_open: unassignedOpen,
        on_time_rate: completedWithDue.length ? completedWithDue.filter(onTime).length / completedWithDue.length : null,
        on_time_base: completedWithDue.length,
      },
      weekly: weeks,
      by_user: byUser,
      by_board: byBoard,
      firmware: {
        updates: fwUpdates.length,
        equipment: fwUpdates.reduce((s, u) => s + (u.quantity || 0), 0),
        by_model: [...fwByModel.values()].sort((a, b) => b.equipment - a.equipment || b.updates - a.updates),
        releases,
      },
    };
  }

  // Relatório em Excel (.xlsx): as mesmas informações da tela, uma aba para cada parte, mais a lista de tarefas.
  r.get('/api/reports/report.xlsx', ({ query, res }) => {
    const data = reportData(query);
    const { from, to } = data;
    const boardId = data.board_id;
    const t = data.today;
    const br = (d) => d.split('-').reverse().join('/');
    const boardName = boardId ? db.prepare('SELECT name FROM boards WHERE id = ?').get(boardId)?.name : null;
    const scope = `${br(from)} a ${br(to)}${boardName ? ` · quadro ${boardName}` : ' · todos os quadros ativos'}`;

    const users = new Map(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
    const labels = db.prepare('SELECT cl.card_id, l.name FROM card_labels cl JOIN labels l ON l.id = cl.label_id').all();
    const inRange = (d) => d && d >= from && d <= to;
    const tasks = loadCards(boardId).filter((c) => inRange(c.created_day) || inRange(c.completed_day) || !c.completed_at);
    const situation = (c) => (c.completed_at ? (c.due_date ? (onTime(c) ? 'Concluída no prazo' : 'Concluída com atraso') : 'Concluída')
      : (c.due_date && c.due_date < t ? 'Atrasada' : 'Em aberto'));
    const k = data.kpis;
    const pct = (v) => (v == null ? '—' : { v, t: 'percent' });

    const sheets = [
      {
        name: 'Resumo', title: `Relatório de tarefas — ${scope}`,
        columns: [{ header: 'Indicador', width: 42 }, { header: 'Valor', type: 'int', width: 14 }],
        rows: [
          ['Tarefas criadas no período', k.created],
          ['Tarefas concluídas no período', k.completed],
          ['Em aberto (hoje)', k.open],
          ['Atrasadas (hoje)', k.late],
          ['Em aberto sem responsável', k.unassigned_open],
          [`% concluídas no prazo (base: ${k.on_time_base} com prazo)`, pct(k.on_time_rate)],
          ['Atualizações de firmware em campo', data.firmware.updates],
          ['Equipamentos atualizados', data.firmware.equipment],
        ],
      },
      {
        name: 'Tarefas', title: `Tarefas — criadas ou concluídas no período, mais as em aberto (${scope})`,
        columns: [
          { header: 'Quadro', width: 18 }, { header: 'Coluna', width: 16 }, { header: 'Tarefa', width: 40 }, { header: 'Responsáveis', width: 24 },
          { header: 'Prioridade', width: 11 }, { header: 'Etiquetas', width: 18 }, { header: 'Início', type: 'date', width: 11 },
          { header: 'Prazo', type: 'date', width: 11 }, { header: 'Criada em', type: 'date', width: 11 }, { header: 'Concluída em', type: 'date', width: 12 },
          { header: 'Situação', width: 20 },
        ],
        rows: tasks.map((c) => [
          c.board_name, c.column_name, c.title, c.assignees.map((id) => users.get(id)).join(', '), PRIORITY_NAMES[c.priority],
          labels.filter((l) => l.card_id === c.id).map((l) => l.name).join(', '),
          c.start_date, c.due_date, c.created_day, c.completed_day, situation(c),
        ]),
      },
      {
        name: 'Por semana', title: `Criadas x concluídas por semana — ${scope}`, totals: true,
        columns: [{ header: 'Semana (início)', type: 'date', width: 15 }, { header: 'Semana (fim)', type: 'date', width: 14 },
          { header: 'Criadas', type: 'int', width: 10 }, { header: 'Concluídas', type: 'int', width: 11 }],
        rows: data.weekly.map((w) => [w.week_start, w.week_end, w.created, w.completed]),
      },
      {
        name: 'Por pessoa', title: `Desempenho por pessoa — ${scope} (uma tarefa com 2 responsáveis conta para os dois)`,
        columns: [{ header: 'Pessoa', width: 26 }, { header: 'Em aberto', type: 'int', width: 11 }, { header: 'Atrasadas', type: 'int', width: 11 },
          { header: 'Concluídas no período', type: 'int', width: 20 }, { header: '% no prazo', type: 'percent', width: 12 }],
        rows: [...data.by_user.map((u) => [u.name, u.open, u.late, u.completed, u.on_time_rate ?? '—']),
          ...(k.unassigned_open ? [['(sem responsável)', k.unassigned_open, null, null, '—']] : [])],
      },
      {
        name: 'Por quadro', title: `Por quadro — ${scope}`, totals: true,
        columns: [{ header: 'Quadro', width: 26 }, { header: 'Total de tarefas', type: 'int', width: 15 }, { header: 'Em aberto', type: 'int', width: 11 },
          { header: 'Atrasadas', type: 'int', width: 11 }, { header: 'Concluídas no período', type: 'int', width: 20 }, { header: 'Concluídas (total)', type: 'int', width: 17 }],
        rows: data.by_board.map((x) => [x.name, x.total, x.open, x.late, x.completed, x.done_total]),
      },
      {
        name: 'Firmware', title: `Atualizações de firmware em campo por modelo — ${br(from)} a ${br(to)}`, totals: true,
        columns: [{ header: 'Modelo', width: 26 }, { header: 'Atualizações', type: 'int', width: 13 }, { header: 'Equipamentos', type: 'int', width: 14 }],
        rows: data.firmware.by_model.map((m) => [m.model_name, m.updates, m.equipment]),
      },
      {
        name: 'Lançamentos', title: `Versões de firmware lançadas — ${br(from)} a ${br(to)}`,
        columns: [{ header: 'Data', type: 'date', width: 11 }, { header: 'Modelo', width: 24 }, { header: 'Versão', width: 14 }, { header: 'Status', width: 16 }],
        rows: data.firmware.releases.map((v) => [v.release_date, v.model_name, v.version,
          ({ dev: 'Desenvolvimento', testing: 'Em teste', stable: 'Estável', deprecated: 'Obsoleta' })[v.status] || v.status]),
      },
    ];
    const buf = buildXlsx(sheets);
    res.writeHead(200, {
      'Content-Type': XLSX_MIME,
      'Content-Length': buf.length,
      'Content-Disposition': `attachment; filename="relatorio_${from}_a_${to}.xlsx"`,
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  });
}

