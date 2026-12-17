// Página do cliente: contato e local, indicadores e abas de visitas, veículos (placas), equipamentos/firmware, scripts e custos.
import { api } from '../api.js';
import { h, fill, icon, toastError, fmtDate, fmtSize } from '../dom.js';
import { canEdit, canSeeMoney, navigate } from '../app.js';
import { createMap, dot, loadLeaflet, routeLink } from '../map.js';
import { fmtMoney, openAppointment, STATUS } from './schedule.js';
import { clientForm } from './people.js';

const statusBadge = (s) => h('span', { class: `badge ${STATUS[s]?.cls || ''}` }, STATUS[s]?.label || s);
const timeOf = (a) => (a.start_time ? `${a.start_time}${a.end_time ? '–' + a.end_time : ''}` : 'Dia todo');
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const fmtMonth = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]}/${ym.slice(0, 4)}`;

/** Link do WhatsApp para um telefone brasileiro (acrescenta o 55 quando falta). */
export function whatsappLink(phone, text = '') {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.length < 10) return null;
  if (!d.startsWith('55') || d.length <= 11) d = '55' + d.replace(/^0+/, '');
  return `https://wa.me/${d}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

export async function renderClientPage(id) {
  let o = await api.get(`/api/clients/${id}/overview`);
  let tab = sessionStorage.getItem('client-tab') || 'visits';
  if (tab === 'costs' && !canSeeMoney()) tab = 'visits';
  let showCanceled = false;
  let plateQuery = '';
  let plateFrom = '';
  let plateTo = '';
  let map = null;
  const head = h('div');
  const kpisEl = h('div');
  const tabsEl = h('div', { class: 'tabs' });
  const content = h('div');
  const mapEl = h('div', { class: 'map-box client-map' });

  const reload = async () => {
    try { o = await api.get(`/api/clients/${id}/overview`); render(); } catch (e) { toastError(e); }
  };
  const openVisit = (a) => openAppointment({ id: a.id }, reload);
  const newVisit = () => openAppointment({ preset: { client_id: o.client.id } }, reload);

  // ---------- Cabeçalho ----------
  function renderHead() {
    const c = o.client;
    const wa = whatsappLink(c.phone);
    const mapsUrl = c.lat != null ? routeLink(null, c) : null;
    fill(head, h('div', { class: 'client-head panel' },
      h('div', { class: 'client-info' },
        h('div', { class: 'row', style: { gap: '10px', flexWrap: 'wrap' } },
          h('h1', { style: { margin: 0 } }, c.name),
          !c.active && h('span', { class: 'badge red' }, 'Desativado')),
        h('div', { class: 'client-contact' },
          c.contact_name && h('span', null, icon('user'), ' ', c.contact_name),
          c.phone && h('span', null, icon('phone'), ' ', h('a', { href: `tel:${c.phone.replace(/[^\d+]/g, '')}` }, c.phone),
            wa && h('a', { class: 'badge green', href: wa, target: '_blank', rel: 'noopener', style: { marginLeft: '6px' } }, 'WhatsApp')),
          c.email && h('span', null, icon('mail'), ' ', h('a', { href: `mailto:${c.email}` }, c.email))),
        h('div', { class: 'client-contact' },
          h('span', null, icon('pin'), ' ', c.address || h('i', { class: 'faint' }, 'sem endereço'),
            mapsUrl && h('a', { href: mapsUrl, target: '_blank', rel: 'noopener', class: 'small', style: { marginLeft: '8px' } }, 'Ver no Google Maps'))),
        c.notes && h('p', { class: 'small muted client-notes' }, c.notes),
        h('div', { class: 'row', style: { gap: '8px', marginTop: '12px', flexWrap: 'wrap' } },
          canEdit('agendamento') && h('button', { class: 'btn orange sm', onclick: newVisit }, icon('plus'), 'Nova visita'),
          canEdit('agendamento') && h('button', { class: 'btn ghost sm', onclick: () => clientForm(c, reload) }, icon('edit'), 'Editar cliente'),
          h('a', { class: 'btn ghost sm', href: `/api/clients/${c.id}/visits.xlsx` }, icon('download'), 'Visitas em Excel'))),
      c.lat != null ? mapEl : h('div', { class: 'client-map empty-map faint small' }, icon('pin'), ' Sem localização no mapa')));
    if (c.lat != null) setTimeout(showMap, 0);
  }

  async function showMap() {
    try {
      const L = await loadLeaflet();
      const c = o.client;
      if (!map) map = await createMap(mapEl, { center: [c.lat, c.lng], zoom: 15 });
      else map.setView([c.lat, c.lng], 15);
      dot(L, c.lat, c.lng, 'client', c.name).addTo(map);
    } catch { /* mapa é opcional */ }
  }

  // ---------- Indicadores ----------
  function renderKpis() {
    const k = o.kpis;
    const stat = (label, value, sub, cls = '') => h('div', { class: `stat ${cls}` }, h('small', null, label), h('b', null, value), sub && h('span', { class: 'faint small' }, sub));
    fill(kpisEl, h('div', { class: 'fw-stats kpis client-kpis' },
      stat(`Visitas em ${k.year}`, k.visits_year, `${k.done_year} concluída(s)`),
      stat('Próxima visita', k.next ? fmtDate(k.next.date) : '—', k.next ? (k.next.start_time || 'dia todo') : 'nada agendado'),
      h('div', { class: 'stat' }, h('small', null, 'Última visita'), h('b', null, k.last_visit ? fmtDate(k.last_visit) : '—'),
        k.pending ? h('span', { class: 'small warn-text' }, icon('alert'), ` ${k.pending} sem baixa`) : h('span', { class: 'faint small' }, 'concluída')),
      stat('Veículos atendidos', k.vehicles, 'placas diferentes'),
      stat(`Gasto em ${k.year}`, fmtMoney(k.spent_year), !canSeeMoney() ? 'valores restritos' : k.unpaid ? `${fmtMoney(k.unpaid)} a pagar aos técnicos` : 'tudo pago'),
      stat('Custo médio por visita', k.avg_per_visit == null && canSeeMoney() ? '—' : fmtMoney(k.avg_per_visit), `em ${k.year}`)));
  }

  // ---------- Abas ----------
  const TABS = [
    ['visits', 'Visitas', () => o.appointments.filter((a) => a.status !== 'canceled').length],
    ['vehicles', 'Veículos', () => o.vehicles.length],
    ['equipment', 'Equipamentos e firmware', () => o.equipment.length || null],
    ['scripts', 'Scripts', () => o.scripts.length],
    canSeeMoney() && ['costs', 'Custos', null], // custos: só Agendamento e administradores
  ].filter(Boolean);
  function renderTabs() {
    fill(tabsEl, TABS.map(([key, label, count]) => {
      const n = count?.();
      return h('button', { class: `tab${tab === key ? ' active' : ''}`, onclick: () => { tab = key; sessionStorage.setItem('client-tab', key); renderTabs(); renderContent(); } },
        label, n != null && h('span', { class: 'badge' }, n));
    }));
  }

  const empty = (text, action) => h('div', { class: 'panel empty' }, h('p', null, text), action);

  function visitsTab() {
    const today = new Date().toLocaleDateString('sv-SE');
    const list = o.appointments.filter((a) => showCanceled || a.status !== 'canceled');
    const upcoming = list.filter((a) => ['scheduled', 'confirmed'].includes(a.status) && a.date >= today).reverse();
    const history = list.filter((a) => !upcoming.includes(a));
    const canceledCount = o.appointments.filter((a) => a.status === 'canceled').length;
    if (!o.appointments.length) return empty('Nenhuma visita para este cliente ainda.', canEdit('agendamento') && h('button', { class: 'btn', style: { marginTop: '12px' }, onclick: newVisit }, icon('plus'), 'Agendar a primeira visita'));
    const table = (rows) => h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'table compact clickable' },
      h('thead', null, h('tr', null, h('th', null, 'Data'), h('th', null, 'Serviços'), h('th', null, 'Técnico'), h('th', { class: 'hide-sm' }, 'Placas'), h('th', null, 'Status'), h('th', { class: 'num' }, 'Valor'))),
      h('tbody', null, rows.map((a) => h('tr', { class: a.status === 'canceled' ? 'inactive' : '', onclick: () => openVisit(a) },
        h('td', { class: 'small', style: { whiteSpace: 'nowrap' } }, h('b', null, fmtDate(a.date)), h('div', { class: 'faint' }, timeOf(a))),
        h('td', null, a.services_label, a.model_name && h('div', { class: 'small faint' }, `${a.model_name}${a.version_text ? ' ' + a.version_text : ''}`)),
        h('td', { class: 'small' }, a.technician_name || h('span', { class: 'faint' }, 'sem técnico')),
        h('td', { class: 'small mono hide-sm' }, a.plates.length ? a.plates.join(', ') : (a.vehicles_count ? `${a.vehicles_count} veículo(s)` : '—')),
        h('td', null, statusBadge(a.status), a.overdue && h('div', null, h('span', { class: 'overdue-tag' }, 'sem baixa'))),
        h('td', { class: 'num small' }, a.status === 'canceled' ? '—' : fmtMoney(a.final_cost ?? a.estimated_cost),
          a.paid_at && h('div', { class: 'faint' }, 'pago')))))));
    return h('div', { class: 'stack' },
      canceledCount > 0 && h('label', { class: 'check small', style: { alignSelf: 'flex-end' } },
        h('input', { type: 'checkbox', checked: showCanceled, onchange: (e) => { showCanceled = e.target.checked; renderContent(); } }), `Mostrar canceladas (${canceledCount})`),
      upcoming.length > 0 && h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, icon('calendar'), h('h3', null, 'Próximas')), table(upcoming)),
      h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, icon('clock'), h('h3', null, 'Histórico')),
        history.length ? table(history) : h('p', { class: 'muted small', style: { padding: '14px 20px' } }, 'Nenhuma visita passada.')));
  }

  // Veículos: as visitas com placas no período, cada uma com todas as placas atendidas juntas.
  // Buscar uma placa mostra o histórico dela; clicar numa placa faz essa busca.
  function vehiclesTab() {
    if (!o.vehicles.length) {
      return empty('Nenhuma placa registrada nas visitas deste cliente.',
        h('p', { class: 'faint small', style: { marginTop: '6px' } }, 'Adicione as placas na caixa "Placas" da visita para montar o histórico por veículo.'));
    }
    const today = new Date().toLocaleDateString('sv-SE');
    const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString('sv-SE'); };
    const PRESETS = [
      ['Tudo', '', ''],
      ['Este mês', today.slice(0, 8) + '01', ''],
      ['Últimos 90 dias', daysAgo(90), ''],
      [`Ano de ${today.slice(0, 4)}`, today.slice(0, 4) + '-01-01', today.slice(0, 4) + '-12-31'],
    ];
    const q = plateQuery.replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const inPeriod = (a) => (!plateFrom || a.date >= plateFrom) && (!plateTo || a.date <= plateTo);
    const visits = o.appointments.filter((a) => a.status !== 'canceled' && a.plates.length && inPeriod(a) && (!q || a.plates.some((p) => p.includes(q))));
    const platesIn = new Set(visits.flatMap((a) => a.plates.filter((p) => !q || p.includes(q))));
    const single = q && platesIn.size === 1 ? [...platesIn][0] : null;

    const keepFocus = (key, fn) => (e) => {
      const pos = e.target.selectionStart;
      fn(e.target.value); renderContent();
      const i = content.querySelector(`[data-key="${key}"]`);
      i?.focus(); if (pos != null) try { i.setSelectionRange(pos, pos); } catch {}
    };
    const dateInput = (key, value, set) => h('input', { class: 'input', type: 'date', value, 'data-key': key, onchange: keepFocus(key, set) });
    const presetOn = (f, t) => plateFrom === f && plateTo === t;
    const toolbar = h('div', { class: 'veh-toolbar' },
      h('div', { class: 'veh-presets' }, PRESETS.map(([label, f, t]) => h('button', { type: 'button', class: `btn ghost sm${presetOn(f, t) ? ' active' : ''}`,
        onclick: () => { plateFrom = f; plateTo = t; renderContent(); } }, label))),
      h('label', { class: 'veh-date' }, h('span', { class: 'faint small' }, 'De'), dateInput('from', plateFrom, (v) => { plateFrom = v; })),
      h('label', { class: 'veh-date' }, h('span', { class: 'faint small' }, 'Até'), dateInput('to', plateTo, (v) => { plateTo = v; })),
      h('input', { class: 'input veh-search', type: 'search', placeholder: 'Buscar placa…', value: plateQuery, 'data-key': 'q',
        oninput: keepFocus('q', (v) => { plateQuery = v; }) }));

    const summary = single
      ? h('div', { class: 'veh-summary' }, h('b', null, `Placa ${single}`), ` · ${visits.length} visita(s) no período`,
        h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { plateQuery = ''; renderContent(); } }, icon('close'), 'Limpar busca'))
      : h('div', { class: 'veh-summary' }, h('b', null, `${platesIn.size} placa(s)`), ` em ${visits.length} visita(s) no período`);

    const chip = (p) => h('button', { type: 'button', class: `plate-chip${q && p.includes(q) ? ' hit' : ''}`, title: `Ver o histórico de ${p}`,
      onclick: (e) => { e.stopPropagation(); plateQuery = p; renderContent(); } }, h('b', null, p));
    const rows = visits.map((a) => h('tr', { onclick: () => openVisit(a), title: 'Abrir a visita' },
      h('td', { class: 'small', style: { whiteSpace: 'nowrap' } }, h('b', null, fmtDate(a.date)), h('div', { class: 'faint' }, timeOf(a))),
      h('td', { class: 'small' }, a.services_label, h('div', { class: 'faint' }, a.technician_name || 'sem técnico')),
      h('td', { class: 'small hide-sm' }, a.model_name ? `${a.model_name}${a.version_text ? ' ' + a.version_text : ''}` : '—'),
      h('td', null, h('div', { class: 'veh-plates' }, a.plates.map(chip),
        a.vehicles_count > a.plates.length && h('span', { class: 'faint small' }, `+${a.vehicles_count - a.plates.length} sem placa`))),
      h('td', null, statusBadge(a.status))));

    return h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, icon('truck'), h('h3', { class: 'grow' }, 'Veículos')),
      h('div', { class: 'veh-filters' }, toolbar, summary),
      visits.length
        ? h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'table compact clickable veh-table' },
          h('thead', null, h('tr', null, h('th', null, 'Data'), h('th', null, 'Serviços e técnico'), h('th', { class: 'hide-sm' }, 'Equipamento'), h('th', null, 'Placas da visita'), h('th', null, 'Status'))),
          h('tbody', null, rows)))
        : h('p', { class: 'muted small', style: { padding: '16px 20px' } }, q ? 'Nenhuma visita com essa placa no período.' : 'Nenhuma visita com placas no período.'),
      h('p', { class: 'faint small', style: { padding: '10px 20px' } },
        'Clique numa placa para ver o histórico dela; clique na linha para abrir a visita.',
        o.without_plates ? ` ${o.without_plates} visita(s) sem placa cadastrada não aparecem aqui.` : ''));
  }

  function equipmentTab() {
    if (!o.equipment.length && !o.field_updates.length) {
      return empty('Nenhum equipamento registrado para este cliente.',
        h('p', { class: 'faint small', style: { marginTop: '6px' } }, 'Escolha o equipamento e a versão de firmware na visita para acompanhar aqui o que foi instalado.'));
    }
    return h('div', { class: 'stack' },
      o.equipment.length > 0 && h('div', { class: 'equip-grid' }, o.equipment.map((m) => h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, icon('chip'), h('h3', { class: 'grow' }, h('a', { href: `#/firmware/${m.model_id}` }, m.model)),
          m.outdated ? h('span', { class: 'badge orange' }, 'Desatualizado') : m.installed && m.current ? h('span', { class: 'badge green' }, 'Em dia') : null),
        h('div', { class: 'panel-body stack', style: { gap: '6px' } },
          h('div', { class: 'kv' }, h('span', { class: 'faint' }, 'Instalada'), h('span', null, m.installed ? h('span', null, h('b', null, m.installed.version), ` em ${fmtDate(m.installed.date)}`) : '—')),
          h('div', { class: 'kv' }, h('span', { class: 'faint' }, 'Versão atual do modelo'), h('span', null, m.current || '—')),
          h('div', { class: 'kv' }, h('span', { class: 'faint' }, 'Visitas com este equipamento'), h('span', null, `${m.visits} (${m.vehicles} veículo(s))`)),
          m.history.length > 0 && h('div', { class: 'small', style: { marginTop: '6px' } }, m.history.slice(0, 6).map((x) => h('div', { class: 'row plate-line', onclick: () => openVisit(x) },
            h('span', { class: 'mono faint' }, fmtDate(x.date)), h('span', { class: 'grow' }, `versão ${x.version}`), statusBadge(x.status)))))))),
      o.field_updates.length > 0 && h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, icon('download'), h('h3', null, 'Atualizações em campo registradas')),
        h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'table compact' },
          h('thead', null, h('tr', null, h('th', null, 'Data'), h('th', null, 'Equipamento'), h('th', null, 'Versão'), h('th', { class: 'hide-sm' }, 'Alvo'), h('th', { class: 'num' }, 'Qtde'))),
          h('tbody', null, o.field_updates.map((f) => h('tr', null,
            h('td', { class: 'small' }, fmtDate(f.update_date)),
            h('td', null, h('a', { href: `#/firmware/${f.model_id}` }, f.model_name)),
            h('td', { class: 'mono small' }, f.from_version ? `${f.from_version} → ${f.version_text}` : f.version_text),
            h('td', { class: 'small muted hide-sm' }, f.target),
            h('td', { class: 'num' }, f.quantity ?? '—'))))))));
  }

  function scriptsTab() {
    if (!o.scripts.length) {
      return empty('Nenhum script atribuído a este cliente.',
        h('a', { class: 'btn ghost sm', href: '#/scripts', style: { marginTop: '12px' } }, icon('code'), 'Ir para Scripts'));
    }
    const assigned = o.scripts.filter((s) => s.assigned);
    const generic = o.scripts.filter((s) => !s.assigned);
    const table = (rows) => h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'table compact' },
      h('thead', null, h('tr', null, h('th', null, 'Equipamento'), h('th', null, 'Script'), h('th', null, 'Arquivo'), h('th', { class: 'hide-sm' }, 'Cadastrado'))),
      h('tbody', null, rows.map((s) => h('tr', null,
        h('td', null, s.model_name),
        h('td', null, h('b', null, s.name), s.notes && h('div', { class: 'small faint' }, s.notes)),
        h('td', { class: 'small' }, s.has_file
          ? h('a', { href: `/api/scripts/${s.id}/file`, title: `Baixar ${s.file_name}` }, icon('download'), ' ', s.file_name, h('span', { class: 'faint' }, ` (${fmtSize(s.file_size)})`))
          : h('span', { class: 'faint' }, 'sem arquivo')),
        h('td', { class: 'small faint hide-sm' }, fmtDate(s.created_at.slice(0, 10))))))));
    return h('div', { class: 'stack' },
      h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, icon('code'), h('h3', { class: 'grow' }, 'Atribuídos a este cliente'), h('a', { class: 'small', href: '#/scripts' }, 'Gerenciar scripts')),
        assigned.length ? table(assigned) : h('p', { class: 'muted small', style: { padding: '14px 20px' } }, 'Nenhum script atribuído especificamente a este cliente.')),
      generic.length > 0 && h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, icon('code'), h('h3', null, 'Genéricos dos equipamentos deste cliente')), table(generic)));
  }

  function costsTab() {
    const t = o.costs.total;
    if (!t.visits) return empty('Ainda não há visitas concluídas ou pagas para somar custos.');
    const row = (label, x) => [
      h('td', null, label), h('td', { class: 'num' }, x.visits), h('td', { class: 'num' }, fmtMoney(x.service)), h('td', { class: 'num' }, fmtMoney(x.travel)),
      h('td', { class: 'num' }, h('b', null, fmtMoney(x.total))), h('td', { class: 'num' }, fmtMoney(x.paid)), h('td', { class: 'num' }, x.unpaid ? h('span', { class: 'warn-text' }, fmtMoney(x.unpaid)) : fmtMoney(0))];
    const table = (first, rows) => h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'table compact' },
      h('thead', null, h('tr', null, h('th', null, first), h('th', { class: 'num' }, 'Visitas'), h('th', { class: 'num' }, 'Serviços'), h('th', { class: 'num' }, 'Deslocamento'), h('th', { class: 'num' }, 'Total'), h('th', { class: 'num' }, 'Pago'), h('th', { class: 'num' }, 'A pagar'))),
      h('tbody', null, rows, h('tr', { class: 'total-row' }, row('Total', t)))));
    return h('div', { class: 'stack' },
      h('p', { class: 'faint small', style: { margin: 0 } }, 'Quanto a empresa gastou com técnicos neste cliente: visitas concluídas ou já pagas (mesma regra do fechamento). Vale o custo final quando informado; senão, o estimado.'),
      h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, icon('calendar'), h('h3', null, 'Por mês')),
        table('Mês', o.costs.by_month.map((m) => h('tr', null, row(fmtMonth(m.month), m))))),
      h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, icon('user'), h('h3', null, 'Por técnico')),
        table('Técnico', o.costs.by_technician.map((x) => h('tr', null, row(x.technician, x))))));
  }

  function renderContent() {
    const views = { visits: visitsTab, vehicles: vehiclesTab, equipment: equipmentTab, scripts: scriptsTab, costs: costsTab };
    fill(content, (views[tab] || visitsTab)());
  }

  function render() {
    renderHead();
    renderKpis();
    renderTabs();
    renderContent();
  }

  const el = h('div', { class: 'page' },
    h('div', { style: { marginBottom: '12px' } }, h('a', { href: '#/clients', class: 'small muted' }, '← Clientes')),
    head, kpisEl, tabsEl, content);
  render();
  return { el, cleanup: () => map?.remove(), refresh: reload };
}

// Usada pela lista de clientes.
export const openClient = (c) => navigate(`#/clients/${c.id}`);
