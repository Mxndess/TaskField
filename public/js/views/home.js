import { api } from '../api.js';
import { h, icon, fmtDate, dueStatus, formModal, BOARD_COLORS, PRIORITIES, toast } from '../dom.js';
import { state, refreshBoards, navigate } from '../app.js';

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

export async function renderHome() {
  const [{ cards }] = await Promise.all([api.get('/api/my-tasks'), refreshBoards()]);
  const late = cards.filter((c) => dueStatus(c.due_date) === 'late').length;
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';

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
    h('button', { class: 'board-tile new', onclick: newBoardModal }, icon('plus'), 'Novo quadro'));

  const el = h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', null, `${greet}, ${state.user.name.split(' ')[0]}`),
        h('p', { class: 'sub' }, cards.length
          ? `Você tem ${cards.length} tarefa${cards.length > 1 ? 's' : ''} em aberto${late ? `, ${late} atrasada${late > 1 ? 's' : ''}` : ''}.`
          : 'Nenhuma tarefa pendente atribuída a você.')),
      h('button', { class: 'btn orange', 'data-write': true, onclick: newBoardModal }, icon('plus'), 'Novo quadro')),
    h('div', { class: 'home-grid' },
      h('section', null, h('h2', { style: { marginBottom: '14px' } }, 'Quadros'), boards,
        state.archivedCount > 0 && h('a', { href: '#/archived', class: 'small archived-link' }, icon('archive'),
          `Ver ${state.archivedCount} quadro${state.archivedCount > 1 ? 's' : ''} arquivado${state.archivedCount > 1 ? 's' : ''}`)),
      h('section', { class: 'panel' },
        h('div', { class: 'panel-head' }, icon('tasks'), h('h3', { class: 'grow' }, 'Minhas tarefas'), h('a', { href: '#/tasks', class: 'small' }, 'Ver todas')),
        h('div', { style: { padding: '6px 8px 10px' } },
          cards.length ? cards.slice(0, 8).map(taskRow) : h('div', { class: 'empty' }, 'Tudo em dia ✓')))));
  return { el };
}
