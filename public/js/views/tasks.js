import { api } from '../api.js';
import { h, icon, todayISO } from '../dom.js';
import { taskRow } from './home.js';

export async function renderTasks() {
  const { cards } = await api.get('/api/my-tasks');
  const today = todayISO();
  const week = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);

  const groups = [
    ['Atrasadas', 'red', cards.filter((c) => c.due_date && c.due_date < today)],
    ['Hoje', 'orange', cards.filter((c) => c.due_date === today)],
    ['Próximos 7 dias', 'cyan', cards.filter((c) => c.due_date > today && c.due_date <= week)],
    ['Mais tarde', '', cards.filter((c) => c.due_date > week)],
    ['Sem prazo', '', cards.filter((c) => !c.due_date)],
  ];

  const el = h('div', { class: 'page', style: { maxWidth: '860px' } },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', null, 'Minhas tarefas'),
        h('p', { class: 'sub' }, 'Tarefas em aberto atribuídas a você em todos os quadros.'))),
    cards.length === 0
      ? h('div', { class: 'panel empty' }, icon('check'), h('p', null, 'Nenhuma tarefa pendente. Bom trabalho!'))
      : h('div', { class: 'panel', style: { padding: '4px 12px 14px' } },
        groups.filter(([, , list]) => list.length).map(([title, color, list]) => [
          h('div', { class: 'group-title' }, title, h('span', { class: `badge ${color}` }, list.length)),
          list.map(taskRow),
        ])));
  return { el };
}
