// Relatórios: indicadores, criadas x concluídas por semana, desempenho por pessoa e quadro, firmware e exportação Excel.
import { api } from '../api.js';
import { h, fill, icon, avatar, fmtDate, todayISO, toastError } from '../dom.js';
import { state } from '../app.js';
import { STATUS } from './firmware.js';

// Paleta validada (scripts/validate_palette.js, modo escuro, superfície #121C22): azul e laranja da marca.
const SERIES = [
  { key: 'created', label: 'Criadas', color: '#0D9488' },
  { key: 'completed', label: 'Concluídas', color: '#E0681C' },
];
const SVGNS = 'http://www.w3.org/2000/svg';

const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const shortDate = (d) => d.slice(8, 10) + '/' + d.slice(5, 7);
const addDaysISO = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv-SE'); };

function presetRange(preset) {
  const t = todayISO();
  const [y, m] = t.split('-').map(Number);
  switch (preset) {
    case '7': return { from: addDaysISO(t, -6), to: t };
    case '90': return { from: addDaysISO(t, -89), to: t };
    case 'month': return { from: `${t.slice(0, 7)}-01`, to: t };
    case 'lastmonth': {
      const first = new Date(y, m - 2, 1);
      const last = new Date(y, m - 1, 0);
      return { from: first.toLocaleDateString('sv-SE'), to: last.toLocaleDateString('sv-SE') };
    }
    case 'year': return { from: `${y}-01-01`, to: t };
    default: return { from: addDaysISO(t, -29), to: t };
  }
}

function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  children.flat().filter(Boolean).forEach((c) => el.append(c));
  return el;
}

/** Escala "limpa" para o eixo Y: retorna [max, passo]. */
function niceScale(max) {
  if (max <= 4) return [Math.max(4, max), 1];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((s) => s * mag).find((s) => s >= raw);
  return [Math.ceil(max / step) * step, step];
}

/** Colunas agrupadas (2 séries) com eixo único, grade discreta e tooltip por semana. */
function weeklyChart(weeks) {
  const wrap = h('div', { class: 'chart' });
  const tip = h('div', { class: 'chart-tip hidden', role: 'status' });
  wrap.append(tip);

  const draw = () => {
    wrap.querySelector('svg')?.remove();
    const W = wrap.clientWidth || 600;
    const H = 240;
    const m = { t: 12, r: 8, b: 26, l: 34 };
    const iw = W - m.l - m.r;
    const ih = H - m.t - m.b;
    const maxV = Math.max(0, ...weeks.flatMap((w) => SERIES.map((s) => w[s.key])));
    const [yMax, step] = niceScale(maxV);
    const y = (v) => m.t + ih - (v / yMax) * ih;
    const band = iw / Math.max(1, weeks.length);
    const barW = Math.max(3, Math.min(24, (band * 0.72 - 2) / 2));
    const labelEvery = Math.ceil(weeks.length / Math.max(1, Math.floor(iw / 52)));

    const root = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Tarefas criadas e concluídas por semana' });
    // Grade e eixo Y
    for (let v = 0; v <= yMax; v += step) {
      root.append(
        svg('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), class: v === 0 ? 'axis' : 'grid' }),
        svg('text', { x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'tick' }, document.createTextNode(String(v))));
    }
    weeks.forEach((w, i) => {
      const cx = m.l + band * i + band / 2;
      const g = svg('g', { class: 'band' });
      const hit = svg('rect', { x: m.l + band * i, y: m.t, width: band, height: ih, class: 'hit' });
      g.append(hit);
      SERIES.forEach((s, si) => {
        const v = w[s.key];
        if (!v) return;
        const x = cx + (si === 0 ? -barW - 1 : 1);
        const top = y(v);
        const hgt = m.t + ih - top;
        const r = Math.min(4, hgt, barW / 2);
        // Topo arredondado (4px), base reta.
        g.append(svg('path', {
          d: `M${x},${m.t + ih} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${m.t + ih} Z`,
          fill: s.color, class: 'bar',
        }));
      });
      if (i % labelEvery === 0) {
        g.append(svg('text', { x: cx, y: H - 8, 'text-anchor': 'middle', class: 'tick' }, document.createTextNode(shortDate(w.week_start))));
      }
      const show = () => {
        g.classList.add('hover');
        fill(tip,
          h('div', { class: 'tip-title' }, `Semana de ${shortDate(w.week_start)} a ${shortDate(w.week_end)}`),
          SERIES.map((s) => h('div', { class: 'tip-row' }, h('i', { style: { background: s.color } }), s.label, h('b', null, w[s.key]))));
        tip.classList.remove('hidden');
        const tx = Math.min(Math.max(cx - tip.offsetWidth / 2, 0), W - tip.offsetWidth);
        tip.style.left = `${tx}px`;
        tip.style.top = `${Math.max(0, y(Math.max(w.created, w.completed)) - tip.offsetHeight - 10)}px`;
      };
      const hide = () => { g.classList.remove('hover'); tip.classList.add('hidden'); };
      hit.addEventListener('mouseenter', show);
      hit.addEventListener('mouseleave', hide);
      root.append(g);
    });
    wrap.prepend(root);
  };

  const ro = new ResizeObserver(() => draw());
  ro.observe(wrap);
  return { el: wrap, destroy: () => ro.disconnect() };
}

export async function renderReports() {
  const filters = { preset: '30', board: '', ...presetRange('30') };
  let chart = null;
  let showTable = false;

  const fromIn = h('input', { class: 'input', type: 'date', value: filters.from, onchange: (e) => { filters.from = e.target.value; load(); } });
  const toIn = h('input', { class: 'input', type: 'date', value: filters.to, onchange: (e) => { filters.to = e.target.value; load(); } });
  const customEl = h('span', { class: 'row hidden' }, fromIn, h('span', { class: 'faint' }, 'até'), toIn);
  const csvLink = h('a', { class: 'btn ghost sm', download: '' }, icon('download'), 'Exportar Excel');
  const body = h('div', { class: 'stack', style: { gap: '20px' } }, h('div', { class: 'loading' }, h('div', { class: 'spinner' })));

  const el = h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', null, 'Relatórios'),
        h('p', { class: 'sub' }, 'Andamento das tarefas e das atualizações de firmware no período.'))),
    h('div', { class: 'filters report-filters' },
      h('select', { class: 'input', 'aria-label': 'Período', onchange: (e) => {
        filters.preset = e.target.value;
        customEl.classList.toggle('hidden', filters.preset !== 'custom');
        if (filters.preset !== 'custom') Object.assign(filters, presetRange(filters.preset));
        fromIn.value = filters.from; toIn.value = filters.to;
        load();
      } },
      [['7', 'Últimos 7 dias'], ['30', 'Últimos 30 dias'], ['90', 'Últimos 90 dias'], ['month', 'Este mês'], ['lastmonth', 'Mês passado'], ['year', 'Este ano'], ['custom', 'Personalizado…']]
        .map(([v, l]) => h('option', { value: v, selected: v === filters.preset }, l))),
      customEl,
      h('select', { class: 'input', 'aria-label': 'Quadro', onchange: (e) => { filters.board = e.target.value; load(); } },
        h('option', { value: '' }, 'Todos os quadros'), state.boards.map((b) => h('option', { value: b.id }, b.name))),
      h('span', { class: 'grow' }),
      csvLink),
    body);

  async function load() {
    const params = new URLSearchParams({ from: filters.from, to: filters.to });
    if (filters.board) params.set('board', filters.board);
    csvLink.href = `/api/reports/report.xlsx?${params}`;
    try {
      const r = await api.get(`/api/reports?${params}`);
      render(r);
    } catch (e) { toastError(e); }
  }

  function kpi(label, value, sub, cls = '') {
    return h('div', { class: `stat ${cls}` }, h('small', null, label), h('b', null, value), sub && h('span', { class: 'faint small' }, sub));
  }

  function render(r) {
    chart?.destroy();
    const k = r.kpis;
    chart = weeklyChart(r.weekly);

    const tableView = h('table', { class: 'table compact' },
      h('thead', null, h('tr', null, h('th', null, 'Semana'), SERIES.map((s) => h('th', { class: 'num' }, s.label)))),
      h('tbody', null, r.weekly.map((w) => h('tr', null,
        h('td', null, `${shortDate(w.week_start)} – ${shortDate(w.week_end)}`),
        SERIES.map((s) => h('td', { class: 'num' }, w[s.key]))))));
    const chartBody = h('div', { class: 'panel-body' }, showTable ? tableView : chart.el);
    const tableBtn = h('button', { class: `btn ghost sm${showTable ? ' active' : ''}`, onclick: () => {
      showTable = !showTable;
      fill(chartBody, showTable ? tableView : chart.el);
      tableBtn.lastChild.textContent = showTable ? 'Ver gráfico' : 'Ver tabela';
    } }, icon(showTable ? 'chart' : 'table'), h('span', null, showTable ? 'Ver gráfico' : 'Ver tabela'));

    const maxDone = Math.max(1, ...r.by_user.map((u) => u.completed));
    const fw = r.firmware;

    fill(body,
      h('div', { class: 'fw-stats kpis' },
        kpi('Criadas no período', k.created),
        kpi('Concluídas no período', k.completed),
        kpi('Em aberto agora', k.open, k.unassigned_open ? `${k.unassigned_open} sem responsável` : 'todas com responsável'),
        h('div', { class: `stat${k.late ? ' alert' : ''}` },
          h('small', null, 'Atrasadas agora'), h('b', null, k.late),
          h('span', { class: 'faint small row', style: { gap: '4px' } }, k.late ? [icon('alert'), 'prazo vencido e não concluídas'] : 'nenhuma atrasada')),
        kpi('Concluídas no prazo', pct(k.on_time_rate), k.on_time_base ? `de ${k.on_time_base} com prazo definido` : 'nenhuma concluída com prazo')),

      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' },
          h('h3', { class: 'grow' }, 'Tarefas criadas e concluídas por semana'),
          h('div', { class: 'legend' }, SERIES.map((s) => h('span', null, h('i', { style: { background: s.color } }), s.label))),
          tableBtn),
        chartBody),

      h('div', { class: 'report-grid tables' },
        h('section', { class: 'panel' },
          h('div', { class: 'panel-head' }, icon('users'), h('h3', null, 'Por pessoa')),
          r.by_user.length ? h('table', { class: 'table compact' },
            h('thead', null, h('tr', null, h('th', null, 'Pessoa'), h('th', { class: 'num' }, 'Em aberto'), h('th', { class: 'num' }, 'Atrasadas'), h('th', null, 'Concluídas no período'), h('th', { class: 'num' }, 'No prazo'))),
            h('tbody', null, r.by_user.map((u) => h('tr', null,
              h('td', null, h('div', { class: 'row' }, avatar(state.usersById.get(u.user_id) || { id: u.user_id, name: u.name }, 'sm'), u.name)),
              h('td', { class: 'num' }, u.open),
              h('td', { class: `num${u.late ? ' late-num' : ''}` }, u.late),
              h('td', null, h('div', { class: 'inline-bar', title: `${u.completed} concluídas` },
                h('i', { style: { width: `${(u.completed / maxDone) * 100}%` } }), h('span', null, u.completed))),
              h('td', { class: 'num' }, pct(u.on_time_rate))))))
            : h('div', { class: 'empty' }, 'Sem dados.')),

        h('section', { class: 'panel' },
          h('div', { class: 'panel-head' }, icon('board'), h('h3', null, 'Por quadro')),
          r.by_board.length ? h('table', { class: 'table compact' },
            h('thead', null, h('tr', null, h('th', null, 'Quadro'), h('th', null, 'Progresso geral'), h('th', { class: 'num' }, 'Abertas'), h('th', { class: 'num' }, 'Atrasadas'), h('th', { class: 'num' }, 'Concl. no período'))),
            h('tbody', null, r.by_board.map((b) => h('tr', null,
              h('td', null, h('a', { href: `#/board/${b.board_id}`, class: 'row', style: { color: 'var(--ice)' } }, h('span', { class: 'dot-sq', style: { background: b.color } }), b.name)),
              h('td', null, h('div', { class: 'row', style: { gap: '8px' } },
                h('div', { class: 'progress', style: { width: '90px' } }, h('i', { style: { width: `${b.total ? (b.done_total / b.total) * 100 : 0}%` } })),
                h('span', { class: 'faint small' }, `${b.done_total}/${b.total}`))),
              h('td', { class: 'num' }, b.open),
              h('td', { class: `num${b.late ? ' late-num' : ''}` }, b.late),
              h('td', { class: 'num' }, b.completed)))))
            : h('div', { class: 'empty' }, 'Nenhum quadro.'))),

      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, icon('chip'), h('h3', { class: 'grow' }, 'Firmware no período'), h('a', { href: '#/firmware', class: 'small' }, 'Abrir Firmware')),
        h('div', { class: 'panel-body stack' },
          h('div', { class: 'fw-stats', style: { marginBottom: 0 } },
            kpi('Atualizações registradas', fw.updates),
            kpi('Equipamentos atualizados', fw.equipment, 'soma das quantidades informadas'),
            kpi('Versões lançadas', fw.releases.length)),
          h('div', { class: 'report-grid' },
            h('div', null,
              h('div', { class: 'section-title' }, 'Atualizações por modelo'),
              fw.by_model.length ? h('table', { class: 'table compact' },
                h('thead', null, h('tr', null, h('th', null, 'Modelo'), h('th', { class: 'num' }, 'Registros'), h('th', { class: 'num' }, 'Equipamentos'))),
                h('tbody', null, fw.by_model.map((mdl) => h('tr', null,
                  h('td', null, h('a', { href: `#/firmware/${mdl.model_id}`, style: { color: 'var(--ice)' } }, mdl.model_name)),
                  h('td', { class: 'num' }, mdl.updates), h('td', { class: 'num' }, mdl.equipment)))))
                : h('div', { class: 'faint small' }, 'Nenhuma atualização registrada no período.')),
            h('div', null,
              h('div', { class: 'section-title' }, 'Versões lançadas'),
              fw.releases.length ? h('div', { class: 'stack', style: { gap: '6px' } }, fw.releases.map((v) => h('a', { class: 'fw-link', href: `#/firmware/${v.model_id}` },
                icon('chip'), h('b', null, v.model_name), h('span', { class: 'mono' }, v.version),
                h('span', { class: `badge ${STATUS[v.status]?.cls || ''}` }, STATUS[v.status]?.label || v.status),
                h('span', { class: 'faint small', style: { marginLeft: 'auto' } }, fmtDate(v.release_date)))))
                : h('div', { class: 'faint small' }, 'Nenhuma versão lançada no período.'))))),
    );
  }

  await load();
  return { el, cleanup: () => chart?.destroy() };
}
