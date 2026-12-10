import { api } from '../api.js';
import { h, icon, fill, fmtDate, dueStatus, todayISO, formModal, BOARD_COLORS, PRIORITIES, toast } from '../dom.js';
import { STATUS, fmtMoney, openAppointment } from './schedule.js';
import { state, refreshBoards, navigate, canSeeMoney, canEdit } from '../app.js';

export function colorPicker(initial) {
  let value = initial || BOARD_COLORS[0];
  const wrap = h('div', { class: 'swatches' });
  const render = () => wrap.replaceChildren(...BOARD_COLORS.map((c) =>
    h('button', { type: 'button', class: `swatch${c === value ? ' on' : ''}`, style: { background: c }, 'aria-label': c,
      onclick: () => { value = c; render(); } })));
  render();
  return { el: wrap, get value() { return value; } };
}

export function newBoardModal() {
  const picker = colorPicker();
  formModal({
    title: 'Novo quadro',
    submitText: 'Criar quadro',
    fields: [
      { name: 'name', label: 'Nome', required: true, placeholder: 'Ex.: Engenharia de Firmware' },
      { name: 'description', label: 'Descrição', type: 'textarea', placeholder: 'Opcional' },
    ],
    extra: () => h('div', { class: 'field' }, h('span', null, 'Cor'), picker.el),
    onSubmit: async (v) => {
      const { board } = await api.post('/api/boards', { ...v, color: picker.value });
      await refreshBoards();
      toast('Quadro criado.');
      navigate(`#/board/${board.id}`);
    },
  });
}

export function taskRow(c) {
  const st = dueStatus(c.due_date, false);
  return h('a', { class: 'task-row', href: `#/board/${c.board_id}/card/${c.id}` },
    h('div', { class: 't' },
      h('b', null, c.title),
      h('small', null, h('i', { style: { background: c.board_color } }), `${c.board_name} · ${c.column_name}`)),
    c.priority >= 3 && h('span', { class: `prio prio-${c.priority}`, title: `Prioridade ${PRIORITIES[c.priority].label}` }, icon('flag')),
    c.due_date && h('span', { class: `due ${st} small` }, fmtDate(c.due_date)));
}

// ---------- Painel do dia ----------
const WEEKDAYS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const MONTH_NAMES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const plusDays = (iso, n) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };
const longDate = (iso) => { const d = new Date(`${iso}T12:00:00`); return `${WEEKDAYS[d.getDay()]}, ${d.getDate()} de ${MONTH_NAMES[d.getMonth()]}`; };
const timeRange = (a) => (a.start_time ? `${a.start_time}${a.end_time ? `–${a.end_time}` : ''}` : 'sem horário');
const safe = (p) => p.catch(() => null); // uma parte que falhar não derruba a tela inicial

function kpi({ label, value, hint, tone = '', href, onclick }) {
  const body = [h('small', null, label), h('b', null, value), hint && h('span', { class: 'faint small' }, hint)];
  return href
    ? h('a', { class: `stat day-kpi ${tone}`, href }, body)
    : h('button', { class: `stat day-kpi ${tone}`, onclick }, body);
}

function visitRow(a, reload) {
  return h('button', { class: `day-visit${a.overdue ? ' overdue' : ''}${a.status === 'canceled' ? ' canceled' : ''}`, onclick: () => openAppointment({ id: a.id }, reload) },
    h('span', { class: 'when mono' }, timeRange(a)),
    h('span', { class: 't' },
      h('b', null, a.client_name || 'Sem cliente'),
      h('small', null, [a.services_label, a.technician_name || 'sem técnico'].filter(Boolean).join(' · '))),
    a.overdue ? h('span', { class: 'badge red', title: 'O horário já passou: marque Concluído ou Cancelado' }, 'Sem baixa')
      : h('span', { class: `badge ${STATUS[a.status]?.cls || ''}` }, STATUS[a.status]?.label || a.status));
}

export async function renderHome() {
  const today = todayISO();
  const tomorrow = plusDays(today, 1);
  const el = h('div', { class: 'page' });

  async function load() {
    const [{ cards }, , appts, pending, closing, blockAlerts] = await Promise.all([
      api.get('/api/my-tasks'), refreshBoards(),
      safe(api.get(`/api/appointments?from=${today}&to=${tomorrow}`)),
      safe(api.get('/api/appointments?pending=1')),
      canSeeMoney() && safe(api.get(`/api/schedule/closing?month=${today.slice(0, 7)}`)),
      canEdit('agendamento') && safe(api.get('/api/schedule/block-alerts')),
    ]);
    draw(cards, appts?.appointments || null, pending?.appointments || null, closing, blockAlerts?.alerts || []);
  }

  function draw(cards, appts, pending, closing, blockAlerts = []) {
    const late = cards.filter((c) => dueStatus(c.due_date) === 'late').length;
    const dueToday = cards.filter((c) => dueStatus(c.due_date) === 'today').length;
    const teamLate = state.boards.reduce((n, b) => n + (b.cards_late || 0), 0);
    const hour = new Date().getHours();
    const greet = hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';

    const todayVisits = (appts || []).filter((a) => a.date === today);
    const active = todayVisits.filter((a) => a.status !== 'canceled');
    const doneToday = active.filter((a) => a.status === 'done').length;
    const tomorrowVisits = (appts || []).filter((a) => a.date === tomorrow && a.status !== 'canceled');
    const noTech = tomorrowVisits.filter((a) => !a.technician_id);
    const notConfirmed = tomorrowVisits.filter((a) => a.technician_id && a.status === 'scheduled');
    const unpaid = closing ? closing.groups.reduce((s, g) => s + (g.unpaid || 0), 0) : null;
    const unpaidTechs = closing ? closing.groups.filter((g) => g.unpaid > 0).length : 0;

    const kpis = h('div', { class: 'day-kpis' },
      appts && kpi({ label: 'Visitas hoje', value: active.length, hint: active.length ? `${doneToday} concluída(s)` : 'nenhuma agendada', href: '#/schedule' }),
      pending && kpi({ label: 'Visitas sem baixa', value: pending.length, tone: pending.length ? 'bad' : 'good',
        hint: pending.length ? 'horário passou, falta concluir' : 'tudo em dia', href: '#/schedule' }),
      kpi({ label: 'Minhas tarefas', value: cards.length, tone: late ? 'bad' : dueToday ? 'warn' : '',
        hint: late || dueToday ? [late && `${late} atrasada(s)`, dueToday && `${dueToday} vence(m) hoje`].filter(Boolean).join(' · ') : 'nenhuma atrasada', href: '#/tasks' }),
      kpi({ label: 'Atrasadas na equipe', value: teamLate, tone: teamLate ? 'warn' : 'good', hint: 'em todos os quadros', href: '#/reports' }),
      closing && kpi({ label: 'A pagar a técnicos', value: fmtMoney(unpaid), tone: unpaid > 0 ? 'warn' : '',
        hint: unpaid > 0 ? `${unpaidTechs} técnico(s) · ${MONTH_NAMES[Number(today.slice(5, 7)) - 1]}` : `nada pendente em ${MONTH_NAMES[Number(today.slice(5, 7)) - 1]}`, href: '#/schedule' }));

    const agenda = appts && h('section', { class: 'panel day-agenda' },
      h('div', { class: 'panel-head' }, icon('truck'), h('h3', { class: 'grow' }, 'Agenda de hoje'),
        h('a', { href: '#/schedule', class: 'small' }, 'Abrir agenda')),
      h('div', { class: 'day-list' },
        todayVisits.length ? todayVisits.map((a) => visitRow(a, load)) : h('div', { class: 'empty' }, 'Nenhuma visita hoje.')),
      pending && pending.filter((a) => a.date < today).length > 0 && h('div', { class: 'day-foot' },
        icon('alert'), `${pending.filter((a) => a.date < today).length} visita(s) de dias anteriores ainda sem baixa.`,
        h('a', { href: '#/schedule', class: 'small' }, 'Ver')));

    const tomorrowPanel = appts && h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, icon('calendar'), h('h3', { class: 'grow' }, 'Amanhã'),
        h('span', { class: 'badge' }, `${tomorrowVisits.length} visita(s)`)),
      h('div', { class: 'day-list' },
        !tomorrowVisits.length && h('div', { class: 'empty' }, 'Nenhuma visita amanhã.'),
        noTech.length > 0 && h('div', { class: 'day-alert bad' }, icon('alert'), `${noTech.length} sem técnico definido`),
        notConfirmed.length > 0 && h('div', { class: 'day-alert warn' }, icon('clock'), `${notConfirmed.length} ainda não confirmada(s) com o técnico`),
        tomorrowVisits.length > 0 && !noTech.length && !notConfirmed.length && h('div', { class: 'day-alert good' }, icon('check'), 'Todas com técnico e confirmadas'),
        tomorrowVisits.map((a) => visitRow(a, load))));

    const boards = h('div', { class: 'boards-grid' },
      state.boards.map((b) => {
        const pct = b.cards_total ? Math.round((b.cards_done / b.cards_total) * 100) : 0;
        return h('a', { class: 'board-tile', href: `#/board/${b.id}`, '--c': b.color },
          h('h3', null, b.name),
          b.description && h('p', { class: 'desc' }, b.description),
          h('div', { class: 'progress', title: `${pct}% concluído` }, h('i', { style: { width: `${pct}%` } })),
          h('div', { class: 'meta' },
            h('span', null, `${b.cards_done}/${b.cards_total} concluídas`),
            b.cards_late > 0 && h('span', { class: 'badge red' }, `${b.cards_late} atrasada${b.cards_late > 1 ? 's' : ''}`)));
      }),
      h('button', { class: 'board-tile new', 'data-write': true, onclick: newBoardModal }, icon('plus'), 'Novo quadro'));

    fill(el,
      h('div', { class: 'page-head' },
        h('div', { class: 'grow' },
          h('h1', null, `${greet}, ${state.user.name.split(' ')[0]}`),
          h('p', { class: 'sub' }, `Hoje é ${longDate(today)}.`)),
        h('button', { class: 'btn orange', 'data-write': true, onclick: newBoardModal }, icon('plus'), 'Novo quadro')),
      kpis,
      // Folga marcada (pelo técnico ou pelo escritório) num dia que já tinha visita: precisa remarcar.
      blockAlerts.length > 0 && h('section', { class: 'panel', style: { marginBottom: '24px', borderColor: 'rgba(255, 107, 107, .45)' } },
        h('div', { class: 'panel-head' }, icon('lock'), h('h3', { class: 'grow' }, 'Remarcar: técnico indisponível'),
          h('span', { class: 'badge red' }, `${blockAlerts.length} visita(s)`)),
        h('div', { class: 'day-list' }, blockAlerts.map((x) => h('button', { class: 'day-visit', onclick: () => openAppointment({ id: x.id }, load) },
          h('span', { class: 'when mono' }, `${fmtDate(x.date)} ${x.start_time || ''}`),
          h('span', { class: 't' }, h('b', null, `${x.technician_name} · ${x.client_name || 'sem cliente'}`),
            h('small', null, `${x.block}${x.by_technician ? ` (marcado pelo técnico${x.created_by_name ? `: ${x.created_by_name}` : ''})` : ''}`)),
          h('span', { class: 'badge red' }, 'Remarcar'))))),
      h('div', { class: 'home-grid' },
        h('div', { class: 'stack', style: { gap: '24px', minWidth: 0 } },
          agenda,
          h('section', null, h('h2', { style: { marginBottom: '14px' } }, 'Quadros'), boards,
            state.archivedCount > 0 && h('a', { href: '#/archived', class: 'small archived-link' }, icon('archive'),
              `Ver ${state.archivedCount} quadro${state.archivedCount > 1 ? 's' : ''} arquivado${state.archivedCount > 1 ? 's' : ''}`))),
        h('div', { class: 'stack', style: { gap: '24px', minWidth: 0 } },
          h('section', { class: 'panel' },
            h('div', { class: 'panel-head' }, icon('tasks'), h('h3', { class: 'grow' }, 'Minhas tarefas'), h('a', { href: '#/tasks', class: 'small' }, 'Ver todas')),
            h('div', { style: { padding: '6px 8px 10px' } },
              cards.length ? cards.slice(0, 8).map(taskRow) : h('div', { class: 'empty' }, 'Tudo em dia ✓'))),
          tomorrowPanel)));
  }

  await load();
  return { el, refresh: load }; // refresh: tempo real recarrega os dados sem perder filtros
}
