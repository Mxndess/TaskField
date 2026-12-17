// Agendamentos de técnicos: agenda semanal por técnico (arrastar para remarcar), lista, fechamento mensal
// e o formulário da visita com sugestão do técnico mais próximo e custo por km.
import { api } from '../api.js';
import { h, fill, icon, openModal, confirmDialog, toast, toastError, fmtDate, fmtRelative, todayISO } from '../dom.js';
import { canEdit, canDeleteOwned, hasFullContent as isAdmin, canSeeMoney } from '../app.js';
import { addressField, createMap, dot, loadLeaflet, routeLink } from '../map.js';
import { techForm, clientForm, KIND } from './people.js';
import { plateEditor } from '../plates.js';

/** Nomes dos tipos de serviço (todos, inclusive inativos). Preenchido por loadServiceTypes(). */
export const TYPES = { installation: 'Instalação', maintenance: 'Manutenção', removal: 'Retirada', swap: 'Troca de equipamento' };
/** Tipos ativos, na ordem: [{ key, name }]. */
export let ACTIVE_TYPES = Object.entries(TYPES).map(([key, name]) => ({ key, name }));
const COLORED = ['installation', 'maintenance', 'removal', 'swap'];
/** Classe de cor da visita: os 4 padrões têm cor própria; os demais usam a cor de "outros". */
export const typeClass = (k) => `t-${COLORED.includes(k) ? k : 'other'}`;

export async function loadServiceTypes() {
  const { types } = await api.get('/api/service-types');
  for (const k of Object.keys(TYPES)) delete TYPES[k];
  types.forEach((t) => { TYPES[t.key] = t.name; });
  ACTIVE_TYPES = types.filter((t) => t.active).map((t) => ({ key: t.key, name: t.name, builtin: !!t.builtin }));
  return types;
}

/** Cria um tipo de serviço novo (pede o nome). Retorna o tipo criado ou null. */
export function newServiceTypeDialog() {
  return new Promise((resolve) => {
    let created = null;
    const input = h('input', { class: 'input', placeholder: 'Ex.: Vídeo telemetria', maxlength: 60 });
    const err = h('div', { class: 'form-error' });
    const ok = h('button', { class: 'btn', onclick: submit }, 'Adicionar');
    const m = openModal({
      title: 'Novo tipo de serviço',
      body: h('div', { class: 'stack' }, h('label', { class: 'field' }, h('span', null, 'Nome do serviço'), input),
        h('small', { class: 'faint' }, 'Fica disponível para todos os técnicos e visitas. O preço é definido no cadastro de cada técnico.'), err),
      footer: [h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'), ok],
      onClose: () => resolve(created),
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    async function submit() {
      err.textContent = '';
      if (!input.value.trim()) { err.textContent = 'Digite o nome.'; return; }
      ok.disabled = true;
      try {
        const r = await api.post('/api/service-types', { name: input.value });
        await loadServiceTypes();
        created = r.type;
        toast(r.existed ? `"${r.type.name}" já existia e foi reativado.` : `Serviço "${r.type.name}" adicionado.`);
        m.close();
      } catch (e) { err.textContent = e.message; } finally { ok.disabled = false; }
    }
  });
}
export const STATUS = {
  scheduled: { label: 'Agendado', cls: '' },
  confirmed: { label: 'Confirmado', cls: 'cyan' },
  done: { label: 'Concluído', cls: 'green' },
  canceled: { label: 'Cancelado', cls: 'red' },
};
export const UNITS = { vehicle: 'por veículo', visit: 'por visita' };
const statusBadge = (s) => h('span', { class: `badge ${STATUS[s]?.cls || ''}` }, STATUS[s]?.label || s);

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
/** Valor em R$. Para quem não é do Agendamento nem administrador, os valores ficam ocultos ("******"). */
export const MONEY_MASK = '******';
export const fmtMoney = (v) => (!canSeeMoney() ? MONEY_MASK : v == null || v === '' ? '—' : money.format(Number(v)));
const fmtKm = (km, source) => (km == null ? '—' : `${String(km).replace('.', ',')} km${source === 'straight' ? ' (linha reta)' : source === 'manual' ? ' (manual)' : ''}`);
const fmtMin = (m) => (m == null ? null : m < 60 ? `~${m} min de carro` : `~${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')} de carro`);
const timeRange = (a) => (a.start_time ? `${a.start_time}${a.end_time ? `–${a.end_time}` : ''}` : 'Dia todo');
const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

const isoOf = (d) => d.toLocaleDateString('sv-SE');
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoOf(d); };
const mondayOf = (iso) => { const d = new Date(iso + 'T12:00:00'); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return isoOf(d); };

// Estado mantido entre visitas à página.
const ui = { week: mondayOf(todayISO()), tab: 'agenda', month: todayISO().slice(0, 7), status: '', technician: '' };

// ---------------------------------------------------------------------------
// Sugestão de técnicos (lista + mapa)
// ---------------------------------------------------------------------------

/**
 * Lista os técnicos ativos ordenados pela distância até o ponto, com custo e agenda do dia.
 * Se map/L forem passados, desenha neles; senão cria um mapa próprio.
 */
export async function candidatesPanel({ lat, lng, date, start, end, exclude, roundTrip = true, map, L, onPick, selectedId, services }) {
  const qs = new URLSearchParams({ lat, lng, round_trip: roundTrip ? '1' : '0' });
  const type = services?.length ? services[0].key : null;
  if (services?.length) qs.set('services', services.map((x) => `${x.key}:${x.qty}`).join(','));
  if (date) qs.set('date', date);
  if (start) qs.set('start', start);
  if (end) qs.set('end', end);
  if (exclude) qs.set('exclude', exclude);
  let data;
  try { data = await api.get(`/api/schedule/candidates?${qs}`); } catch (e) { return h('p', { class: 'form-error' }, e.message); }

  const ownMap = !map;
  const mapEl = ownMap ? h('div', { class: 'map-box medium' }) : null;
  const layers = [];
  const markers = new Map();

  const draw = async () => {
    try {
      L = L || await loadLeaflet();
      if (ownMap) map = await createMap(mapEl);
      layers.forEach((x) => x.remove());
      const target = dot(L, lat, lng, 'client', 'Local do serviço').addTo(map);
      layers.push(target);
      const pts = [[lat, lng]];
      data.candidates.forEach((c, i) => {
        const m = dot(L, c.lat, c.lng, c.id === selectedId ? 'selected' : c.kind, `${i + 1}. ${c.name} · ${fmtKm(c.km, c.source)}`).addTo(map);
        layers.push(m);
        markers.set(c.id, m);
        if (i < 5) pts.push([c.lat, c.lng]);
      });
      if (data.candidates[0]) {
        const best = data.candidates[0];
        layers.push(L.polyline([[best.lat, best.lng], [lat, lng]], { color: '#2DD4BF', weight: 2, dashArray: '6 6', opacity: 0.8 }).addTo(map));
      }
      const fit = () => map.fitBounds(L.latLngBounds(pts).pad(0.25), { maxZoom: 12 });
      fit();
      // O painel pode ainda não estar na tela (tamanho zero): reenquadra depois que ele aparece.
      if (ownMap) setTimeout(() => { map.invalidateSize(); fit(); }, 120);
    } catch (e) { toastError(e); }
  };

  const row = (c, i) => h('div', { class: `cand${c.conflict || c.blocked?.length ? ' conflict' : ''}${c.blocked?.length ? ' blocked' : ''}${c.id === selectedId ? ' selected' : ''}`,
    onmouseenter: () => markers.get(c.id)?.openTooltip(), onmouseleave: () => markers.get(c.id)?.closeTooltip() },
    h('span', { class: 'cand-rank' }, i + 1),
    h('div', { class: 'grow' },
      h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } }, h('b', null, c.name), h('span', { class: `badge ${KIND[c.kind]?.cls || ''}` }, KIND[c.kind]?.label)),
      h('div', { class: 'small muted' }, [fmtKm(c.km, c.source), fmtMin(c.minutes), !canSeeMoney() ? null : c.kind === 'own' && !c.price_per_km ? 'sem custo por km' : `${fmtMoney(c.price_per_km)}/km`, c.phone].filter(Boolean).join(' · ')),
      c.blocked?.length > 0 && h('div', { class: 'small warn-text' }, icon('lock'), ` Indisponível: ${c.blocked.join('; ')}`),
      c.kind !== 'own' && c.missing_services?.length > 0 && c.service_cost != null && h('div', { class: 'small warn-text' }, icon('alert'), ` Sem preço na tabela: ${c.missing_services.join(', ')}`),
      c.busy.length > 0 && h('div', { class: `small ${c.conflict ? 'warn-text' : 'faint'}` },
        c.conflict ? icon('alert') : icon('clock'),
        ` ${c.conflict ? 'Conflito de horário' : 'Já tem visita nesse dia'}: `,
        c.busy.map((b) => `${timeRange(b)} ${b.client_name || ''}`).join('; '))),
    h('div', { class: 'cand-cost' },
      h('b', null, c.cost == null && canSeeMoney() ? '—' : fmtMoney(c.cost)),
      !canSeeMoney() ? h('small', { class: 'faint' }, 'valores restritos') : type
        ? h('small', { class: 'faint' }, c.service_cost != null ? `serviço ${fmtMoney(c.service_cost)} + desloc. ${fmtMoney(c.travel_cost)}`
          : c.kind === 'own' ? `desloc. ${fmtMoney(c.travel_cost)}` : h('span', { class: 'warn-text' }, 'sem preço p/ esses serviços'))
        : h('small', { class: 'faint' }, `deslocamento, ${data.round_trip ? 'ida e volta' : 'só ida'}`)),
    onPick && (!c.blocked?.length || isAdmin()) && h('button', { type: 'button', class: `btn sm ${c.id === selectedId ? '' : 'ghost'}`, onclick: () => onPick(c) },
      c.id === selectedId ? 'Escolhido' : c.blocked?.length ? 'Escolher mesmo assim' : 'Escolher'));

  const el = h('div', { class: 'stack', style: { gap: '10px' } },
    mapEl,
    data.candidates.length
      ? h('div', { class: 'cand-list' }, data.candidates.map(row))
      : h('p', { class: 'muted small' }, 'Nenhum técnico ativo com endereço localizado. Cadastre o endereço base em Técnicos.'),
    data.without_location.length > 0 && h('p', { class: 'faint small' },
      `Sem localização (fora da lista): ${data.without_location.map((t) => t.name).join(', ')}.`),
    data.candidates.some((c) => c.source === 'straight') && h('p', { class: 'faint small' },
      'Algumas distâncias estão em linha reta porque o serviço de rotas não respondeu. A distância real por estrada costuma ser maior.'));
  setTimeout(draw, 0);
  return el;
}

// ---------------------------------------------------------------------------
// Formulário da visita
// ---------------------------------------------------------------------------

/** Abre o agendamento (id) ou um novo (preset: { client_id, technician_id, date }). */
export async function openAppointment({ id = null, preset = {} } = {}, onSaved) {
  let a;
  let techs;
  let clients;
  let catalog;
  try {
    [a, { technicians: techs }, { clients }, catalog] = await Promise.all([
      id ? api.get(`/api/appointments/${id}`).then((r) => r.appointment) : null,
      api.get('/api/technicians'), api.get('/api/clients'), api.get('/api/firmware/catalog'), loadServiceTypes(),
    ]);
  } catch (e) { toastError(e); return; }
  const editable = canEdit('agendamento');
  const money = canSeeMoney();
  const cur = a || { type: 'installation', status: 'scheduled', date: preset.date || todayISO(), start_time: '', end_time: '', vehicles: '', vehicles_count: 1,
    client_id: preset.client_id || null, technician_id: preset.technician_id || null, round_trip: 1, notes: '' };

  // ----- campos -----
  const sel = (options, value, attrs = {}) => h('select', { class: 'input', ...attrs }, options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value ?? '') }, l)));
  const inp = (value, attrs = {}) => h('input', { class: 'input', value: value ?? '', autocomplete: 'off', ...attrs });
  const field = (label, input, hint) => h('label', { class: 'field' }, h('span', null, label), input, hint && h('small', { class: 'faint' }, hint));

  const status = sel(Object.entries(STATUS).map(([k, v]) => [k, v.label]), cur.status);
  const clientOpts = () => [['', 'Selecione o cliente…'], ...clients.filter((c) => c.active || c.id === cur.client_id).map((c) => [c.id, c.name])];
  const client = sel(clientOpts(), cur.client_id, { onchange: () => onClientChange() });
  const date = inp(cur.date, { type: 'date', required: true });
  const start = inp(cur.start_time, { type: 'time' });
  const end = inp(cur.end_time, { type: 'time' });
  // Placas: uma por vez, com as já atendidas do cliente como sugestão. A quantidade acompanha enquanto não for mexida à mão.
  const vehicles = plateEditor({ value: cur.vehicles, editable,
    onChange: (list) => { if (list.length && !countTouched) { count.value = list.length; count.dispatchEvent(new Event('input')); countTouched = false; } } });
  vehicles.setClient(cur.client_id);
  let countTouched = !!a && Number(cur.vehicles_count) !== (cur.vehicles ? vehicles.plates().length : 0);
  const count = inp(cur.vehicles_count ?? 1, { type: 'number', min: '0', step: '1', oninput: () => { countTouched = true; } });
  const notes = h('textarea', { class: 'input', rows: 3, value: cur.notes || '', placeholder: 'O que precisa ser feito, acesso ao local, contato no dia…' });
  const addr = addressField({ address: cur.address, lat: cur.lat, lng: cur.lng, label: 'Local da visita', onChange: () => { onLocationChange(); } });

  // Firmware
  const model = sel([['', 'Nenhum'], ...catalog.models.map((m) => [m.id, m.name])], cur.model_id, { onchange: () => fillVersions() });
  const version = h('select', { class: 'input' });
  const registerFw = h('input', { type: 'checkbox', checked: true });
  const registerRow = h('label', { class: 'check small' }, registerFw, 'Ao concluir, registrar em Firmware → Atualizações em campo');
  function fillVersions(selected = null) {
    const m = catalog.models.find((x) => String(x.id) === model.value);
    const list = m ? [...m.versions].sort((x, y) => y.version.localeCompare(x.version, undefined, { numeric: true })) : [];
    fill(version, h('option', { value: '' }, m ? 'Versão não definida' : '—'),
      list.map((v) => h('option', { value: v.id, selected: v.id === selected }, `${v.version}${v.is_current ? ' (atual)' : ''}`)));
    version.disabled = !m || !editable;
    updateRegisterRow();
  }
  const updateRegisterRow = () => {
    registerRow.classList.toggle('hidden', !version.value || !!cur.firmware_update_id);
  };
  version.addEventListener('change', updateRegisterRow);

  // Técnico e custo
  const techOpts = () => [['', 'Sem técnico definido'], ...techs.filter((t) => t.active || t.id === cur.technician_id)
    .map((t) => [t.id, `${t.name} · ${t.kind === 'own' ? 'próprio' : fmtMoney(t.price_per_km) + '/km'}${t.lat == null ? ' · sem local' : ''}`])];
  const tech = sel(techOpts(), cur.technician_id, { onchange: () => onTechChange() });
  const ppk = inp(cur.price_per_km ?? '', { type: 'number', min: '0', step: '0.01', oninput: () => updateEstimate() });
  if (!money) Object.assign(ppk, { type: 'text', value: '', placeholder: MONEY_MASK });
  const dist = inp(cur.distance_km ?? '', { type: 'number', min: '0', step: '0.1', oninput: () => { distDirty = true; distSource = 'manual'; distMinutes = null; updateEstimate(); } });
  let distMinutes = null;
  let distDirty = false;
  let distSource = cur.distance_source || null;
  const roundTrip = h('input', { type: 'checkbox', checked: cur.round_trip !== 0, onchange: () => updateEstimate() });
  const finalCost = inp(cur.final_cost ?? '', { type: 'number', min: '0', step: '0.01', placeholder: 'Valor combinado/pago' });
  if (!money) Object.assign(finalCost, { type: 'text', value: '', placeholder: MONEY_MASK });
  const breakdownEl = h('div', { class: 'cost-breakdown small' });

  // ----- Serviços da visita (uma ou mais linhas) -----
  const linesBox = h('div', { class: 'svc-lines' });
  const lines = [];
  const curTech = () => techs.find((x) => String(x.id) === tech.value);
  const lineQty = (l) => (l.unit.value === 'visit' ? 1 : (Number(l.qty.value) || 0));
  const lineCost = (l) => (l.price.value === '' ? null : Number(l.price.value) * lineQty(l));
  // Nomes gravados nas linhas (para serviços que foram desativados ou excluídos depois).
  const savedNames = Object.fromEntries((cur.services || []).map((l) => [l.service_key, l.name]));
  const typeOptions = (selected) => {
    const opts = ACTIVE_TYPES.map((t) => [t.key, t.name]);
    if (selected && !opts.some(([k]) => k === selected)) opts.push([selected, TYPES[selected] || savedNames[selected] || selected]);
    return [...opts.map(([k, n]) => h('option', { value: k, selected: k === selected }, n)), editable && h('option', { value: '__new' }, '+ Novo tipo de serviço…')];
  };
  /** Valor da tabela do técnico atual para a linha (ou vazio). */
  function priceLine(l) {
    const item = curTech()?.service_prices?.[l.key.value];
    l.price.value = item ? item.price : '';
    l.unit.value = item ? item.unit : 'vehicle';
    if (!l.qtyTouched) l.qty.value = l.unit.value === 'visit' ? 1 : (Number(count.value) || 1);
  }
  function addLine(data = {}) {
    const l = { qtyTouched: data.quantity != null && data.quantity !== (Number(cur.vehicles_count) || 1) };
    l.key = h('select', { class: 'input', 'aria-label': 'Serviço' }, typeOptions(data.service_key || ACTIVE_TYPES[0]?.key));
    l.prevKey = l.key.value;
    l.qty = inp(data.quantity ?? (Number(count.value) || 1), { type: 'number', min: '0', step: '1', 'aria-label': 'Quantidade', oninput: () => { l.qtyTouched = true; updateEstimate(); } });
    l.price = inp(data.unit_price ?? '', { type: 'number', min: '0', step: '0.01', placeholder: 'sem preço', 'aria-label': 'Valor unitário', oninput: () => updateEstimate() });
    if (!money) Object.assign(l.price, { type: 'text', value: '', placeholder: MONEY_MASK });
    l.unit = sel(Object.entries(UNITS), data.unit || 'vehicle', { 'aria-label': 'Cobrança', onchange: () => { l.qty.disabled = l.unit.value === 'visit'; if (l.unit.value === 'visit') l.qty.value = 1; updateEstimate(); } });
    l.qty.disabled = l.unit.value === 'visit';
    l.subtotal = h('span', { class: 'svc-subtotal' });
    l.hint = h('small', { class: 'warn-text svc-hint' });
    const remove = h('button', { type: 'button', class: 'icon-btn', title: 'Remover serviço', 'aria-label': 'Remover serviço', onclick: () => {
      if (lines.length === 1) { toastError(new Error('A visita precisa de pelo menos um serviço.')); return; }
      lines.splice(lines.indexOf(l), 1); l.el.remove(); updateEstimate();
    } }, icon('close'));
    l.key.addEventListener('change', async () => {
      if (l.key.value === '__new') {
        const t = await newServiceTypeDialog();
        lines.forEach((x) => { const v = x === l ? (t?.key || l.prevKey) : x.key.value; fill(x.key, typeOptions(v)); });
        if (!t) { updateEstimate(); return; }
      }
      l.prevKey = l.key.value;
      priceLine(l);
      updateEstimate();
    });
    l.el = h('div', { class: 'svc-line' }, l.key, l.qty, l.price, l.unit, l.subtotal, remove, l.hint);
    lines.push(l);
    linesBox.append(l.el);
    if (data.unit_price === undefined) priceLine(l);
    return l;
  }
  const addLineBtn = h('button', { type: 'button', class: 'btn ghost sm', 'data-write': 'agendamento', onclick: () => { addLine({ service_key: ACTIVE_TYPES.find((t) => !lines.some((l) => l.key.value === t.key))?.key }); updateEstimate(); } },
    icon('plus'), 'Adicionar serviço');
  (cur.services?.length ? cur.services : [{ service_key: 'installation', quantity: Number(cur.vehicles_count) || 1 }]).forEach((d) => addLine(d));
  // Ao mudar a quantidade de veículos, acompanha nas linhas "por veículo" que não foram alteradas à mão.
  count.addEventListener('input', () => { lines.forEach((l) => { if (!l.qtyTouched && l.unit.value === 'vehicle') l.qty.value = Number(count.value) || 1; }); updateEstimate(); });
  const paid = h('input', { type: 'checkbox', checked: !!cur.paid_at, onchange: () => updatePaidHint() });
  const paidHint = h('small', { class: 'warn-text hidden' });
  /** Pago sem estar concluída: entra no fechamento, mas avisa. */
  function updatePaidHint() {
    const show = paid.checked && status.value !== 'done';
    paidHint.classList.toggle('hidden', !show);
    paidHint.textContent = show ? `A visita está como "${STATUS[status.value].label}". Ela já entra no fechamento como paga; lembre de marcar "Concluído" quando o serviço for feito.` : '';
  }
  status.addEventListener('change', updatePaidHint);
  setTimeout(updatePaidHint);
  const estimateEl = h('b', { class: 'est-value' });
  const distInfo = h('small', { class: 'faint' });
  const routeEl = h('div');

  function updateEstimate() {
    const travel = dist.value !== '' && ppk.value !== '' ? Number(dist.value) * (roundTrip.checked ? 2 : 1) * Number(ppk.value) : null;
    const t = curTech();
    let service = null;
    for (const l of lines) {
      const c = lineCost(l);
      if (c != null) service = (service || 0) + c;
      l.subtotal.textContent = c == null ? '—' : fmtMoney(c);
      const item = t?.service_prices?.[l.key.value];
      l.hint.textContent = !money || !t || l.price.value !== '' || t.kind === 'own' ? ''
        : item ? '' : `${t.name} não tem preço para ${TYPES[l.key.value] || 'este serviço'}: informe o valor combinado.`;
      const diff = item && l.price.value !== '' && (Number(l.price.value) !== item.price || l.unit.value !== item.unit);
      l.el.classList.toggle('custom-price', !!diff);
      l.price.title = diff ? `Ajustado nesta visita. Tabela de ${t.name}: ${fmtMoney(item.price)} ${UNITS[item.unit]}` : '';
    }
    estimateEl.textContent = money && travel == null && service == null ? '—' : fmtMoney((travel || 0) + (service || 0));
    fill(breakdownEl,
      lines.map((l) => h('div', { class: 'row' }, h('span', { class: 'grow muted' },
        `${TYPES[l.key.value] || l.key.value}${l.unit.value === 'vehicle' ? ` × ${lineQty(l)}` : ' (por visita)'}`), h('span', null, fmtMoney(lineCost(l))))),
      h('div', { class: 'row' }, h('span', { class: 'grow muted' }, `Deslocamento (${dist.value === '' ? '?' : String(dist.value).replace('.', ',')} km${roundTrip.checked ? ' × 2' : ''})`), h('span', null, fmtMoney(travel))));
    distInfo.textContent = dist.value === '' ? 'Calculada automaticamente quando técnico e local estão localizados.'
      : distSource === 'road' ? `Por estrada, do endereço base do técnico até o local (só ida)${distMinutes != null ? ` · ${fmtMin(distMinutes)}` : ''}.`
        : distSource === 'straight' ? 'Em linha reta (o serviço de rotas não respondeu).' : 'Informada manualmente.';
    const p2 = addr.get();
    const url = routeLink(t?.lat != null ? t : null, p2.lat != null ? p2 : null);
    fill(routeEl, url && h('a', { href: url, target: '_blank', rel: 'noopener', class: 'small' }, icon('right'), t?.lat != null ? 'Ver rota no Google Maps' : 'Ver local no Google Maps'));
  }

  async function refreshDistance() {
    const t = techs.find((x) => String(x.id) === tech.value);
    const p = addr.get();
    if (!t || t.lat == null || p.lat == null) { dist.value = ''; distSource = null; distMinutes = null; distDirty = false; updateEstimate(); return; }
    try {
      const r = await api.get(`/api/geo/distance?from=${t.lat},${t.lng}&to=${p.lat},${p.lng}`);
      dist.value = r.km; distSource = r.source; distDirty = false; distMinutes = r.minutes ?? null;
    } catch { /* o servidor recalcula ao salvar */ }
    updateEstimate();
  }

  function onTechChange() {
    const t = curTech();
    ppk.value = t ? t.price_per_km : '';
    lines.forEach(priceLine);
    updateEstimate();
    refreshDistance();
  }
  function onClientChange() {
    const c = clients.find((x) => String(x.id) === client.value);
    vehicles.setClient(client.value || null);
    if (c) { addr.set({ address: c.address, lat: c.lat, lng: c.lng }); onLocationChange(); }
  }
  function onLocationChange() {
    suggestBox.replaceChildren();
    refreshDistance();
  }

  // Sugestão de técnicos
  const suggestBox = h('div');
  const suggestBtn = h('button', { type: 'button', class: 'btn ghost sm', 'data-write': 'agendamento', onclick: () => suggest() }, icon('search'), 'Sugerir técnicos pela distância');
  async function suggest() {
    const p = addr.get();
    if (p.lat == null) { toastError(new Error('Localize o endereço da visita primeiro (botão "Localizar").')); return; }
    fill(suggestBox, h('div', { class: 'spinner' }));
    fill(suggestBox, await candidatesPanel({
      lat: p.lat, lng: p.lng, date: date.value, start: start.value, end: end.value, exclude: a?.id, roundTrip: roundTrip.checked,
      selectedId: Number(tech.value) || null, services: lines.map((l) => ({ key: l.key.value, qty: lineQty(l) })),
      onPick: (c) => {
        tech.value = String(c.id);
        ppk.value = c.price_per_km;
        lines.forEach(priceLine);
        dist.value = c.km; distSource = c.source; distDirty = false; distMinutes = c.minutes ?? null;
        updateEstimate();
        toast(`${c.name} escolhido.${c.conflict ? ' Atenção: conflito de horário.' : ''}`, c.conflict ? 'error' : 'ok');
        suggest();
      },
    }));
  }

  // ----- montagem -----
  const err = h('div', { class: 'form-error' });
  const saveBtn = h('button', { class: 'btn', type: 'submit' }, a ? 'Salvar' : 'Agendar');
  const overrideEl = a?.block_override_by ? h('div', { class: 'alert-box' }, icon('lock'),
    `Agendada apesar da indisponibilidade do técnico, liberada por ${a.block_override_by_name || 'um administrador'} em ${fmtRelative(a.block_override_at)}.`) : null;
  const conflictsEl = a?.conflicts?.length ? h('div', { class: 'alert-box' }, icon('alert'),
    `Conflito de horário com: ${a.conflicts.map((c) => `#${c.id} ${timeRange(c)} ${c.client_name || ''}`).join('; ')}`) : null;

  const section = (title, ...children) => h('div', { class: 'appt-section' }, h('h4', null, title), ...children);
  const overdueEl = a?.overdue ? h('div', { class: 'alert-box' }, icon('clock'),
    'Sem baixa: o horário desta visita já passou. Confirme com o técnico e mude o status para "Concluído" ou "Cancelado" (ou remarque a data).') : null;
  const form = h('form', { class: 'appt-form', onsubmit: (e) => { e.preventDefault(); save(); } },
    overdueEl, overrideEl, conflictsEl,
    h('div', { class: 'appt-cols' },
      h('div', { class: 'stack' },
        section('Visita',
          h('div', { class: 'grid-2' }, field('Status', status), h('div')),
          h('div', { class: 'row', style: { alignItems: 'flex-end', gap: '8px' } },
            h('div', { class: 'grow' }, field('Cliente', client)),
            editable && h('button', { type: 'button', class: 'btn ghost sm', style: { marginBottom: '3px' }, onclick: () => clientForm(null, (c) => {
              if (!c) return;
              clients.push(c); fill(client, clientOpts().map(([v, l]) => h('option', { value: v, selected: v === c.id }, l))); onClientChange();
            }) }, icon('plus'), 'Novo')),
          addr.el,
          h('div', { class: 'grid-3' }, field('Data', date), field('Início', start), field('Fim', end))),
        section('Serviços',
          h('div', { class: 'svc-line head' }, h('span', null, 'Serviço'), h('span', null, 'Qtd.'), h('span', null, 'Valor (R$)'), h('span', null, 'Cobrança'), h('span', { class: 'svc-subtotal' }, 'Subtotal'), h('span')),
          linesBox, addLineBtn,
          h('small', { class: 'faint' }, 'Os valores vêm da tabela do técnico e podem ser ajustados só nesta visita.')),
        section('Veículos e equipamento',
          h('div', { class: 'grid-veh' }, h('div', { class: 'field' }, h('span', null, 'Placas'), vehicles.el), field('Qtd. veículos', count)),
          h('div', { class: 'grid-2' }, field('Modelo do equipamento', model), field('Versão de firmware', version)),
          registerRow,
          cur.firmware_update_id && h('p', { class: 'small', style: { color: 'var(--green)' } }, icon('check'), ' Atualização em campo registrada. ',
            h('a', { href: `#/firmware/${cur.model_id}`, onclick: () => m.close() }, 'Ver no firmware')),
          field('Observações', notes))),
      h('div', { class: 'stack' },
        section('Técnico',
          h('div', { class: 'row', style: { alignItems: 'flex-end', gap: '8px' } },
            h('div', { class: 'grow' }, field('Técnico responsável', tech)),
            editable && h('button', { type: 'button', class: 'btn ghost sm', style: { marginBottom: '3px' }, title: 'Cadastrar técnico', onclick: () => techForm(null, (t) => {
              if (!t) return;
              techs.push(t); fill(tech, techOpts().map(([v, l]) => h('option', { value: v, selected: v === t.id }, l))); onTechChange();
            }) }, icon('plus'))),
          suggestBtn, suggestBox),
        section('Custo',
          h('div', { class: 'grid-2' }, field('Distância (km, só ida)', dist), field('Valor por km (R$)', ppk)),
          distInfo,
          h('label', { class: 'check small' }, roundTrip, 'Cobrar ida e volta'),
          h('div', { class: 'est-box' }, h('span', { class: 'muted' }, 'Custo estimado'), estimateEl),
          breakdownEl,
          routeEl,
          h('div', { class: 'grid-2' }, field('Custo final (R$)', finalCost, 'Se vazio, vale o estimado.'),
            h('label', { class: 'check', style: { alignSelf: 'center', marginTop: '18px' } }, paid, cur.paid_at ? `Pago em ${fmtDate(cur.paid_at)}` : 'Pago')),
          paidHint))),
    err);

  const m = openModal({
    title: a ? `${a.services_label || TYPES[a.type]} · ${a.client_name || 'sem cliente'}` : 'Novo agendamento',
    wide: true, autofocus: false, body: form,
    footer: [
      a && canDeleteOwned(a.created_by, 'agendamento') && h('button', { class: 'btn danger', type: 'button', style: { marginRight: 'auto' }, onclick: del }, icon('trash'), 'Excluir'),
      a && h('span', { class: 'faint small', style: { marginRight: 'auto' } }, `Criado por ${a.created_by_name || '—'}`),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => m.close() }, editable ? 'Cancelar' : 'Fechar'),
      editable && saveBtn,
    ],
  });
  saveBtn.addEventListener('click', () => form.requestSubmit());

  fillVersions(cur.version_id);
  updateEstimate();
  if (!a && cur.technician_id) onTechChange(); // novo agendamento já com técnico: puxa preços e distância
  if (!editable) form.querySelectorAll('input, textarea, select, button').forEach((x) => { x.disabled = true; });
  if (!a && cur.client_id) onClientChange();

  async function save() {
    err.textContent = '';
    if (addr.isEditing()) { err.textContent = 'Confirme ou cancele o ajuste do local no mapa antes de salvar.'; return; }
    const p = addr.get();
    const body = {
      status: status.value, client_id: client.value || null, technician_id: tech.value || null,
      services: lines.map((l) => ({ key: l.key.value, quantity: lineQty(l), unit_price: l.price.value === '' ? null : l.price.value, unit: l.unit.value })),
      date: date.value, start_time: start.value || null, end_time: end.value || null,
      address: p.address, lat: p.lat, lng: p.lng, vehicles: vehicles.value(), vehicles_count: count.value,
      model_id: model.value || null, version_id: version.value || null, notes: notes.value,
      round_trip: roundTrip.checked, price_per_km: ppk.value === '' ? null : ppk.value,
      final_cost: finalCost.value === '' ? null : finalCost.value, paid: paid.checked, register_firmware: registerFw.checked,
    };
    if (distDirty) body.distance_km = dist.value === '' ? null : dist.value;
    saveBtn.disabled = true;
    try {
      const r = await saveWithBlockCheck((extra) => (a ? api.patch(`/api/appointments/${a.id}`, { ...body, ...extra }) : api.post('/api/appointments', { ...body, ...extra })));
      const saved = r.appointment;
      toast(a ? 'Agendamento atualizado.' : 'Visita agendada.');
      if (saved.conflicts?.length) toast(`Atenção: conflito de horário com ${saved.conflicts.length} visita(s) do mesmo técnico.`, 'error');
      if (saved.firmware_update_id && !cur.firmware_update_id) toast('Atualização em campo registrada no firmware.');
      m.close();
      onSaved?.(saved);
    } catch (ex) { err.textContent = ex.message; } finally { saveBtn.disabled = false; }
  }

  async function del() {
    if (!(await confirmDialog('Excluir este agendamento? Para manter o histórico, prefira mudar o status para "Cancelado".', { okText: 'Excluir' }))) return;
    try { await api.del(`/api/appointments/${a.id}`); toast('Agendamento excluído.'); m.close(); onSaved?.(null); } catch (e) { toastError(e); }
  }
}

// ---------------------------------------------------------------------------
// Indisponibilidade de técnicos
// ---------------------------------------------------------------------------

export const BLOCK_REASONS = { day_off: 'Folga', vacation: 'Férias', sick: 'Atestado / saúde', other_job: 'Outro serviço', other: 'Outro' };
const WEEKDAY_LABELS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

/** O bloqueio vale nessa data? (mesma regra do servidor) */
export function blockApplies(b, date) {
  if (date < b.start_date || (b.end_date && date > b.end_date)) return false;
  return !b.weekdays || b.weekdays.split(',').map(Number).includes(new Date(date + 'T12:00:00').getDay());
}

const blockPeriod = (b) => (b.weekdays
  ? `Toda semana (${b.weekdays.split(',').map((d) => WEEKDAY_LABELS[d]).join(', ')}), a partir de ${fmtDate(b.start_date)}${b.end_date ? ` até ${fmtDate(b.end_date)}` : ', sem data para acabar'}`
  : b.start_date === b.end_date ? fmtDate(b.start_date) : `${fmtDate(b.start_date)} a ${fmtDate(b.end_date)}`)
  + (b.start_time ? `, das ${b.start_time} às ${b.end_time}` : ', dia inteiro');

/** Detalhes de um bloqueio, com opção de remover. */
export function blockDetails(b, onChanged) {
  const m = openModal({
    title: `${b.technician_name}: indisponível`,
    body: h('div', { class: 'stack', style: { gap: '8px' } },
      h('div', { class: 'kv' }, h('span', { class: 'faint' }, 'Motivo'), h('span', null, BLOCK_REASONS[b.reason] || b.reason)),
      h('div', { class: 'kv' }, h('span', { class: 'faint' }, 'Quando'), h('span', null, blockPeriod(b))),
      b.notes && h('div', { class: 'kv' }, h('span', { class: 'faint' }, 'Observação'), h('span', null, b.notes)),
      h('div', { class: 'kv' }, h('span', { class: 'faint' }, 'Cadastrado por'), h('span', null, b.created_by_name || '—'))),
    footer: [
      canEdit('agendamento') && h('button', { class: 'btn danger', style: { marginRight: 'auto' }, onclick: async () => {
        if (!(await confirmDialog(`Remover a indisponibilidade de ${b.technician_name} (${blockPeriod(b)})? O técnico volta a poder ser agendado nesse período.`, { okText: 'Remover' }))) return;
        try { await api.del(`/api/technician-blocks/${b.id}`); toast('Indisponibilidade removida.'); m.close(); onChanged?.(); } catch (e) { toastError(e); }
      } }, icon('trash'), 'Remover'),
      h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Fechar'),
    ],
  });
}

/** Formulário de nova indisponibilidade. */
export function blockForm({ technicianId = null, date = null } = {}, techs, onSaved) {
  const field = (label, input, hint) => h('label', { class: 'field' }, h('span', null, label), input, hint && h('small', { class: 'faint' }, hint));
  const tech = h('select', { class: 'input', required: true },
    h('option', { value: '' }, 'Selecione o técnico…'),
    techs.filter((t) => t.active).map((t) => h('option', { value: t.id, selected: t.id === technicianId }, t.name)));
  const reason = h('select', { class: 'input' }, Object.entries(BLOCK_REASONS).map(([k, l]) => h('option', { value: k }, l)));
  let mode = 'period';
  const modeBtns = h('div', { class: 'seg' });
  const start = h('input', { class: 'input', type: 'date', value: date || todayISO(), required: true });
  const end = h('input', { class: 'input', type: 'date', value: date || todayISO() });
  const days = WEEKDAY_LABELS.map((l, i) => {
    const cb = h('input', { type: 'checkbox', value: i, checked: date ? new Date(date + 'T12:00:00').getDay() === i : false });
    return { cb, el: h('label', { class: 'chip-btn day-chip' }, cb, l) };
  });
  const daysEl = h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '6px' } }, days.map((d) => d.el));
  const allDay = h('input', { type: 'checkbox', checked: true, onchange: () => timeRow.classList.toggle('hidden', allDay.checked) });
  const t1 = h('input', { class: 'input', type: 'time', value: '13:00' });
  const t2 = h('input', { class: 'input', type: 'time', value: '18:00' });
  const timeRow = h('div', { class: 'grid-2 hidden' }, field('Das', t1), field('Até', t2));
  const notes = h('input', { class: 'input', placeholder: 'Opcional. Ex.: consulta médica, viagem, outro cliente' });
  const periodEl = h('div', { class: 'grid-2' });
  const err = h('div', { class: 'form-error' });

  const renderMode = () => {
    fill(modeBtns,
      h('button', { type: 'button', class: `btn sm ${mode === 'period' ? '' : 'ghost'}`, onclick: () => { mode = 'period'; renderMode(); } }, 'Data ou período'),
      h('button', { type: 'button', class: `btn sm ${mode === 'weekly' ? '' : 'ghost'}`, onclick: () => { mode = 'weekly'; renderMode(); } }, 'Toda semana'));
    end.required = mode === 'period';
    fill(periodEl,
      field(mode === 'period' ? 'De' : 'A partir de', start),
      field(mode === 'period' ? 'Até' : 'Até (opcional)', end, mode === 'weekly' ? 'Deixe em branco para valer sempre.' : null));
    if (mode === 'weekly' && end.value === start.value) end.value = '';
    if (mode === 'period' && !end.value) end.value = start.value;
    daysWrap.classList.toggle('hidden', mode !== 'weekly');
  };
  const daysWrap = h('div', { class: 'field hidden' }, h('span', null, 'Dias da semana'), daysEl);
  start.addEventListener('change', () => { if (mode === 'period' && (!end.value || end.value < start.value)) end.value = start.value; });

  const save = h('button', { class: 'btn', type: 'button', onclick: submit }, 'Bloquear agenda');
  const m = openModal({
    title: 'Indisponibilidade de técnico',
    body: h('div', { class: 'stack' },
      h('p', { class: 'muted small' }, 'Durante o bloqueio, ninguém consegue agendar visitas para o técnico. Só um administrador pode agendar mesmo assim, com confirmação, e isso fica registrado.'),
      h('div', { class: 'grid-2' }, field('Técnico', tech), field('Motivo', reason)),
      modeBtns, periodEl, daysWrap,
      h('label', { class: 'check' }, allDay, 'Dia inteiro'), timeRow,
      field('Observação', notes), err),
    footer: [h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'), save],
  });
  renderMode();

  async function submit() {
    err.textContent = '';
    const weekdays = mode === 'weekly' ? days.filter((d) => d.cb.checked).map((d) => Number(d.cb.value)) : [];
    if (!tech.value) { err.textContent = 'Escolha o técnico.'; return; }
    if (mode === 'weekly' && !weekdays.length) { err.textContent = 'Marque pelo menos um dia da semana.'; return; }
    save.disabled = true;
    try {
      const r = await api.post('/api/technician-blocks', {
        technician_id: tech.value, reason: reason.value, notes: notes.value, start_date: start.value,
        end_date: end.value || null, weekdays, start_time: allDay.checked ? null : t1.value, end_time: allDay.checked ? null : t2.value,
      });
      m.close();
      toast(`Agenda de ${r.block.technician_name} bloqueada: ${r.block.label}.`);
      if (r.conflicts.length) {
        openModal({
          title: 'Visitas já marcadas nesse período',
          body: h('div', { class: 'stack' },
            h('p', { class: 'muted' }, `${r.block.technician_name} já tinha ${r.conflicts.length} visita(s) que caem no bloqueio. Remarque ou troque o técnico:`),
            h('div', { class: 'cand-list' }, r.conflicts.map((c) => h('div', { class: 'cand' },
              icon('alert'), h('div', { class: 'grow' }, h('b', null, fmtDate(c.date)), ` · ${timeRange(c)} · ${c.client_name || 'sem cliente'}`),
              h('button', { class: 'btn ghost sm', onclick: () => openAppointment({ id: c.id }, onSaved) }, 'Abrir'))))),
        });
      }
      onSaved?.();
    } catch (e) { err.textContent = e.message; } finally { save.disabled = false; }
  }
}

/**
 * Salva um agendamento tratando o bloqueio por indisponibilidade: se o servidor recusar e o usuário
 * for administrador, pergunta se quer agendar mesmo assim e reenvia com force_block.
 */
export async function saveWithBlockCheck(send) {
  try {
    return await send({});
  } catch (e) {
    if (e.data?.code !== 'technician_blocked' || !e.data.can_force) throw e;
    const ok = await confirmDialog(`${e.message} Como administrador, você pode agendar mesmo assim. Isso fica registrado na visita. Continuar?`, { okText: 'Agendar mesmo assim' });
    if (!ok) { const c = new Error('Agendamento não salvo: técnico indisponível.'); c.cancelled = true; throw c; }
    return send({ force_block: true });
  }
}

// ---------------------------------------------------------------------------
// Página
// ---------------------------------------------------------------------------

export async function renderSchedule() {
  await loadServiceTypes();
  let techs = (await api.get('/api/technicians')).technicians;
  const tabsEl = h('div', { class: 'tabs' });
  const contentEl = h('div');

  const reload = () => render();

  function chip(a) {
    const el = h('div', {
      class: `appt-chip ${typeClass(a.type)} s-${a.status}${a.conflicts.length ? ' conflict' : ''}${a.overdue ? ' overdue' : ''}`,
      draggable: canEdit('agendamento') ? 'true' : null, tabindex: '0', role: 'button',
      title: `${a.services_label} · ${STATUS[a.status]?.label || a.status}${a.overdue ? ' · SEM BAIXA: o horário já passou, marque Concluído ou Cancelado' : ''}${a.conflicts.length ? ' · CONFLITO DE HORÁRIO' : ''}\n${a.address || ''}`,
      onclick: () => openAppointment({ id: a.id }, reload),
      onkeydown: (e) => { if (e.key === 'Enter') openAppointment({ id: a.id }, reload); },
      ondragstart: (e) => { e.dataTransfer.setData('text/appt', String(a.id)); e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); },
      ondragend: () => el.classList.remove('dragging'),
    },
    a.overdue && h('div', null, h('span', { class: 'overdue-tag' }, 'sem baixa')),
    h('div', { class: 'row', style: { gap: '4px' } }, h('span', { class: 'chip-time' }, timeRange(a)), a.conflicts.length > 0 && icon('alert', 'warn')),
    h('div', { class: 'chip-client' }, a.client_name || 'Sem cliente'),
    h('div', { class: 'chip-meta' }, a.services_label, a.vehicles_count > 1 ? ` · ${a.vehicles_count} veíc.` : ''));
    return el;
  }

  async function agendaView() {
    const from = ui.week;
    const to = addDays(from, 6);
    const [{ appointments }, { blocks }, { appointments: pending }] = await Promise.all([
      api.get(`/api/appointments?from=${from}&to=${to}`), api.get(`/api/technician-blocks?from=${from}&to=${to}`),
      api.get('/api/appointments?pending=1')]);
    const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
    const today = todayISO();
    const shownTechs = techs.filter((t) => t.active || appointments.some((a) => a.technician_id === t.id));
    const rows = [...shownTechs.map((t) => ({ id: t.id, t })), { id: null, t: null }];
    const visible = appointments.filter((a) => a.status !== 'canceled' || ui.showCanceled);
    const cost = appointments.filter((a) => a.status !== 'canceled').reduce((s, a) => s + (a.final_cost ?? a.estimated_cost ?? 0), 0);
    const conflicts = appointments.filter((a) => a.conflicts.length).length;

    const cell = (row, day) => {
      const items = visible.filter((a) => (a.technician_id ?? null) === row.id && a.date === day);
      const dayBlocks = row.id ? blocks.filter((b) => b.technician_id === row.id && blockApplies(b, day)) : [];
      const fullDay = dayBlocks.some((b) => !b.start_time);
      const el = h('div', { class: `sched-cell${day === today ? ' today' : ''}${fullDay ? ' blocked' : dayBlocks.length ? ' part-blocked' : ''}`,
        ondragover: (e) => { if (canEdit('agendamento')) { e.preventDefault(); el.classList.add('over'); } },
        ondragleave: () => el.classList.remove('over'),
        ondrop: async (e) => {
          e.preventDefault();
          el.classList.remove('over');
          const id = Number(e.dataTransfer.getData('text/appt'));
          const a = appointments.find((x) => x.id === id);
          if (!a || ((a.technician_id ?? null) === row.id && a.date === day)) return;
          try {
            const r = await saveWithBlockCheck((extra) => api.patch(`/api/appointments/${id}`, { technician_id: row.id, date: day, ...extra }));
            const s = r.appointment;
            toast(`Remarcado para ${fmtDate(day)}${row.t ? ` com ${row.t.name}` : ''}.${s.estimated_cost != null ? ` Custo estimado: ${fmtMoney(s.estimated_cost)}.` : ''}`);
            if (s.conflicts.length) toast('Atenção: conflito de horário nesse dia.', 'error');
            render();
          } catch (ex) { toastError(ex); }
        },
      }, dayBlocks.map((b) => h('button', { class: 'block-tag', title: `${b.label} · clique para ver ou remover`, onclick: () => blockDetails(b, render) },
        icon('lock'), h('span', null, b.start_time ? `${b.start_time}–${b.end_time} ${BLOCK_REASONS[b.reason]}` : BLOCK_REASONS[b.reason]))),
      items.map(chip),
      canEdit('agendamento') && h('button', { class: 'cell-add', 'aria-label': 'Agendar aqui', title: 'Agendar aqui',
        onclick: () => openAppointment({ preset: { technician_id: row.id, date: day } }, reload) }, icon('plus')));
      return el;
    };

    return h('div', { class: 'stack' },
      h('div', { class: 'sched-toolbar' },
        h('button', { class: 'icon-btn', 'aria-label': 'Semana anterior', onclick: () => { ui.week = addDays(ui.week, -7); render(); } }, icon('left')),
        h('button', { class: 'btn ghost sm', onclick: () => { ui.week = mondayOf(todayISO()); render(); } }, 'Hoje'),
        h('button', { class: 'icon-btn', 'aria-label': 'Próxima semana', onclick: () => { ui.week = addDays(ui.week, 7); render(); } }, icon('right')),
        h('h3', { class: 'grow' }, `${fmtDate(from)} – ${fmtDate(to)}`),
        h('span', { class: 'small muted' }, `${appointments.filter((a) => a.status !== 'canceled').length} visita(s) · ${fmtMoney(cost)} estimado`),
        conflicts > 0 && h('span', { class: 'badge red' }, icon('alert'), ` ${conflicts} com conflito`),
        pending.length > 0 && h('button', { class: 'badge red badge-btn', title: 'Visitas com horário já passado que ainda não foram marcadas como Concluído ou Cancelado',
          onclick: () => { ui.tab = 'list'; ui.status = 'pending'; render(); } }, icon('clock'), ` ${pending.length} sem baixa`),
        h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: !!ui.showCanceled, onchange: (e) => { ui.showCanceled = e.target.checked; render(); } }), 'Mostrar cancelados'),
        h('button', { class: 'btn ghost sm', 'data-write': 'agendamento', onclick: () => blockForm({}, techs, render) }, icon('lock'), 'Indisponibilidade')),
      !techs.length && h('div', { class: 'alert-box info' }, icon('user'), 'Cadastre os técnicos (com endereço base e valor por km) para usar a agenda e a sugestão por distância. ',
        h('a', { href: '#/technicians' }, 'Ir para Técnicos')),
      h('div', { class: 'sched-scroll' },
        h('div', { class: 'sched-grid' },
          h('div', { class: 'sched-head corner' }, 'Técnico'),
          days.map((d) => {
            const dt = new Date(d + 'T12:00:00');
            return h('div', { class: `sched-head${d === today ? ' today' : ''}` }, h('small', null, WEEKDAYS[dt.getDay()]), h('b', null, dt.getDate()));
          }),
          rows.map((row) => [
            h('div', { class: 'sched-tech' },
              row.t ? [h('b', null, row.t.name), h('small', { class: 'faint' }, row.t.kind === 'own' ? 'Próprio' : `${fmtMoney(row.t.price_per_km)}/km`)]
                : [h('b', { class: 'muted' }, 'Sem técnico'), h('small', { class: 'faint' }, 'a definir')]),
            days.map((d) => cell(row, d)),
          ]))),
      h('div', { class: 'map-legend small muted' },
        COLORED.filter((k) => TYPES[k]).map((k) => h('span', null, h('i', { class: `lg t-${k}` }), TYPES[k])),
        h('span', null, h('i', { class: 'lg t-other' }), 'Outros serviços'),
        h('span', null, 'Arraste uma visita para outro dia ou técnico para remarcar.')));
  }

  async function listView() {
    const [y, mo] = ui.month.split('-').map(Number);
    const from = `${ui.month}-01`;
    const to = `${ui.month}-${String(new Date(y, mo, 0).getDate()).padStart(2, '0')}`;
    const pendingMode = ui.status === 'pending';
    const qs = new URLSearchParams(pendingMode ? { pending: '1' } : { from, to });
    if (ui.status && !pendingMode) qs.set('status', ui.status);
    if (ui.technician) qs.set('technician', ui.technician);
    const { appointments } = await api.get(`/api/appointments?${qs}`);
    const total = appointments.filter((a) => a.status !== 'canceled').reduce((s, a) => s + (a.final_cost ?? a.estimated_cost ?? 0), 0);
    return h('div', { class: 'stack' },
      h('div', { class: 'sched-toolbar' },
        h('input', { class: 'input', type: 'month', value: ui.month, disabled: pendingMode, title: pendingMode ? 'Sem baixa mostra todas as datas' : '', style: { width: '200px' }, onchange: (e) => { if (e.target.value) { ui.month = e.target.value; render(); } } }),
        h('select', { class: 'input', style: { width: '170px' }, onchange: (e) => { ui.status = e.target.value; render(); } },
          h('option', { value: '' }, 'Todos os status'), Object.entries(STATUS).map(([k, s]) => h('option', { value: k, selected: ui.status === k }, s.label)),
          h('option', { value: 'pending', selected: pendingMode }, 'Sem baixa')),
        h('select', { class: 'input', style: { width: '200px' }, onchange: (e) => { ui.technician = e.target.value; render(); } },
          h('option', { value: '' }, 'Todos os técnicos'), techs.map((t) => h('option', { value: t.id, selected: String(t.id) === ui.technician }, t.name))),
        h('span', { class: 'grow' }),
        h('span', { class: 'small muted' }, `${appointments.length} visita(s) · ${fmtMoney(total)}`)),
      appointments.length ? h('div', { class: 'panel', style: { overflowX: 'auto' } },
        h('table', { class: 'table compact clickable' },
          h('thead', null, h('tr', null, ['Data', 'Horário', 'Cliente', 'Serviço', 'Técnico', 'Status', 'Distância', 'Custo', 'Pago'].map((x, i) => h('th', { class: i >= 6 ? 'num' : '' }, x)))),
          h('tbody', null, appointments.map((a) => h('tr', { class: a.status === 'canceled' ? 'inactive' : '', onclick: () => openAppointment({ id: a.id }, reload) },
            h('td', { class: 'nowrap' }, fmtDate(a.date)),
            h('td', { class: 'nowrap small' }, timeRange(a), a.conflicts.length > 0 && h('span', { class: 'badge red', style: { marginLeft: '6px' }, title: 'Conflito de horário' }, '!')),
            h('td', null, h('b', null, a.client_name || '—'), a.vehicles && h('div', { class: 'faint small ellipsis' }, a.vehicles)),
            h('td', { class: 'small' }, a.services_label, a.model_name && h('div', { class: 'faint' }, `${a.model_name}${a.version_text ? ' ' + a.version_text : ''}`)),
            h('td', { class: 'small' }, a.technician_name || h('span', { class: 'faint' }, 'a definir')),
            h('td', null, statusBadge(a.status), a.overdue && h('div', null, h('span', { class: 'overdue-tag' }, 'sem baixa'))),
            h('td', { class: 'num small' }, fmtKm(a.distance_km, null)),
            h('td', { class: 'num' }, fmtMoney(a.final_cost ?? a.estimated_cost)),
            h('td', { class: 'num' }, a.paid_at ? h('span', { class: 'badge green' }, 'pago') : a.status === 'done' ? h('span', { class: 'badge orange' }, 'a pagar') : '—'))))))
        : h('div', { class: 'panel empty' }, pendingMode ? 'Nenhuma visita sem baixa. Tudo em dia!' : 'Nenhuma visita neste mês com esses filtros.'));
  }

  /** Indisponibilidades atuais e futuras. */
  async function blocksView() {
    const { blocks } = await api.get(`/api/technician-blocks?from=${todayISO()}`);
    return h('div', { class: 'stack' },
      h('div', { class: 'sched-toolbar' },
        h('span', { class: 'grow small muted' }, 'Folgas, férias e outros períodos em que o técnico não pode ser agendado (atuais e futuros).'),
        h('button', { class: 'btn sm', 'data-write': 'agendamento', onclick: () => blockForm({}, techs, render) }, icon('plus'), 'Nova indisponibilidade')),
      blocks.length ? h('div', { class: 'panel', style: { overflowX: 'auto' } },
        h('table', { class: 'table compact clickable' },
          h('thead', null, h('tr', null, h('th', null, 'Técnico'), h('th', null, 'Motivo'), h('th', null, 'Quando'), h('th', null, 'Observação'), h('th', null, 'Cadastrado por'))),
          h('tbody', null, blocks.map((b) => h('tr', { onclick: () => blockDetails(b, render) },
            h('td', null, h('b', null, b.technician_name)),
            h('td', null, h('span', { class: 'badge' }, icon('lock'), ` ${BLOCK_REASONS[b.reason]}`)),
            h('td', { class: 'small' }, blockPeriod(b)),
            h('td', { class: 'small muted' }, b.notes || '—'),
            h('td', { class: 'small faint' }, b.created_by_name || '—'))))))
        : h('div', { class: 'panel empty' }, 'Nenhuma indisponibilidade cadastrada.'));
  }

  async function closingView() {
    const data = await api.get(`/api/schedule/closing?month=${ui.month}`);
    const totals = data.groups.reduce((s, g) => ({ total: s.total + g.total, paid: s.paid + g.paid, unpaid: s.unpaid + g.unpaid, visits: s.visits + g.visits, service: s.service + g.service, travel: s.travel + g.travel, adjust: s.adjust + g.adjust, notDone: s.notDone + g.not_done }), { total: 0, paid: 0, unpaid: 0, visits: 0, service: 0, travel: 0, adjust: 0, notDone: 0 });

    const payAll = async (g) => {
      if (!(await confirmDialog(`Marcar como pagas as visitas de ${g.technician_name} em ${data.month} (${fmtMoney(g.unpaid)})?`, { okText: 'Marcar como pago', danger: false }))) return;
      try { const r = await api.post('/api/schedule/closing/pay', { month: data.month, technician_id: g.technician_id }); toast(`${r.updated} visita(s) marcada(s) como paga(s).`); render(); } catch (e) { toastError(e); }
    };

    return h('div', { class: 'stack' },
      h('div', { class: 'sched-toolbar' },
        h('input', { class: 'input', type: 'month', value: ui.month, style: { width: '200px' }, onchange: (e) => { if (e.target.value) { ui.month = e.target.value; render(); } } }),
        h('span', { class: 'grow small muted' }, 'Considera as visitas concluídas e as já pagas no mês. Vale o custo final; sem ele, o estimado.'),
        data.groups.length
          ? h('a', { class: 'btn ghost sm', href: `/api/schedule/closing.xlsx?month=${data.month}`, download: '' }, icon('download'), 'Exportar Excel')
          : h('button', { class: 'btn ghost sm', disabled: true }, icon('download'), 'Exportar Excel')),
      h('div', { class: 'fw-stats' },
        h('div', { class: 'stat' }, h('small', null, 'Visitas no fechamento'), h('b', null, totals.visits),
          totals.notDone > 0 && h('span', { class: 'small warn-text' }, `${totals.notDone} paga(s) mas não concluída(s)`)),
        h('div', { class: 'stat' }, h('small', null, 'Total do mês'), h('b', null, fmtMoney(totals.total)),
          h('span', { class: 'faint small' }, `Serviços ${fmtMoney(totals.service)} · Deslocamento ${fmtMoney(totals.travel)}${Math.abs(totals.adjust) >= 0.01 ? ` · Ajustes ${fmtMoney(totals.adjust)}` : ''}`)),
        h('div', { class: 'stat' }, h('small', null, 'Pago'), h('b', null, fmtMoney(totals.paid))),
        h('div', { class: `stat${totals.unpaid > 0 ? ' alert' : ''}` }, h('small', null, 'A pagar'), h('b', null, fmtMoney(totals.unpaid)))),
      data.groups.length ? data.groups.map((g) => h('div', { class: 'panel' },
        h('div', { class: 'panel-head' },
          h('h3', { class: 'grow' }, g.technician_name, ' ', h('span', { class: `badge ${KIND[g.technician_kind]?.cls || ''}` }, KIND[g.technician_kind]?.label)),
          h('span', { class: 'small muted' }, `${g.visits} visita(s) · serviços ${fmtMoney(g.service)} · deslocamento ${fmtMoney(g.travel)} (${String(g.km).replace('.', ',')} km)${Math.abs(g.adjust) >= 0.01 ? ` · ajustes ${fmtMoney(g.adjust)}` : ''}`),
          h('b', null, fmtMoney(g.total)),
          g.unpaid > 0 ? h('button', { class: 'btn sm', 'data-write': 'agendamento', onclick: () => payAll(g) }, icon('check'), `Pagar ${fmtMoney(g.unpaid)}`)
            : h('span', { class: 'badge green' }, 'tudo pago')),
        g.missing_cost > 0 && h('p', { class: 'small warn-text', style: { padding: '8px 20px 0' } }, icon('alert'), ` ${g.missing_cost} visita(s) sem custo (falta distância ou valor por km).`),
        h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'table compact clickable' },
          h('tbody', null, g.appointments.map((a) => h('tr', { onclick: () => openAppointment({ id: a.id }, reload) },
            h('td', { class: 'nowrap' }, fmtDate(a.date)),
            h('td', null, a.client_name || '—', a.status !== 'done' && h('div', null, h('span', { class: `badge ${STATUS[a.status]?.cls || ''}`, title: 'Paga, mas ainda não marcada como concluída' }, `${STATUS[a.status]?.label} · não concluída`))),
            h('td', { class: 'small' }, a.services_label),
            h('td', { class: 'num small' }, a.service_cost != null ? fmtMoney(a.service_cost) : h('span', { class: 'faint' }, '—'), h('div', { class: 'faint' }, 'serviço')),
            h('td', { class: 'num small' }, fmtMoney(a.travel_cost), h('div', { class: 'faint' }, `${fmtKm(a.distance_km, null)}${a.round_trip ? ' ×2' : ''}`)),
            h('td', { class: 'num' }, fmtMoney(a.final_cost ?? a.estimated_cost), a.final_cost == null && a.estimated_cost != null && h('div', { class: 'faint small' }, 'estimado')),
            h('td', { class: 'num' }, a.paid_at ? h('span', { class: 'badge green' }, `pago ${fmtDate(a.paid_at)}`) : h('span', { class: 'badge orange' }, 'a pagar')))))))))
        : h('div', { class: 'panel empty' }, 'Nenhuma visita concluída ou paga neste mês.'));
  }

  async function render() {
    const tabBtn = (key, label) => h('button', { class: `tab${ui.tab === key ? ' active' : ''}`, onclick: () => { ui.tab = key; render(); } }, label);
    if (!canSeeMoney() && ui.tab === 'closing') ui.tab = 'agenda'; // fechamento: só Agendamento e administradores
    fill(tabsEl, tabBtn('agenda', 'Agenda da semana'), tabBtn('list', 'Lista'), tabBtn('blocks', 'Indisponibilidades'), canSeeMoney() && tabBtn('closing', 'Fechamento mensal'));
    try {
      techs = (await api.get('/api/technicians')).technicians;
      const view = ui.tab === 'agenda' ? await agendaView() : ui.tab === 'list' ? await listView() : ui.tab === 'blocks' ? await blocksView() : await closingView();
      fill(contentEl, view);
    } catch (e) { fill(contentEl, h('p', { class: 'form-error' }, e.message)); }
  }

  const el = h('div', { class: 'page wide-page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' }, h('h1', null, 'Agendamentos'),
        h('p', { class: 'sub' }, 'Instalações e manutenções em campo: quem vai, quando, quanto custa.')),
      h('a', { class: 'btn ghost', href: '#/technicians' }, icon('user'), 'Técnicos'),
      h('a', { class: 'btn ghost', href: '#/clients' }, icon('users'), 'Clientes'),
      h('button', { class: 'btn orange', 'data-write': 'agendamento', onclick: () => openAppointment({ preset: { date: ui.week > todayISO() ? ui.week : todayISO() } }, reload) }, icon('plus'), 'Novo agendamento')),
    tabsEl, contentEl);
  await render();
  return { el, refresh: render }; // refresh: tempo real recarrega os dados sem perder filtros
}

