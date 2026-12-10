// Visão de quadro (kanban): colunas, cartões, filtros, arrastar e soltar.
import { api } from '../api.js';
import {
  h, clear, fill, icon, avatar, fmtDate, dueStatus, todayISO, openMenu, confirmDialog, formModal,
  openModal, toast, toastError, PRIORITIES, BOARD_COLORS, debounce, fmtRelative,
} from '../dom.js';
import { state, refreshBoards, navigate, canEdit, canDeleteOwned } from '../app.js';
import { colorPicker } from './home.js';
import { openCardModal, summarize } from './card.js';
import { activityText } from './activity.js';

export async function renderBoard(boardId, initialCardId) {
  const data = await api.get(`/api/boards/${boardId}`);
  const filters = { q: '', assignee: '', label: '', priority: '', due: '', firmware: '', showDone: true };
  let addingIn = null;       // coluna com o formulário "nova tarefa" aberto
  let dragCard = null;       // id do cartão sendo arrastado
  let dragCol = null;        // id da coluna sendo arrastada
  let cardModal = null;      // modal de tarefa aberto
  let sidePanelOpen = false;

  const labelsById = () => new Map(data.labels.map((l) => [l.id, l]));
  const sortedColumns = () => [...data.columns].sort((a, b) => a.position - b.position);
  const cardsIn = (colId) => data.cards.filter((c) => c.column_id === colId).sort((a, b) => a.position - b.position);

  // ---------- Cabeçalho ----------
  const titleInput = h('input', {
    class: 'input bare title-input', value: data.board.name, 'aria-label': 'Nome do quadro', readonly: !canEdit(),
    onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { e.target.value = data.board.name; e.target.blur(); } },
    onchange: async (e) => {
      const name = e.target.value.trim();
      if (!name) { e.target.value = data.board.name; return; }
      try { data.board = (await api.patch(`/api/boards/${boardId}`, { name })).board; refreshBoards(); } catch (ex) { toastError(ex); }
    },
  });
  const colorDot = h('span', { class: 'color-dot', style: { background: data.board.color } });
  const activityBtn = h('button', { class: 'btn ghost sm', onclick: () => toggleSidePanel() }, icon('activity'), 'Atividades');

  const head = h('div', { class: 'board-head' },
    colorDot, titleInput, h('div', { class: 'grow' }),
    activityBtn,
    h('button', { class: 'btn ghost sm', 'data-write': true, onclick: manageLabels }, icon('tag'), 'Etiquetas'),
    h('button', { class: 'icon-btn', 'data-write': true, 'aria-label': 'Mais opções', onclick: (e) => openMenu(e.currentTarget, [
      { icon: 'edit', label: 'Editar quadro', onclick: editBoard },
      { icon: 'columns', label: 'Nova coluna', onclick: () => { columnsEl.querySelector('.new-column > .btn')?.click(); } },
      '-',
      { icon: 'archive', label: data.board.archived ? 'Restaurar quadro' : 'Arquivar quadro', onclick: toggleArchive },
      canDeleteOwned(data.board.created_by) && { icon: 'trash', label: 'Excluir quadro', danger: true, onclick: deleteBoard },
    ]) }, icon('dots')));

  // ---------- Filtros ----------
  const clearBtn = h('button', { class: 'btn ghost sm hidden', onclick: () => {
    Object.assign(filters, { q: '', assignee: '', label: '', priority: '', due: '', firmware: '' });
    filterEls.forEach((el) => { el.value = ''; });
    renderColumns();
  } }, icon('close'), 'Limpar');

  const sel = (key, label, options) => h('select', {
    class: 'input', 'aria-label': label, dataset: { key },
    onchange: (e) => { filters[key] = e.target.value; renderColumns(); },
  }, h('option', { value: '' }, label), options.map(([v, l]) => h('option', { value: v }, l)));

  const userOptions = () => [['me', 'Atribuídas a mim'], ['none', 'Sem responsável'],
    ...state.users.filter((u) => u.active && u.id !== state.user.id).map((u) => [String(u.id), u.name])];

  const filterEls = [
    h('input', { class: 'input search', type: 'search', placeholder: 'Buscar tarefas…', dataset: { key: 'q' },
      oninput: debounce((e) => { filters.q = e.target.value.trim().toLowerCase(); renderColumns(); }, 150) }),
    sel('assignee', 'Responsável', userOptions()),
    sel('label', 'Etiqueta', data.labels.map((l) => [String(l.id), l.name])),
    sel('priority', 'Prioridade', PRIORITIES.slice(1).reverse().map((p) => [String(p.v), p.label])),
    sel('due', 'Prazo', [['late', 'Atrasadas'], ['today', 'Hoje'], ['week', 'Próximos 7 dias'], ['none', 'Sem prazo']]),
    sel('firmware', 'Firmware', []),
  ];
  const fwSelect = filterEls[5];
  let fwOptionsKey = '';
  /** Atualiza as opções do filtro de firmware com os modelos vinculados às tarefas do quadro. */
  function refreshFirmwareFilter() {
    const models = new Map();
    data.cards.forEach((c) => c.firmware.forEach((f) => models.set(f.model_id, f.model_name)));
    const list = [...models].sort((a, b) => a[1].localeCompare(b[1]));
    const key = JSON.stringify(list);
    if (key === fwOptionsKey) return;
    fwOptionsKey = key;
    if (filters.firmware.startsWith('m:') && !models.has(Number(filters.firmware.slice(2)))) filters.firmware = '';
    fill(fwSelect, h('option', { value: '' }, 'Firmware'),
      h('option', { value: 'any' }, 'Com firmware vinculado'), h('option', { value: 'none' }, 'Sem firmware'),
      list.map(([id, name]) => h('option', { value: `m:${id}` }, name)));
    fwSelect.value = filters.firmware;
  }
  const showDone = h('label', { class: 'check small' },
    h('input', { type: 'checkbox', checked: true, onchange: (e) => { filters.showDone = e.target.checked; renderColumns(); } }),
    'Mostrar concluídas');
  const filtersBar = h('div', { class: 'filters' }, icon('search'), filterEls, showDone, clearBtn);

  // ---------- Corpo ----------
  const columnsEl = h('div', { class: 'columns' });
  const sidePanel = h('aside', { class: 'side-panel hidden' });
  const body = h('div', { class: 'board-body' }, columnsEl, sidePanel);
  // Aviso de quadro arquivado (com botão para restaurar).
  const archivedBanner = h('div', { class: 'archived-banner hidden' },
    icon('archive'),
    h('span', { class: 'grow' }, 'Este quadro está arquivado. Ele não aparece no menu, em Minhas tarefas, no calendário nem nos relatórios.'),
    h('button', { class: 'btn sm', 'data-write': true, onclick: () => toggleArchive() }, 'Restaurar quadro'));
  const syncArchived = () => archivedBanner.classList.toggle('hidden', !data.board.archived);
  syncArchived();
  const el = h('div', { class: 'board-view' }, head, archivedBanner, filtersBar, body);

  function matches(c) {
    if (!filters.showDone && c.completed_at) return false;
    if (filters.q && !c.title.toLowerCase().includes(filters.q)) return false;
    if (filters.assignee === 'me' && !c.assignees.includes(state.user.id)) return false;
    if (filters.assignee === 'none' && c.assignees.length) return false;
    if (/^\d+$/.test(filters.assignee) && !c.assignees.includes(Number(filters.assignee))) return false;
    if (filters.label && !c.labels.includes(Number(filters.label))) return false;
    if (filters.firmware === 'any' && !c.firmware.length) return false;
    if (filters.firmware === 'none' && c.firmware.length) return false;
    if (filters.firmware.startsWith('m:') && !c.firmware.some((f) => f.model_id === Number(filters.firmware.slice(2)))) return false;
    if (filters.priority && c.priority !== Number(filters.priority)) return false;
    if (filters.due) {
      const t = todayISO();
      const week = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
      if (filters.due === 'none' && c.due_date) return false;
      if (filters.due === 'late' && !(c.due_date && c.due_date < t && !c.completed_at)) return false;
      if (filters.due === 'today' && c.due_date !== t) return false;
      if (filters.due === 'week' && !(c.due_date && c.due_date >= t && c.due_date <= week)) return false;
    }
    return true;
  }

  function cardTile(c) {
    const lmap = labelsById();
    const done = !!c.completed_at;
    const st = dueStatus(c.due_date, done);
    const tile = h('div', {
      class: `card${done ? ' done' : ''}`, draggable: canEdit() ? 'true' : 'false', tabindex: '0', dataset: { id: c.id },
      onclick: () => navigate(`#/board/${boardId}/card/${c.id}`),
      onkeydown: (e) => { if (e.key === 'Enter') navigate(`#/board/${boardId}/card/${c.id}`); },
      ondragstart: (e) => {
        dragCard = c.id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', `card:${c.id}`);
        requestAnimationFrame(() => tile.classList.add('dragging'));
      },
      ondragend: () => { dragCard = null; tile.classList.remove('dragging'); removePlaceholder(); },
    },
    c.labels.length > 0 && h('div', { class: 'card-labels' },
      c.labels.map((id) => lmap.get(id)).filter(Boolean).map((l) => h('span', { class: 'label-chip', '--lc': l.color }, l.name))),
    h('div', { class: 'card-top' },
      h('button', {
        class: `complete-btn${done ? ' on' : ''}`, title: done ? 'Reabrir' : 'Marcar como concluída', 'aria-label': done ? 'Reabrir tarefa' : 'Concluir tarefa',
        onclick: (e) => { e.stopPropagation(); updateCard(c.id, { completed: !done }); },
      }, icon('check')),
      h('div', { class: 'card-title' }, c.title)),
    c.firmware.length > 0 && h('div', { class: 'card-fw' },
      c.firmware.slice(0, 2).map((f) => h('span', { class: 'fw-chip', title: `Firmware ${f.model_name} ${f.version}` }, icon('chip'), `${f.model_name} `, h('b', null, f.version))),
      c.firmware.length > 2 && h('span', { class: 'fw-chip more' }, `+${c.firmware.length - 2}`)),
    h('div', { class: 'card-meta' },
      c.priority > 0 && h('span', { class: `m prio prio-${c.priority}`, title: `Prioridade ${PRIORITIES[c.priority].label}` }, icon('flag'), c.priority >= 3 ? PRIORITIES[c.priority].label : ''),
      c.due_date && h('span', { class: `m due ${st}`, title: 'Prazo' }, icon('clock'), fmtDate(c.due_date)),
      c.has_description && h('span', { class: 'm', title: 'Possui descrição' }, icon('text')),
      c.checklist_total > 0 && h('span', { class: `m${c.checklist_done === c.checklist_total ? ' prio-1' : ''}`, title: 'Checklist' }, icon('list'), `${c.checklist_done}/${c.checklist_total}`),
      c.comments_count > 0 && h('span', { class: 'm', title: 'Comentários' }, icon('comment'), c.comments_count),
      c.attachments_count > 0 && h('span', { class: 'm', title: 'Anexos' }, icon('clip'), c.attachments_count),
      c.assignees.length > 0 && h('span', { class: 'avatars' }, c.assignees.slice(0, 4).map((id) => avatar(state.usersById.get(id), 'sm')))));
    return tile;
  }

  // ---------- Arrastar e soltar ----------
  let placeholder = null;
  function removePlaceholder() { placeholder?.remove(); placeholder = null; }

  function onListDragOver(e, list) {
    if (dragCard == null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!placeholder) placeholder = h('div', { class: 'drop-placeholder' });
    const after = [...list.querySelectorAll('.card:not(.dragging)')].find((el) => {
      const r = el.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    if (after) { if (placeholder.nextSibling !== after) list.insertBefore(placeholder, after); }
    else if (list.lastElementChild !== placeholder) list.append(placeholder);
  }

  function onListDrop(e, list, colId) {
    if (dragCard == null || !placeholder) return;
    e.preventDefault();
    let prevCard = placeholder.previousElementSibling;
    while (prevCard && !prevCard.matches('.card:not(.dragging)')) prevCard = prevCard.previousElementSibling;
    let nextEl = placeholder.nextElementSibling;
    while (nextEl && !nextEl.matches('.card:not(.dragging)')) nextEl = nextEl.nextElementSibling;
    const pos = (el) => data.cards.find((c) => c.id === Number(el.dataset.id))?.position;
    const a = prevCard ? pos(prevCard) : null;
    const b = nextEl ? pos(nextEl) : null;
    const position = a != null && b != null ? (a + b) / 2 : a != null ? a + 1 : b != null ? b - 1 : 1;
    const id = dragCard;
    dragCard = null;
    removePlaceholder();
    const card = data.cards.find((c) => c.id === id);
    if (card.column_id === colId && card.position === position) return;
    updateCard(id, { column_id: colId, position });
  }

  function onColumnsDragOver(e) {
    if (dragCol == null) return;
    e.preventDefault();
    columnsEl.querySelectorAll('.column').forEach((c) => c.classList.remove('drop-left', 'drop-right'));
    const target = [...columnsEl.querySelectorAll('.column:not(.dragging)')].find((c) => {
      const r = c.getBoundingClientRect();
      return e.clientX < r.left + r.width / 2;
    });
    if (target) target.classList.add('drop-left');
    else [...columnsEl.querySelectorAll('.column:not(.dragging)')].pop()?.classList.add('drop-right');
  }

  async function onColumnsDrop(e) {
    if (dragCol == null) return;
    e.preventDefault();
    const cols = sortedColumns().filter((c) => c.id !== dragCol);
    const leftEl = columnsEl.querySelector('.column.drop-left');
    const idx = leftEl ? cols.findIndex((c) => c.id === Number(leftEl.dataset.id)) : cols.length;
    const a = cols[idx - 1]?.position;
    const b = cols[idx]?.position;
    const position = a != null && b != null ? (a + b) / 2 : a != null ? a + 1 : b != null ? b - 1 : 1;
    const id = dragCol;
    dragCol = null;
    const col = data.columns.find((c) => c.id === id);
    col.position = position;
    renderColumns();
    try { await api.patch(`/api/columns/${id}`, { position }); } catch (ex) { toastError(ex); }
  }
  columnsEl.addEventListener('dragover', onColumnsDragOver);
  columnsEl.addEventListener('drop', onColumnsDrop);

  // ---------- Colunas ----------
  function columnEl(col) {
    const all = cardsIn(col.id);
    const visible = all.filter(matches);
    const list = h('div', {
      class: 'card-list',
      ondragover: (e) => onListDragOver(e, list),
      ondragleave: (e) => { if (!list.contains(e.relatedTarget)) removePlaceholder(); },
      ondrop: (e) => onListDrop(e, list, col.id),
    }, visible.map(cardTile));

    const nameEl = h('div', { class: 'name', title: 'Clique duas vezes para renomear', ondblclick: () => { if (canEdit()) renameColumn(col, nameEl); } }, col.name);
    const colHead = h('div', {
      class: 'column-head', draggable: canEdit() ? 'true' : 'false',
      ondragstart: (e) => {
        if (dragCard != null) return;
        dragCol = col.id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', `column:${col.id}`);
        requestAnimationFrame(() => colEl.classList.add('dragging'));
      },
      ondragend: () => { dragCol = null; colEl.classList.remove('dragging'); columnsEl.querySelectorAll('.column').forEach((c) => c.classList.remove('drop-left', 'drop-right')); },
    },
    nameEl,
    h('span', { class: 'count' }, visible.length === all.length ? all.length : `${visible.length}/${all.length}`),
    h('button', { class: 'icon-btn', 'data-write': true, style: { width: '28px', height: '28px' }, 'aria-label': 'Adicionar tarefa', title: 'Adicionar tarefa', onclick: () => { addingIn = col.id; renderColumns(); } }, icon('plus')),
    h('button', { class: 'icon-btn', 'data-write': true, style: { width: '28px', height: '28px' }, 'aria-label': 'Opções da coluna', onclick: (e) => openMenu(e.currentTarget, [
      { icon: 'edit', label: 'Renomear', onclick: () => renameColumn(col, nameEl) },
      { icon: 'check', label: 'Concluir todas', onclick: () => completeAll(col) },
      '-',
      { icon: 'trash', label: 'Excluir coluna', danger: true, onclick: () => deleteColumn(col) },
    ]) }, icon('dots')));

    const colEl = h('section', { class: 'column', dataset: { id: col.id } }, colHead, list, addCardEl(col));
    return colEl;
  }

  function addCardEl(col) {
    if (addingIn !== col.id) {
      return h('div', { class: 'add-card' }, h('button', { class: 'btn ghost sm', onclick: () => { addingIn = col.id; renderColumns(); } }, icon('plus'), 'Adicionar tarefa'));
    }
    const ta = h('textarea', { class: 'input', placeholder: 'Título da tarefa (Enter para salvar)', maxlength: 300,
      onkeydown: (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
        if (e.key === 'Escape') { addingIn = null; renderColumns(); }
      } });
    const form = h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        const title = ta.value.trim();
        if (!title) return;
        ta.disabled = true;
        try {
          const detail = await api.post('/api/cards', { column_id: col.id, title });
          data.cards.push(summarize(detail));
          renderColumns();
          refreshBoards();
        } catch (ex) { toastError(ex); ta.disabled = false; }
      },
    },
    ta,
    h('div', { class: 'row' },
      h('button', { class: 'btn sm', type: 'submit' }, 'Adicionar'),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { addingIn = null; renderColumns(); } }, 'Cancelar')));
    setTimeout(() => ta.focus(), 0);
    return h('div', { class: 'add-card' }, form);
  }

  function newColumnEl() {
    const wrap = h('div', { class: 'new-column' });
    const showButton = () => fill(wrap, h('button', { class: 'btn ghost', onclick: showForm }, icon('plus'), 'Nova coluna'));
    function showForm() {
      const input = h('input', { class: 'input', placeholder: 'Nome da coluna', maxlength: 80, onkeydown: (e) => { if (e.key === 'Escape') showButton(); } });
      fill(wrap, h('form', {
        onsubmit: async (e) => {
          e.preventDefault();
          const name = input.value.trim();
          if (!name) return;
          try {
            const { column } = await api.post(`/api/boards/${boardId}/columns`, { name });
            data.columns.push(column);
            renderColumns();
            columnsEl.scrollLeft = columnsEl.scrollWidth;
          } catch (ex) { toastError(ex); }
        },
      }, input, h('div', { class: 'row' }, h('button', { class: 'btn sm', type: 'submit' }, 'Criar'), h('button', { class: 'btn ghost sm', type: 'button', onclick: showButton }, 'Cancelar'))));
      input.focus();
    }
    showButton();
    return wrap;
  }

  function renderColumns() {
    refreshFirmwareFilter();
    const scroll = columnsEl.scrollLeft;
    const listScroll = new Map([...columnsEl.querySelectorAll('.column')].map((c) => [c.dataset.id, c.querySelector('.card-list').scrollTop]));
    fill(columnsEl, ...sortedColumns().map(columnEl), newColumnEl());
    columnsEl.scrollLeft = scroll;
    columnsEl.querySelectorAll('.column').forEach((c) => { c.querySelector('.card-list').scrollTop = listScroll.get(c.dataset.id) || 0; });
    const active = Object.entries(filters).some(([k, v]) => k !== 'showDone' && v);
    clearBtn.classList.toggle('hidden', !active);
  }

  // ---------- Ações ----------
  async function updateCard(id, patch) {
    const card = data.cards.find((c) => c.id === id);
    const backup = { ...card };
    if ('column_id' in patch) card.column_id = patch.column_id;
    if ('position' in patch) card.position = patch.position;
    if ('completed' in patch) card.completed_at = patch.completed ? new Date().toISOString() : null;
    renderColumns();
    try {
      const detail = await api.patch(`/api/cards/${id}`, patch);
      Object.assign(card, summarize(detail));
      renderColumns();
      if ('completed' in patch) refreshBoards();
    } catch (ex) {
      Object.assign(card, backup);
      renderColumns();
      toastError(ex);
    }
  }

  function renameColumn(col, nameEl) {
    const input = h('input', { class: 'input', value: col.name, maxlength: 80 });
    const finish = async (save) => {
      const name = input.value.trim();
      if (save && name && name !== col.name) {
        try { Object.assign(col, (await api.patch(`/api/columns/${col.id}`, { name })).column); } catch (ex) { toastError(ex); }
      }
      renderColumns();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
    input.addEventListener('blur', () => finish(true), { once: true });
    nameEl.replaceWith(input);
    input.select();
  }

  async function completeAll(col) {
    const open = cardsIn(col.id).filter((c) => !c.completed_at);
    if (!open.length) return toast('Todas as tarefas desta coluna já estão concluídas.');
    if (!(await confirmDialog(`Marcar ${open.length} tarefa(s) de "${col.name}" como concluídas?`, { okText: 'Concluir', danger: false }))) return;
    await Promise.all(open.map((c) => updateCard(c.id, { completed: true })));
  }

  async function deleteColumn(col) {
    if (cardsIn(col.id).length) return toast('Mova ou exclua as tarefas desta coluna antes de excluí-la.', 'error');
    if (!(await confirmDialog(`Excluir a coluna "${col.name}"?`, { okText: 'Excluir' }))) return;
    try {
      await api.del(`/api/columns/${col.id}`);
      data.columns = data.columns.filter((c) => c.id !== col.id);
      renderColumns();
    } catch (ex) { toastError(ex); }
  }

  function editBoard() {
    const picker = colorPicker(data.board.color);
    formModal({
      title: 'Editar quadro',
      fields: [
        { name: 'name', label: 'Nome', value: data.board.name, required: true },
        { name: 'description', label: 'Descrição', type: 'textarea', value: data.board.description },
      ],
      extra: () => h('div', { class: 'field' }, h('span', null, 'Cor'), picker.el),
      onSubmit: async (v) => {
        data.board = (await api.patch(`/api/boards/${boardId}`, { ...v, color: picker.value })).board;
        titleInput.value = data.board.name;
        colorDot.style.background = data.board.color;
        refreshBoards();
      },
    });
  }

  async function toggleArchive() {
    const archived = !data.board.archived;
    if (archived && !(await confirmDialog('Arquivar este quadro? Ele sai do menu, de Minhas tarefas, do calendário e dos relatórios, mas nada é apagado. Para ver ou restaurar depois, use "Arquivados" no menu lateral.', { okText: 'Arquivar', danger: false }))) return;
    try {
      data.board = (await api.patch(`/api/boards/${boardId}`, { archived })).board;
      await refreshBoards();
      syncArchived();
      toast(archived ? 'Quadro arquivado. Ele fica em "Arquivados", no menu lateral.' : 'Quadro restaurado: voltou para o menu.');
      if (archived) navigate('#/archived');
    } catch (ex) { toastError(ex); }
  }

  async function deleteBoard() {
    if (!(await confirmDialog(`Mover o quadro "${data.board.name}" (com todas as tarefas) para a lixeira? Ele pode ser restaurado por 30 dias.`, { okText: 'Mover para a lixeira' }))) return;
    try {
      await api.del(`/api/boards/${boardId}`);
      await refreshBoards();
      toast('Quadro movido para a lixeira. Dá para restaurar em "Lixeira" por 30 dias.');
      navigate('#/');
    } catch (ex) { toastError(ex); }
  }

  function manageLabels() {
    const list = h('div', { class: 'stack' });
    const render = () => {
      fill(list, ...data.labels.map((l) => {
        const name = h('input', { class: 'input', value: l.name, maxlength: 40,
          onchange: async (e) => {
            try { Object.assign(l, (await api.patch(`/api/labels/${l.id}`, { name: e.target.value })).label); renderColumns(); } catch (ex) { toastError(ex); }
          } });
        const sw = h('button', { type: 'button', class: 'swatch', style: { background: l.color, flex: 'none' }, 'aria-label': 'Mudar cor',
          onclick: (e) => openMenu(e.currentTarget, BOARD_COLORS.map((c) => ({ label: c, onclick: async () => {
            try { Object.assign(l, (await api.patch(`/api/labels/${l.id}`, { color: c })).label); render(); renderColumns(); } catch (ex) { toastError(ex); }
          } }))) });
        return h('div', { class: 'row' }, sw, name,
          h('button', { class: 'icon-btn', 'aria-label': 'Excluir etiqueta', onclick: async () => {
            if (!(await confirmDialog(`Excluir a etiqueta "${l.name}"? Ela será removida de todas as tarefas.`, { okText: 'Excluir' }))) return;
            try {
              await api.del(`/api/labels/${l.id}`);
              data.labels = data.labels.filter((x) => x.id !== l.id);
              data.cards.forEach((c) => { c.labels = c.labels.filter((id) => id !== l.id); });
              render(); renderColumns();
            } catch (ex) { toastError(ex); }
          } }, icon('trash')));
      }));
    };
    const newName = h('input', { class: 'input', placeholder: 'Nova etiqueta', maxlength: 40 });
    const add = h('form', { class: 'inline-add', onsubmit: async (e) => {
      e.preventDefault();
      if (!newName.value.trim()) return;
      try {
        const { label } = await api.post(`/api/boards/${boardId}/labels`, { name: newName.value, color: BOARD_COLORS[data.labels.length % BOARD_COLORS.length] });
        data.labels.push(label);
        newName.value = '';
        render();
      } catch (ex) { toastError(ex); }
    } }, newName, h('button', { class: 'btn sm', type: 'submit' }, 'Adicionar'));
    render();
    openModal({ title: 'Etiquetas do quadro', body: h('div', null, list, add), onClose: () => rebuildLabelFilter() });
  }

  function rebuildLabelFilter() {
    const old = filterEls[2];
    const fresh = sel('label', 'Etiqueta', data.labels.map((l) => [String(l.id), l.name]));
    fresh.value = filters.label;
    old.replaceWith(fresh);
    filterEls[2] = fresh;
  }

  async function toggleSidePanel(force) {
    sidePanelOpen = force ?? !sidePanelOpen;
    sidePanel.classList.toggle('hidden', !sidePanelOpen);
    activityBtn.classList.toggle('active', sidePanelOpen);
    if (!sidePanelOpen) return;
    const bodyEl = h('div', { class: 'panel-body' }, h('div', { class: 'spinner' }));
    fill(sidePanel, 
      h('div', { class: 'panel-head' }, icon('activity'), h('h3', { class: 'grow' }, 'Registro de atividades'),
        h('button', { class: 'icon-btn', 'aria-label': 'Fechar', onclick: () => toggleSidePanel(false) }, icon('close'))),
      bodyEl);
    try {
      const { activity } = await api.get(`/api/boards/${boardId}/activity`);
      fill(bodyEl, activity.length ? activity.map((a) => h('div', { class: 'activity-item' },
        avatar(state.usersById.get(a.user_id) || { id: 0, name: a.user_name || '?' }, 'sm'),
        h('div', { class: 'txt' },
          h('b', null, a.user_name || 'Alguém'), ' ', activityText(a),
          a.card_title && [' · ', a.card_id ? h('a', { href: `#/board/${boardId}/card/${a.card_id}` }, a.card_title) : a.card_title],
          h('span', { class: 'when' }, fmtRelative(a.created_at)))))
        : h('div', { class: 'empty' }, 'Nenhuma atividade ainda.'));
    } catch (ex) { toastError(ex); }
  }

  // ---------- Modal da tarefa ----------
  function openCard(cardId) {
    cardModal?.close(true);
    cardModal = openCardModal({
      cardId,
      board: data,
      onChange: (detail) => {
        const s = summarize(detail);
        const i = data.cards.findIndex((c) => c.id === s.id);
        if (i >= 0) data.cards[i] = s; else data.cards.push(s);
        renderColumns();
      },
      onDelete: (id) => {
        data.cards = data.cards.filter((c) => c.id !== id);
        renderColumns();
        refreshBoards();
      },
      onClose: (silent) => {
        cardModal = null;
        if (!silent && location.hash !== `#/board/${boardId}`) history.replaceState(null, '', `#/board/${boardId}`);
        if (sidePanelOpen) toggleSidePanel(true);
      },
    });
  }

  renderColumns();

  return {
    el,
    mounted: () => { if (initialCardId) openCard(initialCardId); },
    update: (cardId) => { if (cardId) openCard(cardId); else cardModal?.close(); },
    cleanup: () => { cardModal?.close(true); },
    // Tempo real: alguém mudou o quadro. Recarrega os dados mantendo filtros e painel abertos.
    refresh: async () => {
      let fresh;
      try { fresh = await api.get(`/api/boards/${boardId}`); } catch (e) { if (e.status === 404) navigate('#/'); return; }
      Object.assign(data, fresh);
      if (document.activeElement !== titleInput) titleInput.value = data.board.name;
      colorDot.style.background = data.board.color;
      rebuildLabelFilter();
      refreshFirmwareFilter();
      renderColumns();
      if (sidePanelOpen) toggleSidePanel(true);
    },
  };
}
