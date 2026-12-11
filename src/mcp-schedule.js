// Ferramentas MCP da agenda de técnicos, clientes, scripts e endereços.
// Como as demais, chamam a API REST internamente (mesmas validações e permissões).
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { db, UPLOAD_DIR } from './db.js';

const STATUS_PT = { scheduled: 'agendado', confirmed: 'confirmado', done: 'concluído', canceled: 'cancelado' };
const STATUS_IN = {
  scheduled: 'scheduled', agendado: 'scheduled', confirmed: 'confirmed', confirmado: 'confirmed',
  done: 'done', concluido: 'done', feito: 'done', canceled: 'canceled', cancelado: 'canceled',
};
const KIND_PT = { own: 'próprio', outsourced: 'terceirizado' };
const KIND_IN = { own: 'own', proprio: 'own', outsourced: 'outsourced', terceirizado: 'outsourced', terceiro: 'outsourced' };
const UNIT_PT = { vehicle: 'por veículo', visit: 'por visita' };
const UNIT_IN = { vehicle: 'vehicle', veiculo: 'vehicle', 'por veiculo': 'vehicle', visit: 'visit', visita: 'visit', 'por visita': 'visit' };
const REASONS = { day_off: 'folga', vacation: 'férias', sick: 'atestado', other_job: 'outro serviço', other: 'outro' };
const REASON_IN = { day_off: 'day_off', folga: 'day_off', vacation: 'vacation', ferias: 'vacation', sick: 'sick', atestado: 'sick', doente: 'sick', other_job: 'other_job', 'outro servico': 'other_job', other: 'other', outro: 'other' };
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
const TEXT_MAX = 1024 * 1024;
const CHUNK = 50000;

const time = (description) => ({ type: 'string', description: `${description} (HH:MM)`, pattern: '^\\d{2}:\\d{2}$' });
const bool = (description) => ({ type: 'boolean', description });
const num = (description) => ({ type: 'number', description });
const today = () => new Date().toLocaleDateString('sv-SE');
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };
const money = (v) => (v == null ? null : Math.round(v * 100) / 100);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)));

export function scheduleTools(tool, { invoke, S, str, strOrNum, date, toolFail, findOne, norm, resolveModel, resolveVersion }) {
  // ---------- Resolução por nome ----------
  const mapIn = (map, v, label) => {
    if (v === undefined || v === null || v === '') return undefined;
    const hit = map[norm(v)];
    if (!hit) toolFail(`${label} inválido: "${v}". Use: ${[...new Set(Object.keys(map))].join(', ')}`);
    return hit;
  };
  const clients = () => db.prepare('SELECT id, name, contact_name FROM clients ORDER BY active DESC, name').all();
  const techs = () => db.prepare('SELECT id, name FROM technicians ORDER BY active DESC, name').all();
  const services = () => db.prepare('SELECT key, name FROM service_types').all();
  const resolveClient = (v) => findOne(clients(), v, 'Cliente', ['name', 'contact_name']);
  const resolveTech = (v) => findOne(techs(), v, 'Técnico', ['name']);
  const resolveService = (v) => {
    const list = services();
    const hit = list.find((s) => s.key === v) || findOne(list.map((s) => ({ ...s, id: s.key })), v, 'Serviço', ['name', 'key']);
    return hit.key;
  };
  /** [{service, quantity?, unit_price?, unit?}] -> formato da API */
  const servicesIn = (arr) => {
    if (arr === undefined) return undefined;
    if (!Array.isArray(arr) || !arr.length) toolFail('Informe pelo menos um serviço.');
    return arr.map((l) => clean({
      key: resolveService(typeof l === 'string' ? l : l.service),
      quantity: l.quantity, unit_price: l.unit_price, unit: mapIn(UNIT_IN, l.unit, 'Cobrança'),
    }));
  };

  /** Endereço digitado -> { address, lat, lng } pelo primeiro resultado da busca (Google, se configurado). */
  async function locate(u, address) {
    const { results } = await invoke(u, 'GET', `/api/geo/search?q=${encodeURIComponent(address)}`);
    if (!results.length) return { address, lat: null, lng: null, located: 'não encontrado no mapa' };
    const r = results[0];
    return { address, lat: r.lat, lng: r.lng, located: `${r.label} (${r.precision === 'exact' ? 'exato' : r.precision === 'street' ? 'rua, número aproximado' : 'aproximado: bairro/cidade'})` };
  }

  // ---------- Formatação ----------
  const apptShort = (a) => clean({
    id: a.id, date: a.date, time: a.start_time ? `${a.start_time}${a.end_time ? '–' + a.end_time : ''}` : 'dia todo',
    status: STATUS_PT[a.status] || a.status, overdue_no_closing: a.overdue || undefined,
    client: a.client_name, technician: a.technician_name, services: a.services_label,
    address: a.address, vehicles: a.vehicles, vehicles_count: a.vehicles_count,
    firmware: a.model_name ? `${a.model_name}${a.version_text ? ' ' + a.version_text : ''}` : undefined,
    estimated_cost: money(a.estimated_cost), final_cost: money(a.final_cost), paid_at: a.paid_at,
    conflicts: a.conflicts?.length ? a.conflicts.map((c) => `#${c.id} ${c.start_time || 'dia todo'} ${c.client_name || ''}`.trim()) : undefined,
  });
  const apptFull = (a) => clean({
    ...apptShort(a),
    client_phone: a.client_phone, client_contact: a.client_contact, technician_phone: a.technician_phone,
    technician_kind: KIND_PT[a.technician_kind],
    service_lines: a.services?.map((l) => clean({ service: l.name, quantity: l.quantity, unit: UNIT_PT[l.unit], unit_price: l.unit_price, cost: money(l.cost) })),
    distance_km: a.distance_km, distance_source: a.distance_source, round_trip: !!a.round_trip, price_per_km: a.price_per_km,
    service_cost: money(a.service_cost), travel_cost: money(a.travel_cost),
    notes: a.notes, created_by: a.created_by_name, completed_at: a.completed_at,
    block_override_by: a.block_override_by_name,
    url_path: '#/schedule',
  });
  const techOut = (t, typeNames) => clean({
    id: t.id, name: t.name, kind: KIND_PT[t.kind], active: !!t.active, phone: t.phone, email: t.email,
    address: t.address, located: t.lat != null, price_per_km: t.price_per_km,
    prices: Object.entries(t.service_prices || {}).map(([k, p]) => `${typeNames[k] || k}: R$ ${p.price} ${UNIT_PT[p.unit] || ''}`.trim()),
    next_visit: t.next_date, visits: t.appointments_count, notes: t.notes,
  });
  const clientOut = (c) => clean({
    id: c.id, name: c.name, active: !!c.active, contact: c.contact_name, phone: c.phone, email: c.email,
    address: c.address, located: c.lat != null, visits: c.appointments_count, last_visit: c.last_visit, notes: c.notes,
  });
  const typeNames = () => Object.fromEntries(services().map((s) => [s.key, s.name]));

  // ---------- Consultas ----------
  tool('list_clients', 'Lista os clientes (contato, telefone, endereço, quantidade de visitas, última visita).',
    S({ query: str('Texto no nome ou contato (opcional)'), include_inactive: bool('Incluir desativados (padrão: não)') }), async (a, u) => {
      const q = norm(a.query);
      return (await invoke(u, 'GET', '/api/clients')).clients
        .filter((c) => (a.include_inactive || c.active) && (!q || norm(c.name).includes(q) || norm(c.contact_name).includes(q)))
        .map(clientOut);
    }, true);

  tool('client_overview', 'Visão completa de um cliente: indicadores do ano, próximas visitas e histórico, placas atendidas (com o último serviço de cada uma), equipamentos e versão de firmware instalada (e se está desatualizada), scripts e custos por mês e por técnico.',
    S({ client: strOrNum('Cliente (nome ou id)'), plate: str('Filtrar o histórico de uma placa (opcional)') }, ['client']), async (a, u) => {
      const o = await invoke(u, 'GET', `/api/clients/${resolveClient(a.client).id}/overview`);
      const plate = a.plate ? String(a.plate).replace(/[^A-Z0-9]/gi, '').toUpperCase() : null;
      const vehicles = o.vehicles.filter((v) => !plate || v.plate.includes(plate));
      return clean({
        client: clientOut({ ...o.client, appointments_count: o.appointments.filter((x) => x.status !== 'canceled').length, last_visit: o.kpis.last_visit }),
        indicators: o.kpis,
        appointments: plate ? undefined : o.appointments.slice(0, 40).map(apptShort),
        vehicles: vehicles.slice(0, plate ? 50 : 100).map((v) => clean({ plate: v.plate, visits: plate ? v.visits : v.visits.length, last: plate ? undefined : v.last })),
        equipment: o.equipment.map((m) => clean({ model: m.model, installed: m.installed && `${m.installed.version} em ${m.installed.date}`, current: m.current, outdated: m.outdated || undefined, visits: m.visits })),
        field_updates: o.field_updates.slice(0, 20).map((f) => `${f.update_date} ${f.model_name} ${f.from_version ? f.from_version + ' → ' : ''}${f.version_text} (${f.quantity ?? '?'} un.)`),
        scripts: o.scripts.map((x) => `${x.model_name} · ${x.name}${x.assigned ? '' : ' (genérico)'}`),
        costs: o.costs,
      });
    }, true);

  tool('list_technicians', 'Lista os técnicos (próprios e terceirizados) com endereço base, valor por km, tabela de preços e próxima visita.',
    S({ query: str('Texto no nome (opcional)'), include_inactive: bool('Incluir desativados (padrão: não)') }), async (a, u) => {
      const q = norm(a.query);
      const names = typeNames();
      return (await invoke(u, 'GET', '/api/technicians')).technicians
        .filter((t) => (a.include_inactive || t.active) && (!q || norm(t.name).includes(q)))
        .map((t) => techOut(t, names));
    }, true);

  tool('list_service_types', 'Tipos de serviço das visitas (instalação, manutenção, etc.).', S({}), async (_, u) =>
    (await invoke(u, 'GET', '/api/service-types')).types.map((t) => clean({ key: t.key, name: t.name, active: t.active === undefined ? undefined : !!t.active })), true);

  tool('list_appointments', 'Agenda de visitas dos técnicos. Padrão: de hoje até 14 dias à frente. Use pending_only para as visitas sem baixa (data já passou e não foram concluídas nem canceladas).',
    S({
      from: date('Início'), to: date('Fim'),
      technician: strOrNum('Técnico (opcional)'), client: strOrNum('Cliente (opcional)'),
      status: str('agendado, confirmado, concluído ou cancelado (opcional)'),
      pending_only: bool('Só visitas sem baixa, de qualquer data'),
    }), async (a, u) => {
      const p = new URLSearchParams();
      if (a.pending_only) p.set('pending', '1');
      else { p.set('from', a.from || today()); p.set('to', a.to || addDays(a.from || today(), 14)); }
      if (a.technician) p.set('technician', resolveTech(a.technician).id);
      if (a.client) p.set('client', resolveClient(a.client).id);
      if (a.status) p.set('status', mapIn(STATUS_IN, a.status, 'Status'));
      const list = (await invoke(u, 'GET', `/api/appointments?${p}`)).appointments;
      return { period: a.pending_only ? 'sem baixa' : { from: p.get('from'), to: p.get('to') }, count: list.length, appointments: list.slice(0, 300).map(apptShort) };
    }, true);

  tool('get_appointment', 'Detalhes de uma visita: serviços e valores, distância, custo, pagamento, conflitos, observações.',
    S({ id: num('Id da visita') }, ['id']), async (a, u) => apptFull((await invoke(u, 'GET', `/api/appointments/${a.id}`)).appointment), true);

  tool('find_address', 'Procura um endereço no mapa (Google, se configurado; senão OpenStreetMap) e devolve coordenadas e precisão.',
    S({ address: str('Endereço ou CEP') }, ['address']), async (a, u) =>
      (await invoke(u, 'GET', `/api/geo/search?q=${encodeURIComponent(a.address)}`)).results, true);

  tool('suggest_technicians', 'Sugere técnicos para uma visita: ordena pela distância por estrada (km e tempo de carro), com custo estimado, agenda do dia, conflitos de horário e indisponibilidade. Informe o cliente (usa o endereço dele) ou um endereço.',
    S({
      client: strOrNum('Cliente (usa o endereço cadastrado)'), address: str('Endereço do serviço (se não usar o do cliente)'),
      date: date('Data da visita (para ver agenda e bloqueios)'), start_time: time('Início'), end_time: time('Fim'),
      services: { type: 'array', description: 'Serviços para estimar o custo', items: { type: 'object', properties: { service: str('Nome ou chave do serviço'), quantity: num('Quantidade (veículos)') }, required: ['service'] } },
      round_trip: bool('Ida e volta (padrão: sim)'), limit: num('Máximo de técnicos (padrão 8)'),
    }), async (a, u) => {
      let point;
      if (a.address) {
        point = await locate(u, a.address);
        if (point.lat == null) toolFail(`Endereço "${a.address}" não encontrado no mapa.`);
      } else if (a.client) {
        const c = db.prepare('SELECT name, address, lat, lng FROM clients WHERE id = ?').get(resolveClient(a.client).id);
        if (c.lat == null) toolFail(`O cliente ${c.name} não tem localização no mapa. Informe o endereço.`);
        point = { address: c.address, lat: c.lat, lng: c.lng };
      } else toolFail('Informe o cliente ou o endereço.');
      const p = new URLSearchParams({ lat: point.lat, lng: point.lng });
      if (a.date) p.set('date', a.date);
      if (a.start_time) p.set('start', a.start_time);
      if (a.end_time) p.set('end', a.end_time);
      if (a.round_trip === false) p.set('round_trip', '0');
      if (a.services?.length) p.set('services', a.services.map((s) => `${resolveService(s.service)}:${s.quantity || 1}`).join(','));
      const r = await invoke(u, 'GET', `/api/schedule/candidates?${p}`);
      return {
        location: point.located || point.address,
        technicians: r.candidates.slice(0, a.limit || 8).map((c) => clean({
          id: c.id, name: c.name, kind: KIND_PT[c.kind], phone: c.phone,
          km: c.km, by: c.source === 'road' ? 'estrada' : 'linha reta', drive_minutes: c.minutes,
          price_per_km: c.price_per_km, service_cost: money(c.service_cost), travel_cost: money(c.travel_cost), total_cost: money(c.cost),
          missing_prices: c.missing_services,
          unavailable: c.blocked?.length ? c.blocked : undefined,
          schedule_that_day: c.busy?.map((b) => `${b.start_time || 'dia todo'}${b.end_time ? '–' + b.end_time : ''} ${b.client_name || ''}${b.conflict ? ' (CONFLITO)' : ''}`.trim()),
        })),
        without_location: r.without_location.map((t) => t.name),
      };
    }, true);

  tool('list_technician_blocks', 'Indisponibilidades dos técnicos (folga, férias, atestado, outro serviço), inclusive recorrentes. Padrão: de hoje a 30 dias.',
    S({ from: date('Início'), to: date('Fim'), technician: strOrNum('Técnico (opcional)') }), async (a, u) => {
      const p = new URLSearchParams({ from: a.from || today(), to: a.to || addDays(a.from || today(), 30) });
      if (a.technician) p.set('technician', resolveTech(a.technician).id);
      return (await invoke(u, 'GET', `/api/technician-blocks?${p}`)).blocks.map((b) => clean({
        id: b.id, technician: b.technician_name, from: b.start_date, to: b.end_date || 'sem fim', description: b.label,
      }));
    }, true);

  tool('monthly_closing', 'Fechamento do mês por técnico: visitas, km, custo de serviços e deslocamento, ajustes, pago e a pagar.',
    S({ month: { type: 'string', description: 'Mês (AAAA-MM). Padrão: mês atual', pattern: '^\\d{4}-\\d{2}$' }, details: bool('Incluir a lista de visitas de cada técnico') }), async (a, u) => {
      const r = await invoke(u, 'GET', `/api/schedule/closing${a.month ? `?month=${a.month}` : ''}`);
      return {
        month: r.month,
        totals: { total: money(r.groups.reduce((s, g) => s + g.total, 0)), paid: money(r.groups.reduce((s, g) => s + g.paid, 0)), unpaid: money(r.groups.reduce((s, g) => s + g.unpaid, 0)) },
        technicians: r.groups.map((g) => clean({
          technician: g.technician_name, kind: KIND_PT[g.technician_kind], visits: g.visits, not_done_but_paid: g.not_done || undefined,
          km: g.km, services: g.service, travel: g.travel, adjustments: g.adjust, total: g.total, paid: g.paid, unpaid: g.unpaid,
          visits_without_cost: g.missing_cost || undefined,
          list: a.details ? g.appointments.map((x) => `#${x.id} ${x.date} ${x.client_name || ''} · ${x.services_label} · R$ ${money(x.final_cost ?? x.estimated_cost) ?? '?'}${x.paid_at ? ' (pago)' : ''}`) : undefined,
        })),
      };
    }, true);

  tool('list_scripts', 'Scripts de equipamento (versões por modelo) e os clientes que usam cada um. Sem cliente = genérico.',
    S({ equipment: strOrNum('Modelo de equipamento (opcional)'), client: str('Cliente, ou "nenhum" para os genéricos (opcional)') }), async (a, u) => {
      const p = new URLSearchParams();
      if (a.equipment) p.set('model_id', resolveModel(a.equipment).id);
      if (a.client) p.set('client_id', ['nenhum', 'none', 'generico'].includes(norm(a.client)) ? 'none' : resolveClient(a.client).id);
      return (await invoke(u, 'GET', `/api/scripts?${p}`)).scripts.map((s) => clean({
        id: s.id, equipment: s.model_name, name: s.name, notes: s.notes,
        clients: s.clients.length ? s.clients.map((c) => c.name) : 'genérico',
        file: s.has_file ? `${s.file_name} (${Math.max(1, Math.round(s.file_size / 1024))} KB)` : 'sem arquivo',
        created_by: s.created_by_name, created_at: s.created_at,
      }));
    }, true);

  tool('read_script_file', `Lê o conteúdo de texto do arquivo de um script (até 1 MB; binários não são lidos). Arquivos grandes vêm em partes de ${CHUNK} caracteres: use offset = next_offset para continuar.`,
    S({ id: num('Id do script (de list_scripts)'), offset: num('Posição inicial (padrão 0)') }, ['id']), async (a, u) => {
      const s = (await invoke(u, 'GET', `/api/scripts/${a.id}`)).script;
      const row = db.prepare('SELECT file_stored FROM equipment_scripts WHERE id = ?').get(s.id);
      const path = row?.file_stored && join(UPLOAD_DIR, row.file_stored);
      if (!path || !existsSync(path)) toolFail('Este script não tem arquivo.');
      if (statSync(path).size > TEXT_MAX) toolFail(`O arquivo tem ${Math.round(s.file_size / 1024)} KB, acima do limite de leitura (1 MB). Baixe pela interface web.`);
      const buf = readFileSync(path);
      if (buf.subarray(0, 8000).includes(0)) toolFail('O arquivo é binário; baixe pela interface web.');
      const text = buf.toString('utf8');
      const from = Math.max(0, Math.floor(a.offset || 0));
      const to = Math.min(text.length, from + CHUNK);
      return clean({
        equipment: s.model_name, script: s.name, file: s.file_name, sha256: s.file_sha256,
        total_chars: text.length, range: text.length > CHUNK ? `${from}-${to}` : undefined,
        next_offset: to < text.length ? to : undefined, content: text.slice(from, to),
      });
    }, true);

  tool('list_brand_assets', 'Marca e materiais (marketing): logos, cores e fontes, modelos, fotos, folhetos e vídeos, com os arquivos de cada um e o link para baixar. Por padrão só os atuais (não obsoletos).',
    S({
      search: str('Texto para buscar no nome, descrição, arquivos ou cores (opcional)'),
      category: str('logo, cores, modelo, foto, folheto, video ou outro (opcional)'),
      equipment: strOrNum('Equipamento ligado ao material (opcional)'),
      include_obsolete: { type: 'boolean', description: 'Incluir materiais obsoletos (padrão: não)' },
    }), async (a, u) => {
      const p = new URLSearchParams();
      if (a.category) {
        const c = norm(a.category);
        const key = Object.entries({ logo: ['logo'], cores: ['cor', 'fonte', 'paleta'], modelo: ['modelo', 'template'], foto: ['foto', 'imagem'],
          folheto: ['folheto', 'catalogo', 'ficha'], video: ['video'], outro: ['outro'] }).find(([, words]) => words.some((w) => c.startsWith(w)))?.[0];
        if (!key) toolFail('Categoria inválida. Use: logo, cores, modelo, foto, folheto, video ou outro.');
        p.set('category', key);
      }
      if (a.equipment) p.set('model_id', resolveModel(a.equipment).id);
      const q = a.search ? norm(a.search) : '';
      return (await invoke(u, 'GET', `/api/brand?${p}`)).assets
        .filter((x) => a.include_obsolete || x.status !== 'obsolete')
        .filter((x) => !q || norm(`${x.name} ${x.description} ${x.files.map((f) => f.name).join(' ')} ${x.colors.map((c) => `${c.name} ${c.hex}`).join(' ')}`).includes(q))
        .map((x) => clean({
          id: x.id, name: x.name, category: x.category_label, status: x.status === 'obsolete' ? 'obsoleto' : 'atual',
          equipment: x.model_name || undefined, description: x.description || undefined,
          colors: x.colors.length ? x.colors.map((c) => `${c.name ? `${c.name}: ` : ''}${c.hex}`) : undefined,
          files: x.files.map((f) => `${f.name} (${f.ext}, ${Math.max(1, Math.round(f.size / 1024))} KB) → baixar em /api/brand/files/${f.id}`),
        }));
    }, true);

  // ---------- Alterações ----------
  const apptSchema = {
    date: date('Data'), start_time: time('Início'), end_time: time('Fim'),
    client: strOrNum('Cliente (o endereço dele vira o local da visita, se não informar address)'),
    technician: strOrNum('Técnico (use suggest_technicians para escolher)'),
    services: { type: 'array', description: 'Serviços. Valor não informado vem da tabela do técnico.', items: { type: 'object', properties: {
      service: str('Nome ou chave do serviço'), quantity: num('Quantidade (veículos)'), unit_price: num('Valor unitário combinado (opcional)'), unit: str('"por veículo" ou "por visita" (opcional)'),
    }, required: ['service'] } },
    address: str('Local da visita, se diferente do endereço do cliente (é localizado no mapa)'),
    vehicles: str('Placas dos veículos'), vehicles_count: num('Quantidade de veículos'),
    equipment: strOrNum('Modelo de equipamento (opcional)'), firmware_version: str('Versão de firmware a instalar (opcional, exige equipment)'),
    round_trip: bool('Cobrar ida e volta (padrão: sim)'), price_per_km: num('Valor por km desta visita (padrão: o do técnico)'),
    notes: str('Observações'),
    force_block: bool('Só administrador ou Acesso total: agendar mesmo com o técnico indisponível'),
  };

  async function apptBody(a, u) {
    const b = {};
    for (const k of ['date', 'start_time', 'end_time', 'vehicles', 'vehicles_count', 'round_trip', 'price_per_km', 'notes', 'force_block']) if (a[k] !== undefined) b[k] = a[k];
    if (a.client !== undefined) b.client_id = a.client ? resolveClient(a.client).id : null;
    if (a.technician !== undefined) b.technician_id = a.technician ? resolveTech(a.technician).id : null;
    if (a.services !== undefined) b.services = servicesIn(a.services);
    let located;
    if (a.address) { const p = await locate(u, a.address); located = p.located; Object.assign(b, { address: p.address, lat: p.lat, lng: p.lng }); }
    if (a.firmware_version) {
      if (!a.equipment) toolFail('Informe o equipment junto com a firmware_version.');
      const { model, version } = resolveVersion(a.equipment, a.firmware_version);
      Object.assign(b, { model_id: model.id, version_id: version.id });
    } else if (a.equipment !== undefined) Object.assign(b, { model_id: a.equipment ? resolveModel(a.equipment).id : null });
    return { b, located };
  }

  tool('create_appointment', 'Agenda uma visita de técnico. Calcula distância e custo automaticamente. Recusa se o técnico estiver indisponível; conflitos de horário são avisados no resultado.',
    S({ ...apptSchema, services: apptSchema.services }, ['date', 'services']), async (a, u) => {
      const { b, located } = await apptBody(a, u);
      const r = await invoke(u, 'POST', '/api/appointments', b);
      return { created: apptFull(r.appointment), location_found: located };
    });

  tool('update_appointment', 'Altera uma visita: remarcar (data/horário), trocar técnico, serviços, status (confirmado, concluído, cancelado), custo final combinado ou pagamento. Envie só o que muda.',
    S({
      id: num('Id da visita'), ...apptSchema,
      status: str('agendado, confirmado, concluído ou cancelado'),
      final_cost: num('Custo final combinado (substitui o estimado no fechamento)'),
      paid: bool('Marcar como paga (true) ou não paga (false)'),
      recalculate_distance: bool('Recalcular a distância pelo mapa'),
    }, ['id']), async (a, u) => {
      const { b, located } = await apptBody(a, u);
      if (a.status !== undefined) b.status = mapIn(STATUS_IN, a.status, 'Status');
      if (a.final_cost !== undefined) b.final_cost = a.final_cost;
      if (a.paid !== undefined) b.paid = a.paid;
      if (a.recalculate_distance) b.recalc = true;
      if (!Object.keys(b).length) toolFail('Nada para alterar.');
      const r = await invoke(u, 'PATCH', `/api/appointments/${a.id}`, b);
      return { updated: apptFull(r.appointment), location_found: located };
    });

  const clientSchema = {
    name: str('Nome do cliente'), contact_name: str('Pessoa de contato'), phone: str('Telefone'), email: str('E-mail'),
    address: str('Endereço (é localizado no mapa)'), notes: str('Observações'),
  };
  async function withLocation(a, u, b) {
    if (!a.address) return null;
    const p = await locate(u, a.address);
    Object.assign(b, { address: p.address, lat: p.lat, lng: p.lng });
    return p.located;
  }

  tool('create_client', 'Cadastra um cliente. O endereço é localizado no mapa automaticamente.',
    S(clientSchema, ['name']), async (a, u) => {
      const b = clean({ name: a.name, contact_name: a.contact_name, phone: a.phone, email: a.email, notes: a.notes });
      const located = await withLocation(a, u, b);
      return { created: clientOut((await invoke(u, 'POST', '/api/clients', b)).client), location_found: located };
    });

  tool('update_client', 'Altera um cliente (dados, endereço ou ativar/desativar). Envie só o que muda.',
    S({ client: strOrNum('Cliente atual (nome ou id)'), ...clientSchema, active: bool('Ativo') }, ['client']), async (a, u) => {
      const id = resolveClient(a.client).id;
      const b = {};
      for (const k of ['name', 'contact_name', 'phone', 'email', 'notes', 'active']) if (a[k] !== undefined) b[k] = a[k];
      const located = await withLocation(a, u, b);
      if (!Object.keys(b).length) toolFail('Nada para alterar.');
      return { updated: clientOut((await invoke(u, 'PATCH', `/api/clients/${id}`, b)).client), location_found: located };
    });

  const techSchema = {
    name: str('Nome'), kind: str('próprio ou terceirizado'), phone: str('Telefone'), email: str('E-mail'),
    address: str('Endereço base, de onde o técnico sai (é localizado no mapa)'), price_per_km: num('Valor por km (R$)'),
    prices: { type: 'array', description: 'Tabela de preços do técnico (substitui os serviços informados; os outros ficam)', items: { type: 'object', properties: {
      service: str('Nome ou chave do serviço'), price: num('Valor (R$); null remove'), unit: str('"por veículo" ou "por visita"'),
    }, required: ['service'] } },
    notes: str('Observações'),
  };
  function pricesIn(list, current = {}) {
    const out = { ...current };
    for (const p of list) {
      const key = resolveService(p.service);
      if (p.price === null || p.price === undefined) delete out[key];
      else out[key] = { price: p.price, unit: mapIn(UNIT_IN, p.unit, 'Cobrança') || current[key]?.unit || 'vehicle' };
    }
    return out;
  }

  tool('create_technician', 'Cadastra um técnico (próprio ou terceirizado) com endereço base, valor por km e tabela de preços.',
    S(techSchema, ['name']), async (a, u) => {
      const b = clean({ name: a.name, kind: mapIn(KIND_IN, a.kind, 'Tipo') || 'outsourced', phone: a.phone, email: a.email, price_per_km: a.price_per_km, notes: a.notes });
      if (a.prices) b.service_prices = pricesIn(a.prices);
      const located = await withLocation(a, u, b);
      return { created: techOut((await invoke(u, 'POST', '/api/technicians', b)).technician, typeNames()), location_found: located };
    });

  tool('update_technician', 'Altera um técnico: dados, endereço base, valor por km, preços de serviços, ou ativar/desativar. Envie só o que muda.',
    S({ technician: strOrNum('Técnico atual (nome ou id)'), ...techSchema, active: bool('Ativo') }, ['technician']), async (a, u) => {
      const id = resolveTech(a.technician).id;
      const b = {};
      for (const k of ['name', 'phone', 'email', 'price_per_km', 'notes', 'active']) if (a[k] !== undefined) b[k] = a[k];
      if (a.kind !== undefined) b.kind = mapIn(KIND_IN, a.kind, 'Tipo');
      if (a.prices) {
        const cur = (await invoke(u, 'GET', '/api/technicians')).technicians.find((t) => t.id === id);
        b.service_prices = pricesIn(a.prices, cur?.service_prices || {});
      }
      const located = await withLocation(a, u, b);
      if (!Object.keys(b).length) toolFail('Nada para alterar.');
      return { updated: techOut((await invoke(u, 'PATCH', `/api/technicians/${id}`, b)).technician, typeNames()), location_found: located };
    });

  tool('add_technician_block', 'Registra indisponibilidade de um técnico (folga, férias, atestado, outro serviço). Pode ser um período ou recorrente em dias da semana. Devolve as visitas já marcadas que caem no bloqueio.',
    S({
      technician: strOrNum('Técnico'), start_date: date('Início'), end_date: date('Fim (padrão: o mesmo dia; recorrente sem fim = sempre)'),
      start_time: time('Hora inicial (vazio = dia todo)'), end_time: time('Hora final'),
      weekdays: { type: 'array', items: { type: 'string' }, description: 'Recorrência: dias da semana (dom, seg, ter, qua, qui, sex, sab)' },
      reason: str('folga, férias, atestado, outro serviço ou outro'), notes: str('Observação'),
    }, ['technician', 'start_date']), async (a, u) => {
      const weekdays = a.weekdays?.map((d) => { const i = WEEKDAYS.indexOf(norm(d).slice(0, 3)); if (i < 0) toolFail(`Dia da semana inválido: ${d}`); return i; });
      const r = await invoke(u, 'POST', '/api/technician-blocks', clean({
        technician_id: resolveTech(a.technician).id, start_date: a.start_date, end_date: a.end_date, start_time: a.start_time, end_time: a.end_time,
        weekdays, reason: mapIn(REASON_IN, a.reason, 'Motivo') || 'other', notes: a.notes,
      }));
      return {
        created: { id: r.block.id, technician: r.block.technician_name, description: r.block.label, from: r.block.start_date, to: r.block.end_date || 'sem fim' },
        visits_to_reschedule: r.conflicts.map((c) => `#${c.id} ${c.date} ${c.start_time || 'dia todo'} ${c.client_name || ''}`.trim()),
      };
    });

  tool('remove_technician_block', 'Remove uma indisponibilidade (id de list_technician_blocks).',
    S({ id: num('Id do bloqueio') }, ['id']), async (a, u) => { await invoke(u, 'DELETE', `/api/technician-blocks/${a.id}`); return { ok: true }; });

  tool('create_script', 'Cadastra uma versão de script de equipamento (ex.: "ScriptHorizonte1.2" do TX-200). Sem clientes = genérico. O arquivo é enviado pela interface web.',
    S({
      equipment: str('Modelo de equipamento (criado se não existir)'), name: str('Nome/versão do script'), notes: str('Observações'),
      clients: { type: 'array', items: { type: ['string', 'number'] }, description: 'Clientes que usam esta versão (opcional)' },
    }, ['equipment', 'name']), async (a, u) => {
      const models = db.prepare('SELECT id, name FROM equipment_models WHERE deleted_at IS NULL').all();
      const hit = models.find((m) => norm(m.name) === norm(a.equipment));
      const b = { name: a.name, notes: a.notes || '', client_ids: (a.clients || []).map((c) => resolveClient(c).id) };
      if (hit) b.model_id = hit.id; else b.new_model_name = a.equipment;
      const s = (await invoke(u, 'POST', '/api/scripts', b)).script;
      return { created: { id: s.id, equipment: s.model_name, name: s.name, clients: s.clients.map((c) => c.name), new_equipment: !hit || undefined }, next_step: 'Envie o arquivo pela tela Scripts do Planner.' };
    });

  tool('update_script', 'Altera um script: nome, observações ou a lista de clientes (substitui a lista; vazia = genérico).',
    S({
      id: num('Id do script'), name: str('Novo nome'), notes: str('Observações'),
      clients: { type: 'array', items: { type: ['string', 'number'] }, description: 'Nova lista de clientes' },
      add_clients: { type: 'array', items: { type: ['string', 'number'] }, description: 'Clientes para acrescentar (mantém os atuais)' },
    }, ['id']), async (a, u) => {
      const b = {};
      if (a.name !== undefined) b.name = a.name;
      if (a.notes !== undefined) b.notes = a.notes;
      if (a.clients) b.client_ids = a.clients.map((c) => resolveClient(c).id);
      if (a.add_clients) {
        const cur = (await invoke(u, 'GET', `/api/scripts/${a.id}`)).script;
        b.client_ids = [...new Set([...(b.client_ids || cur.clients.map((c) => c.id)), ...a.add_clients.map((c) => resolveClient(c).id)])];
      }
      if (!Object.keys(b).length) toolFail('Nada para alterar.');
      const s = (await invoke(u, 'PATCH', `/api/scripts/${a.id}`, b)).script;
      return { updated: { id: s.id, equipment: s.model_name, name: s.name, notes: s.notes, clients: s.clients.length ? s.clients.map((c) => c.name) : 'genérico' } };
    });
}
