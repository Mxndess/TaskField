// Quadros arquivados: guardados para sempre, fora do menu, de Minhas tarefas, do calendário e dos relatórios.
import { api } from '../api.js';
import { h, fill, icon, toast, toastError } from '../dom.js';
import { refreshBoards, canEdit } from '../app.js';

export async function renderArchived() {
  const grid = h('div', { class: 'boards-grid' });
  const el = h('div', { class: 'page' },
    h('a', { href: '#/', class: 'small back-link' }, '← Início'),
    h('div', { class: 'page-head', style: { marginTop: '6px' } },
      h('div', { class: 'grow' },
        h('h1', null, 'Quadros arquivados'),
        h('p', { class: 'sub' }, 'Quadros encerrados ficam guardados aqui, com todas as tarefas, comentários e anexos. Eles não aparecem no menu, em Minhas tarefas, no calendário nem nos relatórios, e não são apagados automaticamente.'))),
    grid);

  async function load() {
    const { boards } = await api.get('/api/boards?archived=1');
    fill(grid, boards.length ? boards.map(tile) : h('div', { class: 'panel empty', style: { gridColumn: '1 / -1' } }, 'Nenhum quadro arquivado.'));
  }

  function tile(b) {
    const pct = b.cards_total ? Math.round((b.cards_done / b.cards_total) * 100) : 0;
    return h('div', { class: 'board-tile archived', '--c': b.color },
      h('div', { class: 'row' }, h('h3', { class: 'grow' }, b.name), h('span', { class: 'badge' }, icon('archive'), 'arquivado')),
      b.description && h('p', { class: 'desc' }, b.description),
      h('div', { class: 'progress', title: `${pct}% concluído` }, h('i', { style: { width: `${pct}%` } })),
      h('div', { class: 'meta' }, h('span', null, `${b.cards_done}/${b.cards_total} concluídas`)),
      h('div', { class: 'row', style: { marginTop: '4px' } },
        h('a', { class: 'btn ghost sm', href: `#/board/${b.id}` }, 'Abrir'),
        canEdit('quadros') && h('button', { class: 'btn sm', onclick: () => restore(b) }, 'Restaurar')));
  }

  async function restore(b) {
    try {
      await api.patch(`/api/boards/${b.id}`, { archived: false });
      await refreshBoards();
      toast(`"${b.name}" voltou para o menu.`);
      load();
    } catch (e) { toastError(e); }
  }

  await load();
  return { el };
}
