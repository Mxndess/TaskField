// Calendário mensal: tarefas pelo prazo (arraste para mudar a data), lançamentos de firmware e atualizações em campo.
import { api } from '../api.js';
import { h, fill, icon, todayISO, openModal, toast, toastError, PRIORITIES } from '../dom.js';
import { state, navigate, refreshBoards, canEdit } from '../app.js';
import { openCardModal } from './card.js';

const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MAX_PER_DAY = 4;

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

// Preferências da visão (por navegador)
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem('ep.calendar') || '{}'); } catch { return {}; }
}
function savePrefs(p) {
  try { localStorage.setItem('ep.calendar', JSON.stringify(p)); } catch {}
}

export async function renderCalendar() {
  const prefs = { board: '', assignee: '', showDone: true, showFirmware: true, ...loadPrefs() };
  if (String(prefs.assignee) === String(state.user.id)) prefs.assignee = 'me'; // o próprio nome não aparece mais na lista
  const now = new Date();
  let cursor = new Date(now.getFullYear(), now.getMonth(), 1);
  let data = { cards: [], releases: [], updates: [] };
  let dragId = null;
  const boardCache = new Map();

  const titleEl = h('h1', { class: 'cal-title' });
  const gridEl = h('div', { class: 'cal-grid', role: 'grid' });
  const agendaEl = h('div', { class: 'cal-agenda' });

  const select = (key, options) => h('select', { class: 'input', onchange: (e) => { prefs[key] = e.target.value; savePrefs(prefs); load(); } },
    options.map(([v, l]) => h('option', { value: v, selected: String(prefs[key]) === String(v) }, l)));
  const toggle = (key, label) => h('label', { class: 'check small' },
    h('input', { type: 'checkbox', checked: prefs[key], onchange: (e) => { prefs[key] = e.target.checked; savePrefs(prefs); render(); } }), label);

  const el = h('div', { class: 'page cal-page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'row grow', style: { gap: '12px', flexWrap: 'wrap' } },
        titleEl,
        h('div', { class: 'row' },
          h('button', { class: 'icon-btn', 'aria-label': 'Mês anterior', onclick: () => move(-1) }, icon('left')),
          h('button', { class: 'btn ghost sm', onclick: () => { cursor = new Date(now.getFullYear(), now.getMonth(), 1); load(); } }, 'Hoje'),
          h('button', { class: 'icon-btn', 'aria-label': 'Próximo mês', onclick: () => move(1) }, icon('right'))))),
    h('div', { class: 'filters cal-filters' },
      select('board', [['', 'Todos os quadros'], ...state.boards.map((b) => [b.id, b.name])]),
      select('assignee', [['', 'Todas as pessoas'], ['me', 'Atribuídas a mim'], ...state.users.filter((u) => u.active && u.id !== state.user.id).map((u) => [u.id, u.name])]),
      toggle('showDone', 'Mostrar concluídas'),
      toggle('showFirmware', 'Mostrar firmware'),
      h('span', { class: 'faint small cal-hint' }, 'Dica: arraste uma tarefa para outro dia para mudar o prazo.')),
    h('div', { class: 'cal-wrap panel' },
      h('div', { class: 'cal-weekdays' }, WEEKDAYS.map((d) => h('div', null, d))),
      gridEl),
    agendaEl);

  function move(n) { cursor = new Date(cursor.getFullYear(), cursor.getMonth() + n, 1); load(); }

  function gridRange() {
    const start = addDays(cursor, -cursor.getDay());
    const last = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
    const end = addDays(last, 6 - last.getDay());
    return { start, end };
  }

  async function load() {
    titleEl.textContent = `${MONTHS[cursor.getMonth()]} ${cursor.getFullYear()}`;
    const { start, end } = gridRange();
    const params = new URLSearchParams({ from: iso(start), to: iso(end) });
    if (prefs.board) params.set('board', prefs.board);
    if (prefs.assignee) params.set('assignee', prefs.assignee);
    try {
      data = await api.get(`/api/calendar?${params}`);
      render();
    } catch (e) { toastError(e); }
  }

  function eventsOn(day) {
    const cards = data.cards.filter((c) => c.due_date === day && (prefs.showDone || !c.completed_at))
      .sort((a, b) => !!a.completed_at - !!b.completed_at || b.priority - a.priority);
    const fw = prefs.showFirmware ? [
      ...data.releases.filter((r) => r.release_date === day).map((r) => ({ kind: 'release', ...r })),
      ...data.updates.filter((u) => u.update_date === day).map((u) => ({ kind: 'update', ...u })),
    ] : [];
    return { cards, fw };
  }

  function cardChip(c) {
    const t = todayISO();
    const late = !c.completed_at && c.due_date < t;
    const names = c.assignees.map((id) => state.usersById.get(id)?.name).filter(Boolean).join(', ');
    return h('button', {
      class: `cal-event${c.completed_at ? ' done' : ''}${late ? ' late' : ''}`, draggable: canEdit() ? 'true' : 'false', '--bc': c.board_color,
      title: `${c.title}\n${c.board_name} · ${c.column_name}${names ? `\nResponsáveis: ${names}` : ''}${c.priority ? `\nPrioridade: ${PRIORITIES[c.priority].label}` : ''}`,
      onclick: () => openCard(c),
      ondragstart: (e) => { dragId = c.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', `card:${c.id}`); },
      ondragend: () => { dragId = null; gridEl.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop')); },
    },
    c.completed_at && icon('check'),
    late && h('span', { class: 'sr-only' }, 'Atrasada: '),
    h('span', { class: 'txt' }, c.title));
  }

  function fwChip(f) {
    const text = f.kind === 'release'
      ? `${f.model_name} ${f.version} lançada`
      : `${f.model_name} → ${f.version_text} · ${f.target}${f.quantity ? ` (${f.quantity})` : ''}`;
    return h('button', { class: `cal-event fw ${f.kind}`, title: text, onclick: () => navigate(`#/firmware/${f.model_id}`) },
      icon(f.kind === 'release' ? 'chip' : 'activity'), h('span', { class: 'txt' }, text));
  }

  function showDay(day) {
    const { cards, fw } = eventsOn(day);
    const [y, m, d] = day.split('-').map(Number);
    const mdl = openModal({
      title: `${d} de ${MONTHS[m - 1].toLowerCase()} de ${y}`,
      body: h('div', { class: 'stack', style: { gap: '6px' } }, cards.map((c) => {
        const b = cardChip(c);
        b.addEventListener('click', () => mdl.close(), { capture: true });
        return b;
      }), fw.map(fwChip)),
    });
  }

  function render() {
    const { start, end } = gridRange();
    const t = todayISO();
    const month = cursor.getMonth();
    const days = [];
    for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);

    fill(gridEl, days.map((d) => {
      const day = iso(d);
      const { cards, fw } = eventsOn(day);
      const all = [...cards.map(cardChip), ...fw.map(fwChip)];
      const extra = all.length - MAX_PER_DAY;
      const cell = h('div', {
        class: `cal-cell${d.getMonth() !== month ? ' other' : ''}${day === t ? ' today' : ''}${d.getDay() === 0 || d.getDay() === 6 ? ' weekend' : ''}`,
        role: 'gridcell', dataset: { day },
        ondragover: (e) => { if (dragId != null) { e.preventDefault(); cell.classList.add('drop'); } },
        ondragleave: (e) => { if (!cell.contains(e.relatedTarget)) cell.classList.remove('drop'); },
        ondrop: (e) => { e.preventDefault(); cell.classList.remove('drop'); if (dragId != null) moveCard(dragId, day); },
      },
      h('div', { class: 'cal-day' }, h('span', null, d.getDate()), cards.length > 0 && h('span', { class: 'cal-count' }, cards.length)),
      h('div', { class: 'cal-events' },
        extra > 0 ? all.slice(0, MAX_PER_DAY - 1) : all,
        extra > 0 && h('button', { class: 'cal-more', onclick: () => showDay(day) }, `+${extra + 1} mais`)));
      return cell;
    }));

    // Agenda (lista) — usada em telas pequenas
    const monthDays = days.filter((d) => d.getMonth() === month).map(iso);
    const withEvents = monthDays.map((day) => ({ day, ...eventsOn(day) })).filter((x) => x.cards.length || x.fw.length);
    fill(agendaEl, withEvents.length ? withEvents.map(({ day, cards, fw }) => {
      const [, m, d] = day.split('-').map(Number);
      const wd = WEEKDAYS[new Date(day + 'T12:00:00').getDay()];
      return h('section', { class: `agenda-day${day === t ? ' today' : ''}` },
        h('div', { class: 'agenda-date' }, h('b', null, d), h('small', null, `${wd} · ${MONTHS[m - 1].slice(0, 3).toLowerCase()}`)),
        h('div', { class: 'stack', style: { gap: '6px', flex: 1, minWidth: 0 } }, cards.map(cardChip), fw.map(fwChip)));
    }) : h('div', { class: 'panel empty' }, 'Nada com prazo neste mês.'));
  }

  async function moveCard(id, day) {
    const card = data.cards.find((c) => c.id === id);
    if (!card || card.due_date === day) return;
    const old = card.due_date;
    card.due_date = day;
    render();
    try {
      await api.patch(`/api/cards/${id}`, { due_date: day });
      toast(`Prazo alterado para ${day.split('-').reverse().join('/')}.`);
      refreshBoards();
    } catch (e) {
      card.due_date = old;
      render();
      toastError(e);
    }
  }

  async function openCard(c) {
    try {
      let board = boardCache.get(c.board_id);
      if (!board) {
        board = await api.get(`/api/boards/${c.board_id}`);
        boardCache.set(c.board_id, board);
      }
      openCardModal({
        cardId: c.id,
        board,
        onChange: () => {},
        onDelete: () => {},
        onClose: () => { load(); refreshBoards(); },
      });
    } catch (e) { toastError(e); }
  }

  await load();
  return { el };
}
