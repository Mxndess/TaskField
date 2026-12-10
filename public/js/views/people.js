// Técnicos (próprios e terceirizados, sem login) e clientes, com localização no mapa.
import { api } from '../api.js';
import { h, fill, icon, openModal, confirmDialog, toast, toastError, fmtDate, debounce } from '../dom.js';
import { canEdit, canDeleteOwned, canSeeMoney, navigate } from '../app.js';
import { addressField, createMap, dot, loadLeaflet } from '../map.js';
import { fmtMoney, MONEY_MASK, candidatesPanel, openAppointment, TYPES, UNITS, ACTIVE_TYPES, loadServiceTypes, newServiceTypeDialog } from './schedule.js';

export const KIND = { own: { label: 'Próprio', cls: 'cyan' }, outsourced: { label: 'Terceirizado', cls: '' } };
const kindBadge = (k) => h('span', { class: `badge ${KIND[k]?.cls || ''}` }, KIND[k]?.label || k);

/** Modal de formulário genérico com campos montados à mão (precisa do campo de endereço com mapa). */
function editModal({ title, rows, onSubmit, onDelete, submitText = 'Salvar' }) {
  const err = h('div', { class: 'form-error' });
  const btn = h('button', { class: 'btn', type: 'submit' }, submitText);
  const form = h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    btn.disabled = true;
    try { await onSubmit(); m.close(); } catch (ex) { err.textContent = ex.message; } finally { btn.disabled = false; }
  } }, rows, err);
  const m = openModal({
    title, body: form,
    footer: [
      onDelete && h('button', { class: 'btn danger', type: 'button', style: { marginRight: 'auto' }, onclick: async () => { if (await onDelete()) m.close(); } }, icon('trash'), 'Excluir'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => m.close() }, 'Cancelar'),
      canEdit('agendamento') && btn,
    ],
  });
  btn.addEventListener('click', () => form.requestSubmit());
  if (!canEdit('agendamento')) form.querySelectorAll('input, textarea, select, button').forEach((x) => { x.disabled = true; });
  return m;
}

const field = (label, input, hint) => h('label', { class: 'field' }, h('span', null, label), input, hint && h('small', { class: 'faint' }, hint));
const inp = (value, attrs = {}) => h('input', { class: 'input', value: value ?? '', autocomplete: 'off', ...attrs });

// ---------- Técnico ----------
export async function techForm(t, onSaved) {
  try { await loadServiceTypes(); } catch (e) { toastError(e); return; }
  const name = inp(t?.name, { required: true, placeholder: 'Nome do técnico ou da empresa' });
  const kind = h('select', { class: 'input' }, Object.entries(KIND).map(([v, k]) => h('option', { value: v, selected: (t?.kind || 'outsourced') === v }, k.label)));
  const price = inp(t?.price_per_km ?? '', { type: 'number', min: '0', step: '0.01', placeholder: '0,00' });
  const phone = inp(t?.phone, { placeholder: '(11) 99999-9999' });
  const email = inp(t?.email, { type: 'email' });
  const doc = inp(t?.document, { placeholder: 'CPF ou CNPJ' });
  const pix = inp(t?.pix);
  if (!canSeeMoney()) pix.placeholder = MONEY_MASK;
  const services = inp(t?.services, { placeholder: 'Ex.: instalação, manutenção, MDVR' });
  const notes = h('textarea', { class: 'input', value: t?.notes || '', placeholder: 'Avaliação, disponibilidade, observações…' });
  const active = h('input', { type: 'checkbox', checked: t ? !!t.active : true });
  const addr = addressField({ address: t?.address, lat: t?.lat, lng: t?.lng, label: 'Endereço base (de onde o técnico sai)' });

  // Tabela de preços por tipo de serviço (valor por veículo ou por visita).
  const prices = t?.service_prices || {};
  const priceRows = [];
  const rowsBox = h('div', { class: 'price-table' },
    h('div', { class: 'price-row head' }, h('span', null, 'Serviço'), h('span', null, 'Valor (R$)'), h('span', null, 'Cobrança'), h('span')));
  const emptyMsg = h('div', { class: 'faint', style: { fontSize: '.85rem' } }, 'Nenhum serviço na tabela. Adicione abaixo os serviços que ele faz.');
  const label = (k) => `${TYPES[k] || k}${ACTIVE_TYPES.some((x) => x.key === k) ? '' : ' (desativado)'}`;
  // Seletor com os serviços que ainda não estão na tabela deste técnico.
  const addSel = h('select', { class: 'input', 'data-write': 'agendamento', 'aria-label': 'Adicionar serviço à tabela', onchange: async () => {
    const v = addSel.value;
    addSel.value = '';
    if (v === '__new') {
      const nt = await newServiceTypeDialog();
      if (nt) addPriceRow(nt.key, nt.name).value.focus();
    } else if (v) addPriceRow(v, label(v)).value.focus();
  } });
  const refreshAdd = () => {
    const hidden = ACTIVE_TYPES.filter((x) => !priceRows.some((r) => r.type === x.key));
    fill(addSel, h('option', { value: '' }, hidden.length ? `+ Adicionar serviço (${hidden.length} oculto${hidden.length > 1 ? 's' : ''})…` : '+ Adicionar serviço…'),
      hidden.map((x) => h('option', { value: x.key }, x.name)),
      h('option', { value: '__new' }, '+ Novo tipo de serviço…'));
    emptyMsg.hidden = priceRows.length > 0;
  };
  const addPriceRow = (type, name) => {
    if (priceRows.some((r) => r.type === type)) return priceRows.find((r) => r.type === type);
    const value = inp(prices[type]?.price ?? '', { type: 'number', min: '0', step: '0.01', placeholder: 'sem preço', 'aria-label': `Valor de ${name}` });
    const unit = h('select', { class: 'input', 'aria-label': `Unidade de ${name}` },
      Object.entries(UNITS).map(([u, l]) => h('option', { value: u, selected: (prices[type]?.unit || 'vehicle') === u }, l)));
    const hide = h('button', { type: 'button', class: 'icon-btn', 'data-write': 'agendamento', title: 'Ocultar (ele não faz este serviço)', 'aria-label': `Ocultar ${name}`, onclick: () => {
      priceRows.splice(priceRows.indexOf(row), 1);
      row.el.remove();
      refreshAdd();
    } }, icon('close'));
    const row = { type, value, unit, el: h('div', { class: 'price-row' }, h('span', null, name), value, unit, hide) };
    priceRows.push(row);
    rowsBox.insertBefore(row.el, emptyMsg);
    refreshAdd();
    return row;
  };
  rowsBox.append(emptyMsg);
  // Mostra só os serviços que o técnico já tem preço. Técnico novo (ou sem nenhum preço) começa com os 4 padrão.
  const start = Object.keys(prices).length ? Object.keys(prices) : ACTIVE_TYPES.filter((x) => x.builtin).map((x) => x.key);
  start.forEach((k) => addPriceRow(k, label(k)));
  refreshAdd();
  const priceTable = h('div', { class: 'appt-section' },
    h('h4', null, 'Quanto cobra'),
    h('div', { class: 'grid-2' }, field('Deslocamento: valor por km (R$)', price, 'Multiplicado pela distância (ida e volta, se marcado na visita).'), h('div')),
    rowsBox,
    h('div', { class: 'price-add' }, addSel),
    h('small', { class: 'faint' }, 'O custo da visita = soma dos serviços + deslocamento. Use o × para ocultar os serviços que ele não faz; serviços sem valor também somem da tabela ao salvar. Os outros tipos ficam no seletor acima.'));

  editModal({
    title: t ? 'Editar técnico' : 'Novo técnico',
    submitText: t ? 'Salvar' : 'Cadastrar técnico',
    rows: [
      h('div', { class: 'grid-2' }, field('Nome', name), field('Tipo', kind)),
      h('div', { class: 'grid-2' }, field('Telefone / WhatsApp', phone), field('Serviços que faz', services)),
      canSeeMoney() ? priceTable : h('div', { class: 'appt-section' }, h('h4', null, 'Quanto cobra'),
        h('p', { class: 'faint small' }, `${MONEY_MASK} Valores restritos ao Agendamento e aos administradores.`)),
      addr.el,
      h('div', { class: 'grid-2' }, field('E-mail', email), field('CPF / CNPJ', doc)),
      field('Chave PIX', pix),
      field('Observações', notes),
      h('label', { class: 'check' }, active, 'Ativo (aparece nas sugestões de técnico)'),
    ],
    onDelete: t && canDeleteOwned(t.created_by, 'agendamento') ? async () => {
      if (!(await confirmDialog(`Excluir o técnico "${t.name}"?`, { okText: 'Excluir' }))) return false;
      try { await api.del(`/api/technicians/${t.id}`); toast('Técnico excluído.'); onSaved?.(); return true; } catch (e) { toastError(e); return false; }
    } : null,
    onSubmit: async () => {
      if (addr.isEditing()) throw new Error('Confirme ou cancele o ajuste do local no mapa antes de salvar.');
      const body = { name: name.value, kind: kind.value, price_per_km: price.value, phone: phone.value, email: email.value, document: doc.value,
        pix: pix.value, services: services.value, notes: notes.value, active: active.checked, ...addr.get(),
        service_prices: Object.fromEntries(priceRows.filter((r) => r.value.value !== '').map((r) => [r.type, { price: r.value.value, unit: r.unit.value }])) };
      const r = t ? await api.patch(`/api/technicians/${t.id}`, body) : await api.post('/api/technicians', body);
      toast(t ? 'Técnico atualizado.' : 'Técnico cadastrado.');
      if (!addr.hasPoint()) toast('Sem localização, ele não entra nas sugestões por distância.', 'error');
      onSaved?.(r.technician);
    },
  });
}

// ---------- Cliente ----------
export function clientForm(c, onSaved) {
  const name = inp(c?.name, { required: true, placeholder: 'Nome do cliente' });
  const contact = inp(c?.contact_name, { placeholder: 'Pessoa de contato' });
  const phone = inp(c?.phone);
  const email = inp(c?.email, { type: 'email' });
  const notes = h('textarea', { class: 'input', value: c?.notes || '', placeholder: 'Horário de atendimento, portaria, observações…' });
  const active = h('input', { type: 'checkbox', checked: c ? !!c.active : true });
  const addr = addressField({ address: c?.address, lat: c?.lat, lng: c?.lng, label: 'Endereço (local padrão das visitas)' });

  editModal({
    title: c ? 'Editar cliente' : 'Novo cliente',
    submitText: c ? 'Salvar' : 'Cadastrar cliente',
    rows: [
      field('Nome', name),
      h('div', { class: 'grid-2' }, field('Contato', contact), field('Telefone', phone)),
      field('E-mail', email),
      addr.el,
      field('Observações', notes),
      h('label', { class: 'check' }, active, 'Ativo'),
    ],
    onDelete: c && canDeleteOwned(c.created_by, 'agendamento') ? async () => {
      if (!(await confirmDialog(`Excluir o cliente "${c.name}"?`, { okText: 'Excluir' }))) return false;
      try { await api.del(`/api/clients/${c.id}`); toast('Cliente excluído.'); onSaved?.(); return true; } catch (e) { toastError(e); return false; }
    } : null,
    onSubmit: async () => {
      if (addr.isEditing()) throw new Error('Confirme ou cancele o ajuste do local no mapa antes de salvar.');
      const body = { name: name.value, contact_name: contact.value, phone: phone.value, email: email.value, notes: notes.value, active: active.checked, ...addr.get() };
      const r = c ? await api.patch(`/api/clients/${c.id}`, body) : await api.post('/api/clients', body);
      toast(c ? 'Cliente atualizado.' : 'Cliente cadastrado.');
      onSaved?.(r.client);
    },
  });
}

/** "R$ 1,50/km" + uma linha por serviço com preço. */
function priceSummary(t) {
  if (!canSeeMoney()) return h('span', { class: 'faint' }, MONEY_MASK);
  const items = Object.entries(t.service_prices || {});
  if (!items.length && !t.price_per_km) return h('span', { class: 'faint' }, '—');
  return h('div', { class: 'price-summary' },
    !!t.price_per_km && h('div', null, `${fmtMoney(t.price_per_km)}/km`),
    items.map(([type, p]) => h('div', { class: 'faint' }, `${TYPES[type]}: ${fmtMoney(p.price)} ${p.unit === 'visit' ? '/visita' : '/veíc.'}`)));
}

const locBadge = (x) => (x.lat != null
  ? h('span', { class: 'badge green', title: `${x.lat.toFixed(4)}, ${x.lng.toFixed(4)}` }, 'no mapa')
  : h('span', { class: 'badge orange' }, 'sem local'));

// ---------- Página de técnicos ----------
export async function renderTechnicians() {
  await loadServiceTypes();
  let { technicians } = await api.get('/api/technicians');
  let tab = 'list';
  let q = '';
  const tabsEl = h('div', { class: 'tabs' });
  const contentEl = h('div');
  const reload = async () => { ({ technicians } = await api.get('/api/technicians')); render(); };

  function listView() {
    const list = technicians.filter((t) => !q || `${t.name} ${t.address} ${t.services}`.toLowerCase().includes(q));
    if (!technicians.length) {
      return h('div', { class: 'panel empty' }, h('p', null, 'Nenhum técnico cadastrado.'),
        h('p', { class: 'small', style: { margin: '6px 0 14px' } }, 'Cadastre o técnico próprio e os terceirizados, com o endereço base e o valor por km.'),
        h('button', { class: 'btn', 'data-write': 'agendamento', onclick: () => techForm(null, reload) }, icon('plus'), 'Cadastrar técnico'));
    }
    return h('div', { class: 'panel', style: { overflowX: 'auto' } },
      h('table', { class: 'table compact clickable' },
        h('thead', null, h('tr', null, ['Nome', 'Tipo', 'Endereço base', 'Preços', 'Telefone', 'Próxima visita', 'Visitas'].map((x, i) => h('th', { class: i >= 3 && i !== 4 ? 'num' : '' }, x)))),
        h('tbody', null, list.map((t) => h('tr', { class: t.active ? '' : 'inactive', onclick: () => techForm(t, reload) },
          h('td', null, h('b', null, t.name), t.services && h('div', { class: 'faint small' }, t.services)),
          h('td', null, kindBadge(t.kind)),
          h('td', null, h('div', { class: 'row' }, locBadge(t), h('span', { class: 'small muted ellipsis' }, t.address || '—'))),
          h('td', { class: 'num small' }, priceSummary(t)),
          h('td', { class: 'small' }, t.phone || '—'),
          h('td', { class: 'num small' }, t.next_date ? fmtDate(t.next_date) : '—'),
          h('td', { class: 'num' }, t.appointments_count))))));
  }

  /** Mapa com todos os técnicos + ferramenta "quem está mais perto deste endereço?". */
  function mapView() {
    const mapEl = h('div', { class: 'map-box' });
    const addr = addressField({ label: 'Quem está mais perto? Digite o endereço do serviço', onChange: () => find() });
    const results = h('div');
    let map = null;
    let L = null;
    let pointLayer = null;

    async function find() {
      const p = addr.get();
      if (p.lat == null) return;
      fill(results, h('div', { class: 'spinner' }));
      pointLayer?.remove();
      pointLayer = dot(L, p.lat, p.lng, 'client', 'Local do serviço').addTo(map);
      fill(results, await candidatesPanel({ lat: p.lat, lng: p.lng, map, L }));
    }

    setTimeout(async () => {
      try {
        L = await loadLeaflet();
        map = await createMap(mapEl);
        const located = technicians.filter((t) => t.active && t.lat != null);
        located.forEach((t) => dot(L, t.lat, t.lng, t.kind, `${t.name} · ${t.kind === 'own' ? 'próprio' : canSeeMoney() ? fmtMoney(t.price_per_km) + '/km' : 'terceirizado'}`).addTo(map));
        if (located.length) map.fitBounds(L.latLngBounds(located.map((t) => [t.lat, t.lng])).pad(0.2), { maxZoom: 11 });
      } catch (e) { toastError(e); }
    });

    return h('div', { class: 'stack' },
      h('div', { class: 'map-legend small muted' },
        h('span', null, h('i', { class: 'lg own' }), 'Técnico próprio'), h('span', null, h('i', { class: 'lg outsourced' }), 'Terceirizado'),
        h('span', null, h('i', { class: 'lg client' }), 'Local do serviço')),
      mapEl,
      h('div', { class: 'panel' }, h('div', { class: 'panel-body stack' }, addr.el, results)));
  }

  function render() {
    const tabBtn = (key, label, count) => h('button', { class: `tab${tab === key ? ' active' : ''}`, onclick: () => { tab = key; render(); } }, label, count != null && h('span', { class: 'badge' }, count));
    fill(tabsEl, tabBtn('list', 'Lista', technicians.length), tabBtn('map', 'Mapa e distâncias'));
    fill(contentEl, tab === 'list' ? listView() : mapView());
  }

  const el = h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' }, h('h1', null, 'Técnicos'),
        h('p', { class: 'sub' }, 'Técnicos próprios e terceirizados, com endereço base e valor por km. Eles não têm acesso ao site.')),
      h('input', { class: 'input', type: 'search', placeholder: 'Buscar técnico…', style: { width: '200px' },
        oninput: debounce((e) => { q = e.target.value.trim().toLowerCase(); if (tab === 'list') render(); }, 120) }),
      h('button', { class: 'btn ghost', onclick: () => serviceTypesModal(reload) }, icon('list'), 'Tipos de serviço'),
      h('button', { class: 'btn orange', 'data-write': 'agendamento', onclick: () => techForm(null, reload) }, icon('plus'), 'Novo técnico')),
    tabsEl, contentEl);
  render();
  return { el, refresh: reload }; // refresh: tempo real recarrega os dados sem perder filtros
}

// ---------- Tipos de serviço ----------
/** Lista os tipos de serviço: renomear, desativar/reativar e criar novos. */
async function serviceTypesModal(onChanged) {
  let types;
  try { types = await loadServiceTypes(); } catch (e) { toastError(e); return; }
  const body = h('div', { class: 'stack' });
  const render = () => fill(body,
    h('p', { class: 'muted small' }, 'Os tipos ativos aparecem na tabela de preços dos técnicos e nas visitas. Desativar não apaga o histórico: visitas antigas continuam com o nome que tinham.'),
    h('div', { class: 'cand-list' }, types.map((t) => {
      const name = h('input', { class: 'input', value: t.name, maxlength: 60, disabled: !canEdit('agendamento') });
      return h('div', { class: `cand${t.active ? '' : ' blocked'}` },
        h('div', { class: 'grow' }, name, t.builtin ? h('small', { class: 'faint' }, 'padrão') : null),
        canEdit('agendamento') && h('button', { class: 'btn ghost sm', onclick: async () => {
          try { await api.patch(`/api/service-types/${t.key}`, { name: name.value }); toast('Nome atualizado.'); types = await loadServiceTypes(); render(); onChanged?.(); } catch (e) { toastError(e); }
        } }, 'Salvar nome'),
        canEdit('agendamento') && h('button', { class: `btn sm ${t.active ? 'danger' : ''}`, onclick: async () => {
          try { await api.patch(`/api/service-types/${t.key}`, { active: !t.active }); types = await loadServiceTypes(); render(); onChanged?.(); } catch (e) { toastError(e); }
        } }, t.active ? 'Desativar' : 'Reativar'),
        canDeleteOwned(t.created_by, 'agendamento') && h('button', { class: 'icon-btn', title: 'Excluir', 'aria-label': `Excluir ${t.name}`, onclick: () => removeType(t) }, icon('trash')));
    })),
    canEdit('agendamento') && h('div', null, h('button', { class: 'btn sm', onclick: async () => { if (await newServiceTypeDialog()) { types = await loadServiceTypes(); render(); onChanged?.(); } } }, icon('plus'), 'Novo tipo de serviço')));
  async function removeType(t) {
    if (!(await confirmDialog(`Excluir o tipo de serviço "${t.name}"? Ele sai da lista e da tabela de preços de todos os técnicos. Visitas que já usaram continuam com o nome e o valor que tinham.`, { okText: 'Excluir' }))) return;
    try {
      await api.del(`/api/service-types/${t.key}`);
    } catch (e) {
      if (e.status !== 409) { toastError(e); return; }
      if (!(await confirmDialog(`${e.message} Excluir mesmo assim?`, { okText: 'Excluir mesmo assim' }))) return;
      try { await api.del(`/api/service-types/${t.key}?force=1`); } catch (e2) { toastError(e2); return; }
    }
    toast(`"${t.name}" excluído.`);
    types = await loadServiceTypes();
    render();
    onChanged?.();
  }

  render();
  const m = openModal({ title: 'Tipos de serviço', wide: true, body, footer: [h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Fechar')] });
}

// ---------- Página de clientes ----------
export async function renderClients() {
  let { clients } = await api.get('/api/clients');
  let q = '';
  const body = h('div');
  const reload = async () => { ({ clients } = await api.get('/api/clients')); render(); };

  function render() {
    const list = clients.filter((c) => !q || `${c.name} ${c.contact_name} ${c.address}`.toLowerCase().includes(q));
    fill(body, !clients.length
      ? h('div', { class: 'panel empty' }, h('p', null, 'Nenhum cliente cadastrado.'),
        h('button', { class: 'btn', 'data-write': 'agendamento', style: { marginTop: '12px' }, onclick: () => clientForm(null, reload) }, icon('plus'), 'Cadastrar cliente'))
      : h('div', { class: 'panel', style: { overflowX: 'auto' } },
        h('table', { class: 'table compact clickable' },
          h('thead', null, h('tr', null, h('th', null, 'Cliente'), h('th', null, 'Contato'), h('th', null, 'Endereço'), h('th', { class: 'num' }, 'Última visita'), h('th', { class: 'num' }, 'Visitas'), h('th', null, ''))),
          h('tbody', null, list.map((c) => h('tr', { class: c.active ? '' : 'inactive', onclick: () => navigate(`#/clients/${c.id}`), title: 'Abrir a página do cliente' },
            h('td', null, h('b', null, c.name)),
            h('td', { class: 'small' }, [c.contact_name, c.phone].filter(Boolean).join(' · ') || '—'),
            h('td', null, h('div', { class: 'row' }, locBadge(c), h('span', { class: 'small muted ellipsis' }, c.address || '—'))),
            h('td', { class: 'num small' }, c.last_visit ? fmtDate(c.last_visit) : '—'),
            h('td', { class: 'num' }, c.appointments_count),
            h('td', { class: 'num' }, h('button', { class: 'btn ghost sm', 'data-write': 'agendamento', onclick: (e) => {
              e.stopPropagation();
              openAppointment({ preset: { client_id: c.id } }, () => navigate('#/schedule'));
            } }, icon('plus'), 'Agendar'))))))));
  }

  const el = h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' }, h('h1', null, 'Clientes'), h('p', { class: 'sub' }, 'Clique num cliente para ver visitas, veículos, equipamentos, scripts e custos. O endereço do cliente vira o local padrão das visitas.')),
      h('input', { class: 'input', type: 'search', placeholder: 'Buscar cliente…', style: { width: '200px' },
        oninput: debounce((e) => { q = e.target.value.trim().toLowerCase(); render(); }, 120) }),
      h('button', { class: 'btn orange', 'data-write': 'agendamento', onclick: () => clientForm(null, reload) }, icon('plus'), 'Novo cliente')),
    body);
  render();
  return { el, refresh: reload }; // refresh: tempo real recarrega os dados sem perder filtros
}
