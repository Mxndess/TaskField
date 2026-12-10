// Perfil Técnico: só a própria agenda (visitas e folgas), sem valores. Confirma e dá baixa nas visitas dele.
import { api } from '../api.js';
import { h, icon, fill, fmtDate, todayISO, openModal, confirmDialog, toast, toastError } from '../dom.js';
import { state } from '../app.js';

const WEEKDAYS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const WEEK_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const STATUS = { scheduled: ['Agendado', ''], confirmed: ['Confirmado', 'cyan'], done: ['Concluído', 'green'] };

const plusDays = (iso, n) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };
const longDate = (iso) => { const d = new Date(`${iso}T12:00:00`); return `${WEEKDAYS[d.getDay()]}, ${d.getDate()} de ${MONTHS[d.getMonth()]}`; };
const timeRange = (a) => (a.start_time ? `${a.start_time}${a.end_time ? `–${a.end_time}` : ''}` : 'dia todo');
const weekday = (iso) => new Date(`${iso}T12:00:00`).getDay();
/** A folga vale nesse dia? (período e, se recorrente, o dia da semana) */
const blockOn = (b, iso) => iso >= b.start_date && (!b.end_date || iso <= b.end_date) && (!b.weekdays || b.weekdays.split(',').map(Number).includes(weekday(iso)));
const mapsUrl = (a) => (a.lat != null ? `https://www.google.com/maps/search/?api=1&query=${a.lat},${a.lng}`
  : a.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a.address)}` : null);

const loadMine = (from, to) => api.get(`/api/my-schedule${from ? `?from=${from}&to=${to}` : ''}`);

function statusBadge(a) {
  if (a.overdue) return h('span', { class: 'badge red', title: 'O horário já passou: dê baixa quando terminar' }, 'Sem baixa');
  const [label, cls] = STATUS[a.status] || [a.status, ''];
  return h('span', { class: `badge ${cls}` }, label);
}

function visitRow(a, reload) {
  return h('button', { class: `day-visit${a.overdue ? ' overdue' : ''}`, onclick: () => openMyVisit(a.id, reload) },
    h('span', { class: 'when mono' }, timeRange(a)),
    h('span', { class: 't' },
      h('b', null, a.client_name || 'Sem cliente'),
      h('small', null, [a.services_label, a.address].filter(Boolean).join(' · '))),
    statusBadge(a));
}

/** Detalhes da visita, com confirmar / concluir (e uma observação opcional). */
export async function openMyVisit(id, reload) {
  let a;
  try { ({ appointment: a } = await api.get(`/api/my-schedule/appointments/${id}`)); } catch (e) { toastError(e); return; }
  const today = todayISO();
  const note = h('textarea', { class: 'input', rows: 3, placeholder: 'Observação para o escritório (opcional): o que foi feito, pendências, problemas…' });
  const err = h('div', { class: 'form-error' });
  const row = (label, value) => value && h('div', { class: 'tech-row' }, h('small', null, label), h('div', null, value));
  const url = mapsUrl(a);
  const send = async (status) => {
    err.textContent = '';
    try {
      await api.post(`/api/my-schedule/appointments/${a.id}/status`, { status, note: note.value });
      toast(status === 'done' ? 'Visita concluída. Obrigado!' : 'Visita confirmada.');
      m.close();
      reload?.();
    } catch (e) { err.textContent = e.message; }
  };
  const open = a.status === 'scheduled' || a.status === 'confirmed';
  const canFinish = open && a.date <= today;
  const body = h('div', { class: 'stack' },
    a.overdue && h('div', { class: 'alert-box' }, icon('clock'), 'O horário desta visita já passou. Se você já terminou, marque como concluída.'),
    h('div', { class: 'tech-grid' },
      row('Quando', `${longDate(a.date)} · ${timeRange(a)}`),
      row('Status', statusBadge(a)),
      row('Cliente', a.client_name || 'Sem cliente'),
      row('Contato', [a.client_contact, a.client_phone].filter(Boolean).join(' · ')),
      row('Endereço', a.address && [a.address, url && h('div', null, h('a', { href: url, target: '_blank', rel: 'noopener' }, icon('right'), 'Abrir no Google Maps'))]),
      row('Serviços', a.services_label),
      row('Placas', a.vehicles ? `${a.vehicles} (${a.vehicles_count} veículo(s))` : a.vehicles_count ? `${a.vehicles_count} veículo(s)` : null),
      row('Equipamento', a.model_name && `${a.model_name}${a.version_text ? ` · firmware ${a.version_text}` : ''}`)),
    a.notes && h('div', { class: 'tech-notes' }, h('small', { class: 'faint' }, 'Observações'), h('p', null, a.notes)),
    open && h('label', { class: 'field' }, h('span', null, 'Observação'), note),
    open && !canFinish && h('p', { class: 'faint small' }, 'Você poderá marcar como concluída no dia da visita.'),
    err);
  const m = openModal({
    title: `${a.services_label || 'Visita'} · ${a.client_name || 'sem cliente'}`,
    body,
    footer: [
      h('button', { class: 'btn ghost', type: 'button', onclick: () => m.close() }, 'Fechar'),
      a.status === 'scheduled' && h('button', { class: 'btn', type: 'button', onclick: () => send('confirmed') }, icon('check'), 'Confirmar presença'),
      canFinish && h('button', { class: 'btn orange', type: 'button', onclick: () => send('done') }, icon('check'), 'Concluir visita'),
    ],
  });
}

/** Marcar folga / dia sem trabalhar. Vale na hora e bloqueia a agenda do Agendamento nesse período. */
export function blockForm(reasons, preset = {}, reload) {
  const today = todayISO();
  const inp = (attrs) => h('input', { class: 'input', ...attrs });
  const start = inp({ type: 'date', min: today, value: preset.date || today, required: true });
  const end = inp({ type: 'date', min: today, value: preset.date || today });
  const allDay = h('input', { type: 'checkbox', checked: true, onchange: () => { times.style.display = allDay.checked ? 'none' : ''; } });
  const t1 = inp({ type: 'time', value: '08:00' });
  const t2 = inp({ type: 'time', value: '12:00' });
  const times = h('div', { class: 'grid-2', style: { display: 'none' } }, h('label', { class: 'field' }, h('span', null, 'Das'), t1), h('label', { class: 'field' }, h('span', null, 'Até'), t2));
  const reason = h('select', { class: 'input' }, Object.entries(reasons || {}).map(([k, v]) => h('option', { value: k, selected: k === 'day_off' }, v)));
  const notes = inp({ type: 'text', maxlength: 500, placeholder: 'Opcional' });
  const err = h('div', { class: 'form-error' });
  start.addEventListener('change', () => { if (!end.value || end.value < start.value) end.value = start.value; end.min = start.value; });
  const save = async () => {
    err.textContent = '';
    try {
      const r = await api.post('/api/my-schedule/blocks', {
        start_date: start.value, end_date: end.value || start.value, reason: reason.value, notes: notes.value,
        start_time: allDay.checked ? null : t1.value, end_time: allDay.checked ? null : t2.value,
      });
      m.close();
      if (r.conflicts?.length) toast(`Folga marcada. Você tinha ${r.conflicts.length} visita(s) nesse período: o Agendamento foi avisado para remarcar.`);
      else toast('Folga marcada. O Agendamento não vai marcar visitas para você nesse período.');
      reload?.();
    } catch (e) { err.textContent = e.message; }
  };
  const m = openModal({
    title: 'Marcar dia sem trabalhar',
    body: h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); save(); } },
      h('div', { class: 'grid-2' }, h('label', { class: 'field' }, h('span', null, 'De'), start), h('label', { class: 'field' }, h('span', null, 'Até'), end)),
      h('label', { class: 'check' }, allDay, 'O dia inteiro'),
      times,
      h('div', { class: 'grid-2' }, h('label', { class: 'field' }, h('span', null, 'Motivo'), reason), h('label', { class: 'field' }, h('span', null, 'Observação'), notes)),
      h('p', { class: 'faint small' }, 'Vale na hora: nesse período o Agendamento não consegue marcar visitas para você. Se já houver visita marcada, o escritório é avisado para remarcar.'),
      err),
    footer: [
      h('button', { class: 'btn ghost', type: 'button', onclick: () => m.close() }, 'Cancelar'),
      h('button', { class: 'btn orange', type: 'button', onclick: save }, icon('lock'), 'Marcar'),
    ],
  });
}

async function removeBlock(b, reload) {
  if (!(await confirmDialog(`Apagar a folga "${b.label}"? O dia volta a ficar livre para agendamentos.`, { okText: 'Apagar' }))) return;
  try { await api.del(`/api/my-schedule/blocks/${b.id}`); toast('Folga apagada.'); reload(); } catch (e) { toastError(e); }
}

function blocksPanel(data, reload) {
  const today = todayISO();
  const upcoming = data.blocks.filter((b) => !b.end_date || b.end_date >= today);
  return h('section', { class: 'panel' },
    h('div', { class: 'panel-head' }, icon('lock'), h('h3', { class: 'grow' }, 'Minhas folgas'),
      h('button', { class: 'btn sm', onclick: () => blockForm(data.reasons, {}, reload) }, icon('plus'), 'Marcar folga')),
    h('div', { class: 'day-list' },
      !upcoming.length && h('div', { class: 'empty' }, 'Nenhuma folga marcada.'),
      upcoming.map((b) => h('div', { class: 'tech-block' },
        h('span', { class: 'when mono' }, b.end_date && b.end_date !== b.start_date ? `${fmtDate(b.start_date)} a ${fmtDate(b.end_date)}` : fmtDate(b.start_date)),
        h('span', { class: 't' }, h('b', null, b.label), h('small', { class: 'faint' }, b.mine ? 'marcada por você' : `marcada por ${b.created_by_name || 'o escritório'}`)),
        b.mine && h('button', { class: 'icon-btn', title: 'Apagar', 'aria-label': `Apagar folga ${b.label}`, onclick: () => removeBlock(b, reload) }, icon('trash'))))));
}

// ---------- Início do técnico ----------
export async function renderTechHome() {
  const el = h('div', { class: 'page' });
  async function load() {
    const today = todayISO();
    const tomorrow = plusDays(today, 1);
    let data;
    try { data = await loadMine(); } catch (e) { fill(el, h('p', { class: 'form-error' }, e.message)); return; }
    const on = (d) => data.appointments.filter((a) => a.date === d);
    const todayList = on(today);
    const tomorrowList = on(tomorrow);
    const week = data.appointments.filter((a) => a.date > today && a.date <= plusDays(today, 7));
    const pending = data.appointments.filter((a) => a.overdue);
    const offToday = data.blocks.find((b) => blockOn(b, today) && !b.start_time);
    const hour = new Date().getHours();
    const kpi = (label, value, hint, tone = '') => h('div', { class: `stat day-kpi ${tone}`, style: { cursor: 'default' } }, h('small', null, label), h('b', null, value), h('span', { class: 'faint small' }, hint));
    fill(el,
      h('div', { class: 'page-head' }, h('div', { class: 'grow' },
        h('h1', null, `${hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite'}, ${state.user.name.split(' ')[0]}`),
        h('p', { class: 'sub' }, `Hoje é ${longDate(today)}.`)),
        h('button', { class: 'btn orange', onclick: () => blockForm(data.reasons, {}, load) }, icon('lock'), 'Marcar folga')),
      h('div', { class: 'day-kpis' },
        kpi('Visitas hoje', todayList.length, offToday ? 'você marcou folga hoje' : todayList.length ? `${todayList.filter((a) => a.status === 'done').length} concluída(s)` : 'nenhuma'),
        kpi('Amanhã', tomorrowList.length, tomorrowList.length ? `primeira às ${tomorrowList[0].start_time || 'dia todo'}` : 'nenhuma'),
        kpi('Próximos 7 dias', week.length, 'depois de hoje'),
        kpi('Sem baixa', pending.length, pending.length ? 'horário passou: conclua' : 'tudo em dia', pending.length ? 'bad' : 'good')),
      h('div', { class: 'tech-cols' },
        h('div', { class: 'stack' },
          h('section', { class: 'panel' },
            h('div', { class: 'panel-head' }, icon('truck'), h('h3', { class: 'grow' }, 'Minha agenda de hoje'), h('a', { href: '#/my-schedule', class: 'small' }, 'Ver calendário')),
            h('div', { class: 'day-list' }, todayList.length ? todayList.map((a) => visitRow(a, load)) : h('div', { class: 'empty' }, 'Nenhuma visita hoje.'))),
          tomorrowList.length > 0 && h('section', { class: 'panel' },
            h('div', { class: 'panel-head' }, icon('calendar'), h('h3', { class: 'grow' }, 'Amanhã'), h('span', { class: 'badge' }, `${tomorrowList.length} visita(s)`)),
            h('div', { class: 'day-list' }, tomorrowList.map((a) => visitRow(a, load)))),
          pending.filter((a) => a.date < today).length > 0 && h('section', { class: 'panel' },
            h('div', { class: 'panel-head' }, icon('alert'), h('h3', { class: 'grow' }, 'Dias anteriores sem baixa')),
            h('div', { class: 'day-list' }, pending.filter((a) => a.date < today).map((a) => visitRow(a, load))))),
        blocksPanel(data, load)));
  }
  await load();
  return { el, refresh: load }; // refresh: tempo real recarrega os dados sem perder filtros
}

// ---------- Minha agenda (calendário do mês) ----------
export async function renderMySchedule() {
  const el = h('div', { class: 'page cal-page' });
  let month = todayISO().slice(0, 7);
  async function load() {
    const [y, m] = month.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const gridStart = new Date(y, m - 1, 1 - first.getDay());
    const days = Array.from({ length: 42 }, (_, i) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i).toLocaleDateString('sv-SE'));
    let data;
    try { data = await loadMine(days[0], days[41]); } catch (e) { fill(el, h('p', { class: 'form-error' }, e.message)); return; }
    const today = todayISO();
    const shift = (n) => { const d = new Date(y, m - 1 + n, 1); month = d.toLocaleDateString('sv-SE').slice(0, 7); load(); };
    fill(el,
      h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', null, 'Minha agenda'), h('p', { class: 'sub' }, `Suas visitas e folgas. Clique numa visita para ver os detalhes, ou num dia livre para marcar folga.`)),
        h('button', { class: 'btn orange', onclick: () => blockForm(data.reasons, {}, load) }, icon('lock'), 'Marcar folga')),
      h('div', { class: 'row', style: { gap: '8px', marginBottom: '12px' } },
        h('button', { class: 'icon-btn', 'aria-label': 'Mês anterior', onclick: () => shift(-1) }, icon('left')),
        h('button', { class: 'btn ghost sm', onclick: () => { month = today.slice(0, 7); load(); } }, 'Hoje'),
        h('button', { class: 'icon-btn', 'aria-label': 'Próximo mês', onclick: () => shift(1) }, icon('right')),
        h('h3', { class: 'cal-title' }, `${MONTHS[m - 1][0].toUpperCase()}${MONTHS[m - 1].slice(1)} de ${y}`)),
      h('div', { class: 'panel cal-wrap' },
        h('div', { class: 'cal-weekdays' }, WEEK_SHORT.map((d) => h('div', null, d))),
        h('div', { class: 'cal-grid' }, days.map((iso) => {
          const visits = data.appointments.filter((a) => a.date === iso);
          const blocks = data.blocks.filter((b) => blockOn(b, iso));
          const free = iso >= today && !blocks.some((b) => !b.start_time);
          const wd = weekday(iso);
          return h('div', {
            class: `cal-cell${iso.slice(0, 7) !== month ? ' other' : ''}${wd === 0 || wd === 6 ? ' weekend' : ''}${iso === today ? ' today' : ''}${blocks.length ? ' tech-off' : ''}`,
            title: free ? 'Clique para marcar folga neste dia' : '',
            style: free ? { cursor: 'pointer' } : null,
            onclick: (e) => { if (free && !e.target.closest('.cal-event')) blockForm(data.reasons, { date: iso }, load); },
          },
          h('div', { class: 'cal-day' }, h('span', null, Number(iso.slice(8)))),
          h('div', { class: 'cal-events' },
            blocks.map((b) => h('div', { class: 'cal-event tech-off-chip', title: b.label }, icon('lock'), ` ${b.start_time ? `${b.start_time}–${b.end_time} ` : ''}${data.reasons[b.reason] || 'Folga'}`)),
            visits.map((a) => h('button', { class: `cal-event tech-visit ${a.overdue ? 'late' : a.status}`, title: `${timeRange(a)} · ${a.client_name || ''} · ${a.services_label}`,
              onclick: () => openMyVisit(a.id, load) }, `${a.start_time || 'Dia'} ${a.client_name || a.services_label}`))));
        }))),
      h('div', { style: { marginTop: '20px' } }, blocksPanel(data, load)));
  }
  await load();
  return { el, refresh: load }; // refresh: tempo real recarrega os dados sem perder filtros
}
