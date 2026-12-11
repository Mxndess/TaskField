// Agendamento de técnicos: técnicos (próprios e terceirizados, sem login), clientes, visitas,
// sugestão do técnico mais próximo (distância por estrada) e fechamento mensal de pagamentos.
import { db, tx } from '../db.js';
import { fail, intId, readJson, str, dateOrNull, HttpError } from '../http.js';
import { requireAdminOrOwner, canSeeMoney, hasFullContent } from '../auth.js';
import { geocode, distance, distancesFrom, straightKm, hasCoords } from '../geo.js';
import { enabled as googleOn, googleAutocomplete, googlePlace, warnOnce } from '../google.js';
import { buildXlsx, XLSX_MIME } from '../xlsx.js';

// ---------- Valores em dinheiro ----------
// Só Agendamento e administradores veem valores; para os outros perfis eles saem como null (a tela mostra "******").
const MONEY_KEYS = new Set(['price_per_km', 'estimated_cost', 'final_cost', 'service_price', 'service_cost', 'travel_cost',
  'unit_price', 'cost', 'spent_year', 'avg_per_visit', 'unpaid', 'pix']);
export function hideMoney(v) {
  if (Array.isArray(v)) return v.map(hideMoney);
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (MONEY_KEYS.has(k)) out[k] = null;
    else if (k === 'service_prices') out[k] = {};
    else if (k === 'costs') out[k] = null;
    else out[k] = hideMoney(x);
  }
  return out;
}
/** Envolve uma rota: mascara os valores da resposta para quem não pode vê-los. */
const moneyGuard = (handler) => async (ctx) => {
  const result = await handler(ctx);
  return canSeeMoney(ctx.user) ? result : { ...hideMoney(result), money_hidden: true };
};

export const APPT_STATUSES = ['scheduled', 'confirmed', 'done', 'canceled'];
const OPEN_STATUSES = ['scheduled', 'confirmed'];

/**
 * "Sem baixa": visita ainda aberta (agendada/confirmada) cujo horário já passou.
 * Sem horário (dia todo): só a partir do dia seguinte. Sem fim: início + 1 h.
 */
function isOverdue(a, now = new Date()) {
  if (!OPEN_STATUSES.includes(a.status)) return false;
  const today = now.toLocaleDateString('sv-SE');
  if (a.date < today) return true;
  if (a.date > today || !a.start_time) return false;
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const end = a.end_time ? toMin(a.end_time) : toMin(a.start_time) + 60;
  return now.getHours() * 60 + now.getMinutes() > end;
}
// Tipos de serviço (tabela service_types): os 4 padrões + os que a equipe cadastrar.
const serviceTypes = () => db.prepare('SELECT * FROM service_types ORDER BY position, name COLLATE NOCASE').all();
const serviceType = (key) => db.prepare('SELECT * FROM service_types WHERE key = ?').get(String(key ?? ''));
const serviceName = (key) => serviceType(key)?.name || String(key || '');

/** Chave a partir do nome: "Vídeo telemetria" -> "video_telemetria" (única). */
function serviceKeyFor(name) {
  const base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'servico';
  let key = base;
  for (let i = 2; serviceType(key); i++) key = `${base}_${i}`;
  return key;
}

const round2 = (n) => Math.round(n * 100) / 100;
const text = (v, max = 300) => String(v ?? '').trim().slice(0, max);

function numOrNull(v, field, { min = -Infinity, max = Infinity } = {}) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max) fail(400, `Valor inválido em "${field}".`);
  return n;
}
function timeOrNull(v, field) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) fail(400, `Horário inválido em "${field}" (use HH:MM).`);
  return v;
}
/** lat/lng juntos: ambos números válidos ou ambos nulos. */
function coordsFrom(b) {
  const lat = numOrNull(b.lat, 'latitude', { min: -90, max: 90 });
  const lng = numOrNull(b.lng, 'longitude', { min: -180, max: 180 });
  if ((lat === null) !== (lng === null)) fail(400, 'Informe latitude e longitude juntas.');
  return { lat, lng };
}
function parsePoint(s, field) {
  const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(String(s || ''));
  if (!m) fail(400, `Coordenadas inválidas em "${field}" (use lat,lng).`);
  return { lat: Number(m[1]), lng: Number(m[2]) };
}

// ---------- Técnicos e clientes ----------
const getTech = (id) => db.prepare('SELECT * FROM technicians WHERE id = ?').get(id) || fail(404, 'Técnico não encontrado.');
const getClient = (id) => db.prepare('SELECT * FROM clients WHERE id = ?').get(id) || fail(404, 'Cliente não encontrado.');

function techPayload(b, partial) {
  const out = {};
  if (!partial || b.name !== undefined) out.name = str(b.name, 'nome', 120);
  if (b.kind !== undefined) {
    if (!['own', 'outsourced'].includes(b.kind)) fail(400, 'Tipo de técnico inválido.');
    out.kind = b.kind;
  }
  for (const k of ['phone', 'email', 'document', 'pix']) if (b[k] !== undefined) out[k] = text(b[k], 120);
  if (b.address !== undefined) out.address = text(b.address, 300);
  if (b.services !== undefined) out.services = text(b.services, 300);
  if (b.notes !== undefined) out.notes = text(b.notes, 5000);
  if (b.price_per_km !== undefined) out.price_per_km = numOrNull(b.price_per_km, 'valor por km', { min: 0, max: 1000 }) ?? 0;
  if (b.lat !== undefined || b.lng !== undefined) Object.assign(out, coordsFrom(b));
  if (b.active !== undefined) out.active = b.active ? 1 : 0;
  if (b.service_prices !== undefined) out.service_prices = JSON.stringify(servicePricesPayload(b.service_prices));
  return out;
}

export const SERVICE_UNITS = ['vehicle', 'visit'];

/** { installation: { price: 120, unit: 'vehicle' }, ... } — só tipos com valor informado. */
function servicePricesPayload(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(400, 'Tabela de preços inválida.');
  const out = {};
  for (const [type, item] of Object.entries(v)) {
    if (!item || !serviceType(type)) continue;
    const price = numOrNull(item.price, `valor de ${serviceName(type)}`, { min: 0, max: 1e6 });
    if (price === null) continue;
    out[type] = { price, unit: SERVICE_UNITS.includes(item.unit) ? item.unit : 'vehicle' };
  }
  return out;
}

export function pricesOf(t) {
  try { return JSON.parse(t?.service_prices || '{}') || {}; } catch { return {}; }
}
const techOut = (t) => ({ ...t, service_prices: pricesOf(t) });

function clientPayload(b, partial) {
  const out = {};
  if (!partial || b.name !== undefined) out.name = str(b.name, 'nome', 160);
  for (const k of ['contact_name', 'phone', 'email']) if (b[k] !== undefined) out[k] = text(b[k], 120);
  if (b.address !== undefined) out.address = text(b.address, 300);
  if (b.notes !== undefined) out.notes = text(b.notes, 5000);
  if (b.lat !== undefined || b.lng !== undefined) Object.assign(out, coordsFrom(b));
  if (b.active !== undefined) out.active = b.active ? 1 : 0;
  return out;
}

function insert(table, data) {
  const keys = Object.keys(data);
  const { lastInsertRowid } = db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => data[k]));
  return Number(lastInsertRowid);
}
function update(table, id, data, touch = false) {
  const keys = Object.keys(data);
  if (!keys.length) return;
  db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')}${touch ? ", updated_at = datetime('now')" : ''} WHERE id = ?`)
    .run(...keys.map((k) => data[k]), id);
}

// ---------- Agendamentos ----------
const APPT_SELECT = `
  SELECT a.*, c.name AS client_name, c.phone AS client_phone, c.contact_name AS client_contact,
         t.name AS technician_name, t.kind AS technician_kind, t.phone AS technician_phone,
         m.name AS model_name, v.version AS version_text, u.name AS created_by_name, ob.name AS block_override_by_name
  FROM appointments a
  LEFT JOIN clients c ON c.id = a.client_id
  LEFT JOIN technicians t ON t.id = a.technician_id
  LEFT JOIN equipment_models m ON m.id = a.model_id
  LEFT JOIN firmware_versions v ON v.id = a.version_id
  LEFT JOIN users u ON u.id = a.created_by
  LEFT JOIN users ob ON ob.id = a.block_override_by`;

const getAppt = (id) => withServices([db.prepare(`${APPT_SELECT} WHERE a.id = ?`).get(id) || fail(404, 'Agendamento não encontrado.')])[0];

/** Minutos desde 00:00; fim ausente = início + 1h. Sem horário = dia inteiro. */
function span(a) {
  if (!a.start_time) return [0, 24 * 60];
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const s = toMin(a.start_time);
  const e = a.end_time ? toMin(a.end_time) : s + 60;
  return [s, Math.max(e, s + 1)];
}
const overlaps = (a, b) => { const [s1, e1] = span(a); const [s2, e2] = span(b); return s1 < e2 && s2 < e1; };

// ---------- Indisponibilidade de técnicos ----------
export const BLOCK_REASONS = { day_off: 'Folga', vacation: 'Férias', sick: 'Atestado / saúde', other_job: 'Outro serviço', other: 'Outro' };
const WEEKDAY_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const weekdayOf = (iso) => new Date(iso + 'T12:00:00').getDay();
const fmtBR = (iso) => iso.split('-').reverse().join('/');

/** O bloqueio vale nessa data? (período e, se recorrente, o dia da semana) */
function blockApplies(b, date) {
  if (date < b.start_date || (b.end_date && date > b.end_date)) return false;
  return !b.weekdays || b.weekdays.split(',').map(Number).includes(weekdayOf(date));
}

/** Bloqueios ativos do técnico que atingem a data e o horário (sem horário = dia inteiro). */
function blocksHitting(techId, date, slot) {
  return db.prepare(`SELECT * FROM technician_blocks WHERE technician_id = ? AND deleted_at IS NULL
      AND start_date <= ? AND (end_date IS NULL OR end_date >= ?)`).all(techId, date, date)
    .filter((b) => blockApplies(b, date) && overlaps(slot, b));
}

function describeBlock(b) {
  const time = b.start_time ? ` das ${b.start_time} às ${b.end_time || '?'}` : '';
  const rec = b.weekdays ? `, toda semana (${b.weekdays.split(',').map((d) => WEEKDAY_SHORT[d]).join(', ')})` : '';
  return `${BLOCK_REASONS[b.reason] || 'Indisponível'}${time}${rec}${b.notes ? ` — ${b.notes}` : ''}`;
}

/** Cria um bloqueio (indisponibilidade) e devolve as visitas já marcadas que caem nele. */
function createBlock(b, user, tech) {
  const start = dateOrNull(b.start_date, 'início') || fail(400, 'Informe a data de início.');
  let weekdays = null;
  if (Array.isArray(b.weekdays) && b.weekdays.length) {
    const days = [...new Set(b.weekdays.map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    if (!days.length) fail(400, 'Dias da semana inválidos.');
    weekdays = days.join(',');
  }
  // Período simples: fim obrigatório (padrão = mesmo dia). Recorrente: fim opcional (sem fim = sempre).
  let end = dateOrNull(b.end_date, 'fim');
  if (!weekdays && !end) end = start;
  if (end && end < start) fail(400, 'A data final deve ser igual ou depois da inicial.');
  const startTime = timeOrNull(b.start_time, 'início');
  const endTime = timeOrNull(b.end_time, 'fim');
  if ((startTime === null) !== (endTime === null)) fail(400, 'Informe os dois horários, ou deixe o dia inteiro.');
  if (startTime && endTime <= startTime) fail(400, 'O horário final deve ser depois do inicial.');
  const reason = Object.hasOwn(BLOCK_REASONS, b.reason) ? b.reason : 'other';
  const id = insert('technician_blocks', {
    technician_id: tech.id, start_date: start, end_date: end, start_time: startTime, end_time: endTime,
    weekdays, reason, notes: text(b.notes, 500), created_by: user.id,
  });
  const block = db.prepare('SELECT * FROM technician_blocks WHERE id = ?').get(id);
  // Visitas já marcadas que caem no bloqueio (para remarcar).
  const conflicts = db.prepare(`${APPT_SELECT} WHERE a.technician_id = ? AND a.status <> 'canceled' AND a.date >= ? AND (? IS NULL OR a.date <= ?)
    ORDER BY a.date, a.start_time`).all(tech.id, start, end, end)
    .filter((a) => blockApplies(block, a.date) && overlaps(a, block))
    .map((a) => ({ id: a.id, date: a.date, start_time: a.start_time, end_time: a.end_time, client_name: a.client_name }));
  return { block: { ...block, technician_name: tech.name, label: describeBlock(block) }, conflicts };
}

/**
 * Impede agendar um técnico indisponível. Só confere quando técnico, data ou horário mudam (ou a visita
 * sai de "cancelado"). Administrador pode forçar (force_block: true); fica registrado quem forçou.
 */
function checkBlocks(next, cur, b, user) {
  if (!next.technician_id || next.status === 'canceled') return;
  const relevant = !cur || next.technician_id !== cur.technician_id || next.date !== cur.date
    || next.start_time !== cur.start_time || next.end_time !== cur.end_time || cur.status === 'canceled';
  if (!relevant) return;
  const hits = blocksHitting(next.technician_id, next.date, next);
  if (!hits.length) { next.block_override_by = null; next.block_override_at = null; return; }
  const tech = getTech(next.technician_id);
  const msg = `${tech.name} está indisponível em ${fmtBR(next.date)} (${hits.map(describeBlock).join('; ')}).`;
  if (b.force_block) {
    if (!hasFullContent(user)) fail(403, `${msg} Só um administrador pode agendar mesmo assim.`);
    next.block_override_by = user.id;
    next.block_override_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
    return;
  }
  throw new HttpError(409, hasFullContent(user) ? msg : `${msg} Escolha outro técnico ou outra data, ou peça a um administrador.`,
    { code: 'technician_blocked', can_force: hasFullContent(user) });
}

/** Outros agendamentos ativos do mesmo técnico no mesmo dia que batem com o horário. */
function conflictsOf(a) {
  if (!a.technician_id || a.status === 'canceled') return [];
  return db.prepare(`${APPT_SELECT} WHERE a.technician_id = ? AND a.date = ? AND a.id <> ? AND a.status <> 'canceled'`)
    .all(a.technician_id, a.date, a.id || 0).filter((o) => overlaps(a, o))
    .map((o) => ({ id: o.id, start_time: o.start_time, end_time: o.end_time, client_name: o.client_name }));
}

/** Custo de uma linha de serviço (valor × quantidade, ou valor fixo por visita). */
const serviceCost = (price, unit, qty) => (price == null ? null : round2(price * (unit === 'visit' ? 1 : (Number(qty) || 0))));

/** Linhas de serviço de várias visitas (para listas). */
function servicesOf(ids) {
  const map = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return map;
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    db.prepare(`SELECT * FROM appointment_services WHERE appointment_id IN (${part.map(() => '?').join(',')}) ORDER BY position, id`)
      .all(...part).forEach((l) => map.get(l.appointment_id)?.push(l));
  }
  return map;
}
const servicesLabel = (lines) => lines.map((l) => (l.unit === 'vehicle' && l.quantity !== 1 ? `${l.name} ×${String(l.quantity).replace('.', ',')}` : l.name)).join(' + ');
const withServices = (rows) => {
  const map = servicesOf(rows.map((a) => a.id));
  return rows.map((a) => { const lines = map.get(a.id) || []; return { ...a, services: lines, services_label: servicesLabel(lines) || serviceName(a.type) }; });
};
const travelCost = (km, ppk, roundTrip) => (km != null && ppk != null ? round2(km * (roundTrip ? 2 : 1) * ppk) : null);

/** Preenche service_cost, travel_cost e estimated_cost (soma das partes conhecidas). */
function applyCosts(a) {
  const lines = a.services || [];
  for (const l of lines) l.cost = serviceCost(l.unit_price, l.unit, l.quantity);
  const priced = lines.filter((l) => l.cost != null);
  a.service_cost = priced.length ? round2(priced.reduce((sum, l) => sum + l.cost, 0)) : null;
  // Colunas antigas: espelham a primeira linha (compatibilidade).
  a.service_price = lines[0]?.unit_price ?? null;
  a.service_unit = lines[0] ? lines[0].unit : null;
  a.type = lines[0]?.service_key || a.type || 'installation';
  a.travel_cost = travelCost(a.distance_km, a.price_per_km, a.round_trip);
  a.estimated_cost = a.service_cost == null && a.travel_cost == null ? null : round2((a.service_cost || 0) + (a.travel_cost || 0));
}

/**
 * Valida o corpo e devolve o registro final (mesclado com o atual, se houver), recalculando
 * endereço, distância e custo estimado quando técnico ou local mudam.
 */
async function buildAppointment(b, cur = null) {
  const next = cur ? { ...cur } : {
    type: 'installation', status: 'scheduled', client_id: null, technician_id: null, date: null, start_time: null, end_time: null,
    address: '', lat: null, lng: null, vehicles: '', vehicles_count: 1, model_id: null, version_id: null, notes: '',
    distance_km: null, distance_source: null, round_trip: 1, price_per_km: null, final_cost: null, paid_at: null,
    service_price: null, service_unit: null, services: [],
  };
  if (cur) next.services = (cur.services || []).map((l) => ({ ...l }));
  const has = (k) => b[k] !== undefined;
  if (has('type') && !serviceType(b.type)) fail(400, 'Tipo de serviço inválido.');
  if (has('status')) { if (!APPT_STATUSES.includes(b.status)) fail(400, 'Status inválido.'); next.status = b.status; }
  if (!cur || has('date')) next.date = dateOrNull(b.date, 'data') || fail(400, 'Informe a data do agendamento.');
  if (has('start_time')) next.start_time = timeOrNull(b.start_time, 'início');
  if (has('end_time')) next.end_time = timeOrNull(b.end_time, 'fim');
  if (next.start_time && next.end_time && next.end_time <= next.start_time) fail(400, 'O horário de fim deve ser depois do início.');
  if (next.end_time && !next.start_time) fail(400, 'Informe o horário de início.');
  if (has('vehicles')) next.vehicles = text(b.vehicles, 2000);
  if (has('vehicles_count')) next.vehicles_count = numOrNull(b.vehicles_count, 'quantidade de veículos', { min: 0, max: 10000 }) ?? 1;
  if (has('notes')) next.notes = text(b.notes, 10000);
  if (has('round_trip')) next.round_trip = b.round_trip ? 1 : 0;
  if (has('final_cost')) next.final_cost = numOrNull(b.final_cost, 'custo final', { min: 0, max: 1e7 });
  if (has('paid')) next.paid_at = b.paid ? (cur?.paid_at || new Date().toISOString().slice(0, 10)) : null;
  if (has('paid_at')) next.paid_at = dateOrNull(b.paid_at, 'data do pagamento');

  // Cliente: ao trocar, o endereço do cliente vira o local da visita (se o local não veio no corpo).
  let clientChanged = false;
  if (has('client_id')) {
    const cid = b.client_id ? intId(b.client_id) : null;
    if (cid) getClient(cid);
    clientChanged = cid !== next.client_id;
    next.client_id = cid;
  }
  if (has('address')) next.address = text(b.address, 300);
  if (has('lat') || has('lng')) Object.assign(next, coordsFrom(b));
  else if (clientChanged && next.client_id && !has('address')) {
    const c = getClient(next.client_id);
    Object.assign(next, { address: c.address, lat: c.lat, lng: c.lng });
  }
  const locChanged = !cur || next.lat !== cur.lat || next.lng !== cur.lng;

  // Firmware (opcional): a versão precisa ser do modelo escolhido.
  if (has('model_id')) next.model_id = b.model_id ? intId(b.model_id) : null;
  if (has('version_id')) next.version_id = b.version_id ? intId(b.version_id) : null;
  if (has('model_id') && !has('version_id') && cur && next.model_id !== cur.model_id) next.version_id = null;
  if (next.model_id && !db.prepare('SELECT 1 FROM equipment_models WHERE id = ? AND deleted_at IS NULL').get(next.model_id)) fail(400, 'Modelo de equipamento não encontrado.');
  if (next.version_id) {
    const v = db.prepare('SELECT model_id FROM firmware_versions WHERE id = ? AND deleted_at IS NULL').get(next.version_id);
    if (!v) fail(400, 'Versão de firmware não encontrada.');
    if (next.model_id && v.model_id !== next.model_id) fail(400, 'A versão escolhida não é desse modelo.');
    next.model_id = v.model_id;
  }

  // Técnico, valor por km (gravado na visita) e distância.
  let tech = null;
  let techChanged = false;
  if (has('technician_id')) {
    const tid = b.technician_id ? intId(b.technician_id) : null;
    techChanged = tid !== next.technician_id;
    next.technician_id = tid;
  }
  if (next.technician_id) tech = getTech(next.technician_id);
  if (has('price_per_km')) next.price_per_km = numOrNull(b.price_per_km, 'valor por km', { min: 0, max: 1000 });
  else if (techChanged || !cur) next.price_per_km = tech ? tech.price_per_km : null;

  // Serviços da visita. Cada linha guarda nome, quantidade, valor e cobrança (gravados na visita).
  // Valor não informado (undefined) vem da tabela do técnico; null = sem preço.
  const priceFor = (key) => (tech ? pricesOf(tech)[key] : null) || null;
  const lineFrom = (key, quantity, unitPrice, unit) => {
    const kept = (cur?.services || []).find((l) => l.service_key === key);
    const st = serviceType(key) || (kept && { key, name: kept.name }) || fail(400, `Serviço "${key}" não existe.`);
    const item = priceFor(key);
    const u = unit !== undefined && unit !== null ? (SERVICE_UNITS.includes(unit) ? unit : fail(400, 'Unidade de cobrança inválida.')) : (item?.unit || 'vehicle');
    const price = unitPrice !== undefined ? numOrNull(unitPrice, `valor de ${st.name}`, { min: 0, max: 1e6 }) : (item ? item.price : null);
    const qty = quantity !== undefined && quantity !== null && quantity !== '' ? numOrNull(quantity, `quantidade de ${st.name}`, { min: 0, max: 10000 }) : (u === 'visit' ? 1 : next.vehicles_count || 1);
    return { service_key: st.key, name: st.name, quantity: qty, unit: u, unit_price: price };
  };
  if (has('services')) {
    if (!Array.isArray(b.services)) fail(400, 'Serviços inválidos.');
    if (b.services.length > 30) fail(400, 'Serviços demais na mesma visita.');
    next.services = b.services.map((l) => lineFrom(l.key ?? l.service_key, l.quantity, l.unit_price, l.unit));
  } else if (has('type') || !cur) {
    // Compatibilidade (API/IA): um tipo só vira uma linha.
    next.services = [lineFrom(b.type || 'installation', undefined, has('service_price') ? b.service_price : undefined, has('service_unit') ? b.service_unit : undefined)];
  } else if (techChanged) {
    // Trocou o técnico (ex.: arrastando na agenda): reprecifica com a tabela do novo técnico, mantendo as quantidades.
    next.services = next.services.map((l) => { const item = priceFor(l.service_key); return { ...l, unit_price: item ? item.price : null, unit: item ? item.unit : l.unit }; });
  }
  if (!next.services.length) fail(400, 'Inclua pelo menos um serviço.');

  if (has('distance_km') && b.distance_km !== null && b.distance_km !== '') {
    next.distance_km = numOrNull(b.distance_km, 'distância', { min: 0, max: 20000 });
    next.distance_source = 'manual';
  } else if (techChanged || locChanged || b.recalc || (has('distance_km') && !b.distance_km)) {
    if (tech && hasCoords(tech) && hasCoords(next)) {
      const d = await distance({ lat: tech.lat, lng: tech.lng }, { lat: next.lat, lng: next.lng });
      next.distance_km = d.km;
      next.distance_source = d.source;
    } else {
      next.distance_km = null;
      next.distance_source = null;
    }
  }
  applyCosts(next);
  return next;
}

const APPT_COLUMNS = ['type', 'status', 'client_id', 'technician_id', 'date', 'start_time', 'end_time', 'address', 'lat', 'lng',
  'vehicles', 'vehicles_count', 'model_id', 'version_id', 'notes', 'distance_km', 'distance_source', 'round_trip',
  'price_per_km', 'estimated_cost', 'final_cost', 'paid_at', 'service_price', 'service_unit', 'service_cost', 'travel_cost', 'block_override_by', 'block_override_at'];

/** Ao concluir com versão de firmware definida: cria o registro em "Atualizações em campo". */
function registerFieldUpdate(a, userId) {
  const v = db.prepare('SELECT id, model_id, version FROM firmware_versions WHERE id = ?').get(a.version_id);
  if (!v) return null;
  const client = a.client_id ? getClient(a.client_id).name : 'Cliente não informado';
  const plates = a.vehicles.split(/[\s,;]+/).filter(Boolean).join(', ');
  const tech = a.technician_id ? getTech(a.technician_id).name : '';
  const target = (plates ? `${client} — ${plates}` : client).slice(0, 300);
  const notes = `${servicesLabel(a.services || []) || serviceName(a.type)} pelo agendamento #${a.id}${tech ? ` (técnico: ${tech})` : ''}.`;
  const { lastInsertRowid } = db.prepare(`INSERT INTO firmware_updates (model_id, version_id, version_text, from_version, target, quantity, update_date, notes, user_id)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(v.model_id, v.id, v.version, '', target, a.vehicles_count || null, a.date, notes, userId);
  return Number(lastInsertRowid);
}

function saveAppointment(next, cur, user, registerFw) {
  return tx(() => {
    const data = Object.fromEntries(APPT_COLUMNS.map((k) => [k, next[k] ?? null]));
    data.address = data.address || '';
    data.vehicles = data.vehicles || '';
    data.notes = data.notes || '';
    if (data.vehicles_count == null) data.vehicles_count = 1;
    if (data.round_trip == null) data.round_trip = 1;
    if (next.status === 'done' && (!cur || cur.status !== 'done')) data.completed_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
    if (next.status !== 'done' && cur?.status === 'done') data.completed_at = null;
    let id;
    if (cur) { id = cur.id; update('appointments', id, data, true); } else { data.created_by = user.id; id = insert('appointments', data); }
    db.prepare('DELETE FROM appointment_services WHERE appointment_id = ?').run(id);
    const insLine = db.prepare('INSERT INTO appointment_services (appointment_id, service_key, name, quantity, unit, unit_price, cost, position) VALUES (?,?,?,?,?,?,?,?)');
    (next.services || []).forEach((l, i) => insLine.run(id, l.service_key, l.name, l.quantity, l.unit, l.unit_price ?? null, l.cost ?? null, i));
    if (next.status === 'done' && registerFw !== false && next.version_id && !(cur?.firmware_update_id)) {
      const fu = registerFieldUpdate({ ...next, id }, user.id);
      if (fu) db.prepare('UPDATE appointments SET firmware_update_id = ? WHERE id = ?').run(fu, id);
    }
    return id;
  });
}

// ---------- Página do cliente ----------
/** Placas brasileiras (antiga AAA9999 e Mercosul AAA9A99) citadas no campo "Placas" da visita. */
export function platesOf(text) {
  const out = [];
  for (const raw of String(text || '').toUpperCase().split(/[\s,;/]+/)) {
    const p = raw.replace(/[^A-Z0-9]/g, '');
    if (/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(p) && !out.includes(p)) out.push(p);
  }
  return out;
}

const valueOf = (a) => a.final_cost ?? a.estimated_cost;

/** Tudo de um cliente: visitas, indicadores, placas, equipamentos/firmware, scripts e custos. */
export function clientOverview(clientId) {
  const client = getClient(clientId);
  const now = new Date();
  const today = now.toLocaleDateString('sv-SE');
  const year = today.slice(0, 4);
  const appts = withServices(db.prepare(`${APPT_SELECT} WHERE a.client_id = ? ORDER BY a.date DESC, a.start_time IS NULL, a.start_time DESC, a.id DESC`).all(client.id))
    .map((a) => ({ ...a, overdue: isOverdue(a, now), plates: platesOf(a.vehicles) }));
  const active = appts.filter((a) => a.status !== 'canceled');
  const counted = appts.filter((a) => a.status === 'done' || a.paid_at); // mesma regra do fechamento

  // Indicadores
  const inYear = (a) => a.date.startsWith(year);
  const upcoming = active.filter((a) => ['scheduled', 'confirmed'].includes(a.status) && a.date >= today).sort((x, y) => (x.date + (x.start_time || '')).localeCompare(y.date + (y.start_time || '')));
  const yearCounted = counted.filter(inYear);
  const spentYear = round2(yearCounted.reduce((s, a) => s + (valueOf(a) || 0), 0));
  const allPlates = new Set(active.flatMap((a) => a.plates));
  const kpis = {
    year,
    visits_year: active.filter(inYear).length,
    done_year: active.filter((a) => inYear(a) && a.status === 'done').length,
    next: upcoming[0] ? { id: upcoming[0].id, date: upcoming[0].date, start_time: upcoming[0].start_time } : null,
    last_visit: active.find((a) => a.status === 'done')?.date || null,
    vehicles: allPlates.size,
    spent_year: spentYear,
    avg_per_visit: yearCounted.length ? round2(spentYear / yearCounted.length) : null,
    unpaid: round2(counted.filter((a) => !a.paid_at).reduce((s, a) => s + (valueOf(a) || 0), 0)),
    pending: active.filter((a) => a.overdue).length,
  };

  // Veículos: cada placa com o histórico de visitas (mais recente primeiro)
  const byPlate = new Map();
  for (const a of active) {
    for (const p of a.plates) {
      if (!byPlate.has(p)) byPlate.set(p, []);
      byPlate.get(p).push({ id: a.id, date: a.date, status: a.status, services: a.services_label, technician: a.technician_name,
        equipment: a.model_name ? `${a.model_name}${a.version_text ? ' ' + a.version_text : ''}` : null });
    }
  }
  const vehicles = [...byPlate.entries()].map(([plate, visits]) => ({ plate, visits, last: visits[0] }))
    .sort((x, y) => y.last.date.localeCompare(x.last.date) || x.plate.localeCompare(y.plate));
  const withoutPlates = active.filter((a) => !a.plates.length && a.vehicles_count > 0).length;

  // Equipamentos e firmware: modelos citados nas visitas + versão atual do modelo
  const models = new Map();
  for (const a of [...active].reverse()) { // da mais antiga para a mais recente
    if (!a.model_id) continue;
    if (!models.has(a.model_id)) models.set(a.model_id, { model_id: a.model_id, model: a.model_name, visits: 0, vehicles: 0, installed: null, history: [] });
    const m = models.get(a.model_id);
    m.visits += 1;
    m.vehicles += a.vehicles_count || 0;
    if (a.version_id) {
      m.history.unshift({ id: a.id, date: a.date, version: a.version_text, status: a.status, vehicles: a.vehicles_count });
      if (a.status === 'done') m.installed = { version: a.version_text, version_id: a.version_id, date: a.date };
    }
  }
  const currentOf = db.prepare('SELECT id, version FROM firmware_versions WHERE model_id = ? AND is_current = 1 AND deleted_at IS NULL');
  const equipment = [...models.values()].map((m) => {
    const cur = currentOf.get(m.model_id);
    return { ...m, current: cur?.version || null, outdated: !!(cur && m.installed && cur.id !== m.installed.version_id) };
  });
  // Registros manuais em "Atualizações em campo" que citam o cliente
  const fieldUpdates = db.prepare(`SELECT f.id, f.update_date, f.version_text, f.from_version, f.target, f.quantity, f.notes, m.name AS model_name, m.id AS model_id
    FROM firmware_updates f JOIN equipment_models m ON m.id = f.model_id
    WHERE m.deleted_at IS NULL AND f.target LIKE ? COLLATE NOCASE ORDER BY f.update_date DESC, f.id DESC LIMIT 200`).all(`${client.name}%`);

  // Scripts: os atribuídos ao cliente e os genéricos dos equipamentos que ele usa
  const modelIds = [...new Set([...equipment.map((e) => e.model_id), ...fieldUpdates.map((f) => f.model_id)])];
  const scripts = db.prepare(`SELECT s.id, s.name, s.notes, s.file_name, s.file_size, s.file_stored IS NOT NULL AS has_file, s.created_at, m.name AS model_name, s.model_id,
      EXISTS (SELECT 1 FROM script_clients sc WHERE sc.script_id = s.id AND sc.client_id = ?) AS assigned,
      NOT EXISTS (SELECT 1 FROM script_clients sc WHERE sc.script_id = s.id) AS generic
    FROM equipment_scripts s JOIN equipment_models m ON m.id = s.model_id
    WHERE s.deleted_at IS NULL AND m.deleted_at IS NULL ORDER BY m.name COLLATE NOCASE, s.created_at DESC`).all(client.id)
    .filter((s) => s.assigned || (s.generic && modelIds.includes(s.model_id)))
    .map((s) => ({ ...s, has_file: !!s.has_file, assigned: !!s.assigned, generic: !!s.generic }));

  // Custos: visitas concluídas ou pagas, por mês e por técnico
  const sumUp = (list) => ({
    visits: list.length,
    service: round2(list.reduce((s, a) => s + (a.service_cost || 0), 0)),
    travel: round2(list.reduce((s, a) => s + (a.travel_cost || 0), 0)),
    total: round2(list.reduce((s, a) => s + (valueOf(a) || 0), 0)),
    paid: round2(list.filter((a) => a.paid_at).reduce((s, a) => s + (valueOf(a) || 0), 0)),
    unpaid: round2(list.filter((a) => !a.paid_at).reduce((s, a) => s + (valueOf(a) || 0), 0)),
  });
  const group = (keyFn) => {
    const g = new Map();
    for (const a of counted) { const k = keyFn(a); if (!g.has(k)) g.set(k, []); g.get(k).push(a); }
    return g;
  };
  const byMonth = [...group((a) => a.date.slice(0, 7)).entries()].map(([month, l]) => ({ month, ...sumUp(l) })).sort((x, y) => y.month.localeCompare(x.month));
  const byTech = [...group((a) => a.technician_name || 'Sem técnico').entries()].map(([technician, l]) => ({ technician, ...sumUp(l) })).sort((x, y) => y.total - x.total);

  return {
    client, kpis,
    appointments: appts.map(({ plates, ...a }) => ({ ...a, plates })),
    vehicles, without_plates: withoutPlates,
    equipment, field_updates: fieldUpdates, scripts,
    costs: { total: sumUp(counted), by_month: byMonth, by_technician: byTech },
  };
}

const withConflicts = (a) => ({ ...a, conflicts: conflictsOf(a) });

const monthRange = (month) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) fail(400, 'Mês inválido (use AAAA-MM).');
  const [y, m] = month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
};

export default function register(r) {
  // ---------- Mapas ----------
  r.get('/api/geo/search', async ({ query }) => {
    const q = text(query.get('q'), 300);
    if (q.length < 3) fail(400, 'Digite pelo menos 3 caracteres do endereço.');
    return { results: await geocode(q) };
  });

  // O que o navegador pode usar do Google (nunca a chave).
  r.get('/api/geo/config', () => ({ google: { autocomplete: googleOn('autocomplete'), tiles: googleOn('tiles') } }));

  // Sugestões do Google enquanto digita. session agrupa as buscas e a escolha final numa só cobrança.
  r.get('/api/geo/autocomplete', async ({ query }) => {
    const q = text(query.get('q'), 200);
    if (!googleOn('autocomplete') || q.length < 3) return { suggestions: [] };
    try { return { suggestions: await googleAutocomplete(q, query.get('session')) }; } catch (e) { warnOnce('autocomplete', e); return { suggestions: [], error: e.message }; }
  });

  r.get('/api/geo/place', async ({ query }) => {
    if (!googleOn('autocomplete')) fail(400, 'Sugestões do Google desligadas.');
    try { return { result: await googlePlace(query.get('id'), query.get('session')) }; } catch (e) { fail(502, `Google Maps: ${e.message}`); }
  });

  r.get('/api/geo/distance', async ({ query }) => {
    const a = parsePoint(query.get('from'), 'origem');
    const b = parsePoint(query.get('to'), 'destino');
    return { ...(await distance(a, b)), straight_km: Math.round(straightKm(a, b) * 10) / 10 };
  });

  // ---------- Tipos de serviço ----------
  r.get('/api/service-types', () => ({ types: serviceTypes() }));

  r.post('/api/service-types', async ({ req, user }) => {
    const name = str((await readJson(req)).name, 'nome do serviço', 60);
    const dup = db.prepare('SELECT * FROM service_types WHERE name = ? COLLATE NOCASE').get(name);
    if (dup) {
      if (!dup.active) db.prepare('UPDATE service_types SET active = 1 WHERE key = ?').run(dup.key);
      return { type: serviceType(dup.key), existed: true };
    }
    const pos = (db.prepare('SELECT MAX(position) p FROM service_types').get().p || 0) + 1;
    const key = serviceKeyFor(name);
    db.prepare('INSERT INTO service_types (key, name, active, builtin, position, created_by) VALUES (?,?,1,0,?,?)').run(key, name, pos, user.id);
    return { type: serviceType(key) };
  });

  /**
   * Exclui um tipo de serviço: sai da lista e da tabela de preços dos técnicos.
   * Visitas que já usaram continuam com o nome e o valor gravados. Com visitas em aberto, pede force=1.
   */
  r.delete('/api/service-types/:key', ({ params, query, user }) => {
    const st = serviceType(params.key) || fail(404, 'Serviço não encontrado.');
    requireAdminOrOwner(user, st.created_by, 'o tipo de serviço');
    const open = db.prepare(`SELECT COUNT(DISTINCT a.id) n FROM appointment_services s JOIN appointments a ON a.id = s.appointment_id
      WHERE s.service_key = ? AND a.status IN ('scheduled','confirmed')`).get(st.key).n;
    if (open && query.get('force') !== '1') {
      fail(409, `"${st.name}" está em ${open} visita(s) em aberto. Elas continuam com esse serviço e o valor já gravado.`);
    }
    tx(() => {
      for (const t of db.prepare("SELECT id, service_prices FROM technicians WHERE service_prices LIKE ?").all(`%"${st.key}"%`)) {
        const prices = pricesOf(t);
        delete prices[st.key];
        db.prepare('UPDATE technicians SET service_prices = ? WHERE id = ?').run(JSON.stringify(prices), t.id);
      }
      db.prepare('DELETE FROM service_types WHERE key = ?').run(st.key);
    });
    return { ok: true, open_appointments: open };
  });

  r.patch('/api/service-types/:key', async ({ req, params }) => {
    const st = serviceType(params.key) || fail(404, 'Serviço não encontrado.');
    const b = await readJson(req);
    if (b.name !== undefined) {
      const name = str(b.name, 'nome do serviço', 60);
      const dup = db.prepare('SELECT 1 FROM service_types WHERE name = ? COLLATE NOCASE AND key <> ?').get(name, st.key);
      if (dup) fail(409, 'Já existe um serviço com esse nome.');
      db.prepare('UPDATE service_types SET name = ? WHERE key = ?').run(name, st.key);
    }
    if (b.active !== undefined) db.prepare('UPDATE service_types SET active = ? WHERE key = ?').run(b.active ? 1 : 0, st.key);
    return { type: serviceType(st.key) };
  });

  // ---------- Técnicos ----------
  r.get('/api/technicians', moneyGuard(() => ({
    technicians: db.prepare(`SELECT t.*,
        (SELECT COUNT(*) FROM appointments a WHERE a.technician_id = t.id AND a.status <> 'canceled') AS appointments_count,
        (SELECT MIN(a.date) FROM appointments a WHERE a.technician_id = t.id AND a.status IN ('scheduled','confirmed') AND a.date >= date('now','localtime')) AS next_date
      FROM technicians t ORDER BY t.active DESC, t.name COLLATE NOCASE`).all().map(techOut),
  })));

  r.post('/api/technicians', moneyGuard(async ({ req, user }) => {
    const p = techPayload(await readJson(req), false);
    const id = insert('technicians', { ...p, created_by: user.id });
    return { technician: techOut(getTech(id)) };
  }));

  r.patch('/api/technicians/:id', moneyGuard(async ({ req, params }) => {
    const id = intId(params.id);
    getTech(id);
    update('technicians', id, techPayload(await readJson(req), true));
    return { technician: techOut(getTech(id)) };
  }));

  r.delete('/api/technicians/:id', ({ params, user }) => {
    const t = getTech(intId(params.id));
    requireAdminOrOwner(user, t.created_by, 'o técnico');
    const n = db.prepare('SELECT COUNT(*) n FROM appointments WHERE technician_id = ?').get(t.id).n;
    if (n) fail(409, `Este técnico tem ${n} agendamento(s) no histórico. Desative-o em vez de excluir, para manter o histórico e os pagamentos.`);
    db.prepare('DELETE FROM technicians WHERE id = ?').run(t.id);
    return { ok: true };
  });

  // ---------- Clientes ----------
  r.get('/api/clients', () => ({
    clients: db.prepare(`SELECT c.*,
        (SELECT COUNT(*) FROM appointments a WHERE a.client_id = c.id AND a.status <> 'canceled') AS appointments_count,
        (SELECT MAX(a.date) FROM appointments a WHERE a.client_id = c.id AND a.status = 'done') AS last_visit
      FROM clients c ORDER BY c.active DESC, c.name COLLATE NOCASE`).all(),
  }));

  r.get('/api/clients/:id/overview', moneyGuard(({ params }) => clientOverview(intId(params.id))));

  // Visitas do cliente em Excel.
  r.get('/api/clients/:id/visits.xlsx', ({ params, res, user }) => {
    const o = clientOverview(intId(params.id));
    const money = canSeeMoney(user); // sem permissão: a planilha sai sem as colunas de valores
    const STATUS_LABEL = { scheduled: 'Agendado', confirmed: 'Confirmado', done: 'Concluído', canceled: 'Cancelado' };
    const buf = buildXlsx([{
      name: 'Visitas',
      title: `Visitas — ${o.client.name}`,
      totals: true,
      columns: [
        { header: 'Data', type: 'date', width: 11 }, { header: 'Horário', width: 12 }, { header: 'Status', width: 12 },
        { header: 'Técnico', width: 24 }, { header: 'Serviços', width: 30 }, { header: 'Placas', width: 26 }, { header: 'Veículos', type: 'int', width: 9 },
        { header: 'Equipamento', width: 22 }, { header: 'Km (só ida)', type: 'decimal', width: 11, sum: false },
        { header: 'Serviços (R$)', type: 'money', width: 13 }, { header: 'Deslocamento (R$)', type: 'money', width: 15 },
        { header: 'Valor considerado', type: 'money', width: 15 }, { header: 'Pago em', type: 'date', width: 11 }, { header: 'Observações', width: 40 },
      ],
      rows: o.appointments.map((a) => [
        a.date, a.start_time ? `${a.start_time}${a.end_time ? '–' + a.end_time : ''}` : 'Dia todo', STATUS_LABEL[a.status] || a.status,
        a.technician_name || '', a.services_label, a.plates.join(', ') || a.vehicles, a.vehicles_count,
        a.model_name ? `${a.model_name}${a.version_text ? ' ' + a.version_text : ''}` : '', a.distance_km,
        a.status === 'canceled' ? null : a.service_cost, a.status === 'canceled' ? null : a.travel_cost,
        a.status === 'canceled' ? null : valueOf(a), a.paid_at, a.notes,
      ]),
    }].map((sheet) => (money ? sheet : {
      ...sheet,
      columns: sheet.columns.filter((c) => c.type !== 'money'),
      rows: sheet.rows.map((row) => row.filter((_, i) => sheet.columns[i].type !== 'money')),
    })));
    const safe = o.client.name.normalize('NFD').replace(/[^\w -]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'cliente';
    res.writeHead(200, {
      'Content-Type': XLSX_MIME, 'Content-Length': buf.length,
      'Content-Disposition': `attachment; filename="visitas-${safe}.xlsx"`, 'Cache-Control': 'no-store',
    });
    res.end(buf);
  });

  r.post('/api/clients', async ({ req, user }) => {
    const p = clientPayload(await readJson(req), false);
    const id = insert('clients', { ...p, created_by: user.id });
    return { client: getClient(id) };
  });

  r.patch('/api/clients/:id', async ({ req, params }) => {
    const id = intId(params.id);
    getClient(id);
    update('clients', id, clientPayload(await readJson(req), true));
    return { client: getClient(id) };
  });

  r.delete('/api/clients/:id', ({ params, user }) => {
    const c = getClient(intId(params.id));
    requireAdminOrOwner(user, c.created_by, 'o cliente');
    const n = db.prepare('SELECT COUNT(*) n FROM appointments WHERE client_id = ?').get(c.id).n;
    if (n) fail(409, `Este cliente tem ${n} agendamento(s) no histórico. Desative-o em vez de excluir.`);
    db.prepare('DELETE FROM clients WHERE id = ?').run(c.id);
    return { ok: true };
  });

  // ---------- Agendamentos ----------
  r.get('/api/appointments', moneyGuard(({ query }) => {
    const where = [];
    const args = [];
    const from = dateOrNull(query.get('from'), 'de');
    const to = dateOrNull(query.get('to'), 'até');
    if (from) { where.push('a.date >= ?'); args.push(from); }
    if (to) { where.push('a.date <= ?'); args.push(to); }
    for (const [param, col] of [['technician', 'a.technician_id'], ['client', 'a.client_id']]) {
      const v = query.get(param);
      if (v) { where.push(`${col} = ?`); args.push(intId(v)); }
    }
    const status = query.get('status');
    if (status) {
      if (!APPT_STATUSES.includes(status)) fail(400, 'Status inválido.');
      where.push('a.status = ?'); args.push(status);
    }
    // pending=1: só as visitas sem baixa (abertas com horário já passado), de qualquer data.
    const pendingOnly = query.get('pending') === '1';
    if (pendingOnly) { where.push("a.status IN ('scheduled','confirmed') AND a.date <= ?"); args.push(new Date().toLocaleDateString('sv-SE')); }
    const now = new Date();
    const rows = db.prepare(`${APPT_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY a.date, a.start_time IS NULL, a.start_time, a.id LIMIT 2000`).all(...args)
      .map((a) => ({ ...a, overdue: isOverdue(a, now) }))
      .filter((a) => !pendingOnly || a.overdue);
    // Conflitos calculados em memória (mesmo técnico, mesmo dia, horários sobrepostos).
    const byKey = new Map();
    for (const a of rows) {
      if (!a.technician_id || a.status === 'canceled') continue;
      const k = `${a.technician_id}|${a.date}`;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(a);
    }
    return {
      appointments: withServices(rows).map((a) => {
        const same = byKey.get(`${a.technician_id}|${a.date}`) || [];
        return { ...a, conflicts: a.status === 'canceled' ? [] : same.filter((o) => o.id !== a.id && overlaps(a, o)).map((o) => ({ id: o.id, start_time: o.start_time, end_time: o.end_time, client_name: o.client_name })) };
      }),
    };
  }));

  r.get('/api/appointments/:id', moneyGuard(({ params }) => {
    const a = withConflicts(getAppt(intId(params.id)));
    return { appointment: { ...a, overdue: isOverdue(a) } };
  }));

  r.post('/api/appointments', moneyGuard(async ({ req, user }) => {
    const b = await readJson(req);
    const next = await buildAppointment(b);
    checkBlocks(next, null, b, user);
    const id = saveAppointment(next, null, user, b.register_firmware);
    return { appointment: withConflicts(getAppt(id)) };
  }));

  r.patch('/api/appointments/:id', moneyGuard(async ({ req, params, user }) => {
    const cur = getAppt(intId(params.id));
    const b = await readJson(req);
    const next = await buildAppointment(b, cur);
    checkBlocks(next, cur, b, user);
    saveAppointment(next, cur, user, b.register_firmware);
    return { appointment: withConflicts(getAppt(cur.id)) };
  }));

  r.delete('/api/appointments/:id', ({ params, user }) => {
    const a = getAppt(intId(params.id));
    requireAdminOrOwner(user, a.created_by, 'o agendamento');
    db.prepare('DELETE FROM appointments WHERE id = ?').run(a.id);
    return { ok: true };
  });

  /**
   * Técnicos sugeridos para um local: ordenados pela distância (por estrada, quando disponível),
   * com custo estimado e a agenda do dia (conflito de horário em destaque).
   */
  r.get('/api/schedule/candidates', moneyGuard(async ({ query }) => {
    const point = parsePoint(`${query.get('lat')},${query.get('lng')}`, 'local');
    const date = dateOrNull(query.get('date'), 'data');
    const slot = { start_time: timeOrNull(query.get('start'), 'início'), end_time: timeOrNull(query.get('end'), 'fim') };
    const exclude = Number(query.get('exclude')) || 0;
    const roundTrip = query.get('round_trip') !== '0';
    // services=chave:qtd,chave:qtd (ou type=chave&vehicles=n, compatibilidade)
    const vehicles = Number(query.get('vehicles')) || 1;
    const wanted = (query.get('services') || (query.get('type') ? `${query.get('type')}:${vehicles}` : ''))
      .split(',').map((p) => p.split(':')).filter(([k]) => k && serviceType(k)).map(([k, q]) => ({ key: k, qty: Number(q) || 1 }));
    const type = wanted.length ? wanted[0].key : null;

    const techs = db.prepare('SELECT * FROM technicians WHERE active = 1').all();
    const located = techs.filter(hasCoords).map((t) => ({ t, straight: straightKm(point, t) })).sort((a, b) => a.straight - b.straight);
    const near = located.slice(0, 12);
    const road = await distancesFrom(point, near.map(({ t }) => ({ lat: t.lat, lng: t.lng })), 'to'); // do técnico até o local
    const dayAppts = date ? db.prepare(`${APPT_SELECT} WHERE a.date = ? AND a.status <> 'canceled' AND a.id <> ? AND a.technician_id IS NOT NULL`).all(date, exclude) : [];

    const describe = (t, km, source, minutes = null) => {
      const busy = dayAppts.filter((a) => a.technician_id === t.id).map((a) => ({
        id: a.id, start_time: a.start_time, end_time: a.end_time, client_name: a.client_name, conflict: overlaps(slot, a),
      }));
      return {
        id: t.id, name: t.name, kind: t.kind, phone: t.phone, address: t.address, lat: t.lat, lng: t.lng, services: t.services,
        price_per_km: t.price_per_km, km, source, minutes,
        ...(() => {
          const prices = pricesOf(t);
          const missing = wanted.filter((w) => !prices[w.key]).map((w) => serviceName(w.key));
          const pricedLines = wanted.filter((w) => prices[w.key]);
          const svc = pricedLines.length ? round2(pricedLines.reduce((sum, w) => sum + serviceCost(prices[w.key].price, prices[w.key].unit, w.qty), 0)) : null;
          const travel = km == null ? null : travelCost(km, t.price_per_km, roundTrip);
          return {
            service_cost: svc, travel_cost: travel, missing_services: missing,
            missing_service_price: missing.length > 0,
            cost: svc == null && travel == null ? null : round2((svc || 0) + (travel || 0)),
          };
        })(),
        busy, conflict: busy.some((x) => x.conflict),
        blocked: date ? blocksHitting(t.id, date, slot).map(describeBlock) : [],
      };
    };
    const list = [
      ...near.map(({ t }, i) => describe(t, road[i].km, road[i].source, road[i].minutes ?? null)),
      ...located.slice(12).map(({ t, straight }) => describe(t, Math.round(straight * 10) / 10, 'straight')),
    ].sort((a, b) => (a.blocked.length > 0) - (b.blocked.length > 0) || a.km - b.km);
    const noLocation = techs.filter((t) => !hasCoords(t)).map((t) => describe(t, null, null));
    return { candidates: list, without_location: noLocation, round_trip: roundTrip };
  }));

  // ---------- Indisponibilidade ----------
  r.get('/api/technician-blocks', ({ query }) => {
    const from = dateOrNull(query.get('from'), 'de');
    const to = dateOrNull(query.get('to'), 'até');
    const where = ['b.deleted_at IS NULL'];
    const args = [];
    if (to) { where.push('b.start_date <= ?'); args.push(to); }
    if (from) { where.push('(b.end_date IS NULL OR b.end_date >= ?)'); args.push(from); }
    const tech = query.get('technician');
    if (tech) { where.push('b.technician_id = ?'); args.push(intId(tech)); }
    const blocks = db.prepare(`SELECT b.*, t.name AS technician_name, u.name AS created_by_name FROM technician_blocks b
      JOIN technicians t ON t.id = b.technician_id LEFT JOIN users u ON u.id = b.created_by
      WHERE ${where.join(' AND ')} ORDER BY b.start_date, t.name`).all(...args);
    return { blocks: blocks.map((b) => ({ ...b, label: describeBlock(b) })) };
  });

  r.post('/api/technician-blocks', async ({ req, user }) => {
    const b = await readJson(req);
    return createBlock(b, user, getTech(intId(b.technician_id)));
  });

  r.delete('/api/technician-blocks/:id', ({ params, user }) => {
    const id = intId(params.id);
    const b = db.prepare('SELECT * FROM technician_blocks WHERE id = ? AND deleted_at IS NULL').get(id) || fail(404, 'Bloqueio não encontrado.');
    db.prepare("UPDATE technician_blocks SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?").run(user.id, b.id);
    return { ok: true };
  });

  // ---------- Alertas para o Agendamento: folgas que caem sobre visitas já marcadas ----------
  r.get('/api/schedule/block-alerts', () => {
    const today = new Date().toLocaleDateString('sv-SE');
    const blocks = db.prepare(`SELECT b.*, u.name AS created_by_name, u.technician_id AS created_by_technician FROM technician_blocks b
      LEFT JOIN users u ON u.id = b.created_by WHERE b.deleted_at IS NULL AND (b.end_date IS NULL OR b.end_date >= ?)`).all(today);
    if (!blocks.length) return { alerts: [] };
    const appts = db.prepare(`${APPT_SELECT} WHERE a.status IN ('scheduled','confirmed') AND a.date >= ? AND a.technician_id IS NOT NULL
      ORDER BY a.date, a.start_time LIMIT 2000`).all(today);
    const alerts = [];
    for (const a of appts) {
      const b = blocks.find((x) => x.technician_id === a.technician_id && blockApplies(x, a.date) && overlaps(a, x));
      if (b) alerts.push({ id: a.id, date: a.date, start_time: a.start_time, end_time: a.end_time, client_name: a.client_name,
        technician_name: a.technician_name, block: describeBlock(b), by_technician: !!b.created_by_technician, created_by_name: b.created_by_name });
    }
    return { alerts: alerts.slice(0, 50) };
  });

  // ---------- Minha agenda (perfil Técnico): só o que é do técnico ligado ao usuário, sem valores ----------
  const myTech = (user) => (user.technician_id ? getTech(user.technician_id) : fail(403, 'Este usuário não está ligado a um técnico.'));
  const ownAppt = (user, id) => {
    const tech = myTech(user);
    const a = getAppt(intId(id));
    if (a.technician_id !== tech.id) fail(404, 'Agendamento não encontrado.');
    return a;
  };

  r.get('/api/my-schedule', ({ query, user }) => {
    const tech = myTech(user);
    const today = new Date().toLocaleDateString('sv-SE');
    const plus = (n) => { const d = new Date(today + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };
    const from = dateOrNull(query.get('from'), 'de') || plus(-7);
    const to = dateOrNull(query.get('to'), 'até') || plus(90);
    const now = new Date();
    const appointments = withServices(db.prepare(`${APPT_SELECT} WHERE a.technician_id = ? AND a.status <> 'canceled' AND a.date BETWEEN ? AND ?
      ORDER BY a.date, a.start_time IS NULL, a.start_time`).all(tech.id, from, to)).map((a) => ({ ...a, overdue: isOverdue(a, now) }));
    const blocks = db.prepare(`SELECT b.*, u.name AS created_by_name FROM technician_blocks b LEFT JOIN users u ON u.id = b.created_by
      WHERE b.technician_id = ? AND b.deleted_at IS NULL AND b.start_date <= ? AND (b.end_date IS NULL OR b.end_date >= ?) ORDER BY b.start_date`)
      .all(tech.id, to, from).map((b) => ({ ...b, label: describeBlock(b), mine: b.created_by === user.id }));
    return hideMoney({ technician: { id: tech.id, name: tech.name }, from, to, appointments, blocks, reasons: BLOCK_REASONS });
  });

  r.get('/api/my-schedule/appointments/:id', ({ params, user }) => {
    const a = ownAppt(user, params.id);
    return hideMoney({ appointment: { ...a, overdue: isOverdue(a) } });
  });

  // Confirmar ou dar baixa (concluir). Não muda data, cliente, serviços nem valores; a observação entra no fim das observações.
  r.post('/api/my-schedule/appointments/:id/status', async ({ req, params, user }) => {
    const cur = ownAppt(user, params.id);
    const b = await readJson(req);
    const today = new Date().toLocaleDateString('sv-SE');
    if (!['confirmed', 'done'].includes(b.status)) fail(400, 'Status inválido.');
    if (cur.status === 'canceled' || cur.status === 'done') fail(400, 'Esta visita já foi concluída ou cancelada. Fale com o Agendamento.');
    if (b.status === 'confirmed' && cur.status !== 'scheduled') fail(400, 'Esta visita já está confirmada.');
    if (b.status === 'done' && cur.date > today) fail(400, 'Só dá para concluir no dia da visita ou depois.');
    const note = text(b.note, 1000);
    const stamp = new Date().toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const notes = note ? `${cur.notes ? cur.notes + '\n' : ''}[${stamp} · ${user.name}] ${note}`.slice(0, 5000) : cur.notes;
    saveAppointment({ ...cur, status: b.status, notes }, cur, user);
    return hideMoney({ appointment: getAppt(cur.id) });
  });

  // Folgas: valem na hora e bloqueiam a agenda (o Agendamento não consegue marcar visita nesse horário; só administrador força).
  r.post('/api/my-schedule/blocks', async ({ req, user }) => {
    const tech = myTech(user);
    const b = await readJson(req);
    if (String(b.start_date || '') < new Date().toLocaleDateString('sv-SE')) fail(400, 'Marque a partir de hoje.');
    return createBlock(b, user, tech);
  });

  r.delete('/api/my-schedule/blocks/:id', ({ params, user }) => {
    const tech = myTech(user);
    const b = db.prepare('SELECT * FROM technician_blocks WHERE id = ? AND deleted_at IS NULL').get(intId(params.id)) || fail(404, 'Folga não encontrada.');
    if (b.technician_id !== tech.id || b.created_by !== user.id) fail(403, 'Você só pode apagar as folgas que você mesmo marcou. Fale com o Agendamento.');
    db.prepare("UPDATE technician_blocks SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?").run(user.id, b.id);
    return { ok: true };
  });

  // ---------- Fechamento mensal ----------
  r.get('/api/schedule/closing', ({ query }) => closingData(query.get('month')));

  // Fechamento em Excel (.xlsx): aba "Resumo" (por técnico) e aba "Visitas" (detalhe).
  r.get('/api/schedule/closing.xlsx', ({ query, res }) => {
    const data = closingData(query.get('month'));
    const [y, m] = data.month.split('-').map(Number);
    const monthName = new Date(y, m - 1, 15).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    const kind = (k) => (k === 'own' ? 'Próprio' : 'Terceirizado');
    const STATUS_LABEL = { scheduled: 'Agendado', confirmed: 'Confirmado', done: 'Concluído', canceled: 'Cancelado' };
    const resumo = {
      name: 'Resumo',
      title: `Fechamento de técnicos — ${monthName}`,
      totals: true,
      columns: [
        { header: 'Técnico', width: 28 }, { header: 'Tipo', width: 13 }, { header: 'Visitas', type: 'int', width: 9 },
        { header: 'Km rodados', type: 'decimal', width: 12 }, { header: 'Serviços', type: 'money', width: 14 },
        { header: 'Deslocamento', type: 'money', width: 14 }, { header: 'Ajustes', type: 'money', width: 13 },
        { header: 'Total', type: 'money', width: 14 }, { header: 'Pago', type: 'money', width: 14 }, { header: 'A pagar', type: 'money', width: 14 },
      ],
      rows: data.groups.map((g) => [g.technician_name, kind(g.technician_kind), g.visits, g.km, g.service, g.travel, g.adjust, g.total, g.paid, g.unpaid]),
    };
    const visitas = {
      name: 'Visitas',
      title: `Visitas do fechamento — ${monthName}`,
      totals: true,
      columns: [
        { header: 'Técnico', width: 24 }, { header: 'Tipo técnico', width: 13 }, { header: 'Data', type: 'date', width: 11 },
        { header: 'Cliente', width: 26 }, { header: 'Serviço', width: 20 }, { header: 'Status', width: 12 }, { header: 'Placas', width: 24 },
        { header: 'Veículos', type: 'int', width: 9 }, { header: 'Km (só ida)', type: 'decimal', width: 11, sum: false },
        { header: 'Ida e volta', width: 10 }, { header: 'R$/km', type: 'money', width: 10, sum: false },
        { header: 'Serviços (detalhe)', width: 46 },
        { header: 'Custo do serviço', type: 'money', width: 15 }, { header: 'Custo do deslocamento', type: 'money', width: 16 },
        { header: 'Estimado', type: 'money', width: 13 }, { header: 'Final', type: 'money', width: 13 },
        { header: 'Valor considerado', type: 'money', width: 15 }, { header: 'Pago em', type: 'date', width: 11 },
      ],
      rows: data.groups.flatMap((g) => g.appointments.map((a) => [
        g.technician_name, kind(g.technician_kind), a.date, a.client_name || '', a.services_label, STATUS_LABEL[a.status] || a.status,
        a.vehicles, a.vehicles_count, a.distance_km, a.round_trip ? 'sim' : 'não', a.price_per_km,
        a.services.map((l) => `${l.name}: ${l.unit === 'visit' ? 'por visita' : `${String(l.quantity).replace('.', ',')} × `}${l.unit_price == null ? 'sem preço' : `R$ ${l.unit_price.toFixed(2).replace('.', ',')}`}${l.cost != null ? ` = R$ ${l.cost.toFixed(2).replace('.', ',')}` : ''}`).join('; '),
        a.service_cost, a.travel_cost, a.estimated_cost, a.final_cost, a.final_cost ?? a.estimated_cost, a.paid_at,
      ])),
    };
    const buf = buildXlsx([resumo, visitas]);
    res.writeHead(200, {
      'Content-Type': XLSX_MIME,
      'Content-Length': buf.length,
      'Content-Disposition': `attachment; filename="fechamento-tecnicos-${data.month}.xlsx"`,
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  });

  /** Fechamento do mês: visitas concluídas ou pagas, agrupadas por técnico. */
  function closingData(monthParam) {
    const month = monthParam || new Date().toLocaleDateString('sv-SE').slice(0, 7);
    const { from, to } = monthRange(month);
    // Entram as visitas concluídas e também qualquer visita já paga (dinheiro pago é gasto do mês, mesmo sem concluir).
    const rows = withServices(db.prepare(`${APPT_SELECT} WHERE (a.status = 'done' OR a.paid_at IS NOT NULL) AND a.date BETWEEN ? AND ? AND a.technician_id IS NOT NULL ORDER BY a.date, a.start_time`).all(from, to));
    const byTech = new Map();
    for (const a of rows) {
      if (!byTech.has(a.technician_id)) {
        byTech.set(a.technician_id, { technician_id: a.technician_id, technician_name: a.technician_name, technician_kind: a.technician_kind,
          visits: 0, not_done: 0, km: 0, total: 0, service: 0, travel: 0, adjust: 0, paid: 0, unpaid: 0, missing_cost: 0, appointments: [] });
      }
      const g = byTech.get(a.technician_id);
      const value = a.final_cost ?? a.estimated_cost;
      g.visits += 1;
      if (a.status !== 'done') g.not_done += 1;
      g.km += (a.distance_km || 0) * (a.round_trip ? 2 : 1);
      if (value == null) g.missing_cost += 1;
      g.total += value || 0;
      g.service += a.service_cost || 0;
      g.travel += a.travel_cost || 0;
      // Diferença entre o custo final combinado e o estimado (extras, descontos).
      if (a.final_cost != null) g.adjust += a.final_cost - (a.estimated_cost || 0);
      if (a.paid_at) g.paid += value || 0; else g.unpaid += value || 0;
      g.appointments.push(a);
    }
    const groups = [...byTech.values()].map((g) => ({ ...g, km: Math.round(g.km * 10) / 10, total: round2(g.total), service: round2(g.service), travel: round2(g.travel), adjust: round2(g.adjust), paid: round2(g.paid), unpaid: round2(g.unpaid) }))
      .sort((a, b) => b.total - a.total);
    return { month, from, to, groups };
  }

  /** Marca como pagas todas as visitas concluídas do técnico no mês (ou só as informadas em ids). */
  r.post('/api/schedule/closing/pay', async ({ req }) => {
    const b = await readJson(req);
    const { from, to } = monthRange(b.month);
    const tid = intId(b.technician_id);
    const paidAt = dateOrNull(b.paid_at, 'data do pagamento') || new Date().toLocaleDateString('sv-SE');
    const { changes } = db.prepare(`UPDATE appointments SET paid_at = ?, updated_at = datetime('now')
      WHERE technician_id = ? AND status = 'done' AND paid_at IS NULL AND date BETWEEN ? AND ?`).run(paidAt, tid, from, to);
    return { ok: true, updated: Number(changes) };
  });
}
