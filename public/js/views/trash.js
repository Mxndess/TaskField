// Lixeira: restaurar (quem pode editar) ou excluir definitivamente (só administrador).
import { api } from '../api.js';
import { h, fill, icon, fmtRelative, parseTs, confirmDialog, toast, toastError } from '../dom.js';
import { refreshBoards, canEdit, canEditBrand, isAdmin } from '../app.js';

const TYPES = {
  board: { icon: 'board', label: 'Quadro' },
  card: { icon: 'tasks', label: 'Tarefa' },
  model: { icon: 'chip', label: 'Modelo de firmware' },
  version: { icon: 'archive', label: 'Versão de firmware' },
  script: { icon: 'code', label: 'Script de equipamento' },
  brand: { icon: 'image', label: 'Material de marca' },
};

function daysLeft(purgeAt) {
  const ms = parseTs(purgeAt) - Date.now();
  const d = Math.max(0, Math.ceil(ms / 864e5));
  return d <= 1 ? 'apagado de vez em menos de 1 dia' : `apagado de vez em ${d} dias`;
}

export async function renderTrash() {
  const listEl = h('div');
  const emptyBtn = h('button', { class: 'btn danger sm hidden', onclick: emptyAll }, icon('trash'), 'Esvaziar lixeira');

  const el = h('div', { class: 'page', style: { maxWidth: '980px' } },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', null, 'Lixeira'),
        h('p', { class: 'sub'}, 'Itens excluídos ficam aqui por 30 dias e podem ser restaurados. Depois disso, são apagados de vez automaticamente.')),
      isAdmin() && emptyBtn),
    h('div', { class: 'panel' }, listEl));

  async function load() {
    const { items } = await api.get('/api/trash');
    emptyBtn.classList.toggle('hidden', !items.length);
    fill(listEl, items.length ? items.map(row) : h('div', { class: 'empty' }, icon('check'), h('p', null, 'A lixeira está vazia.')));
  }

  function row(it) {
    const t = TYPES[it.type];
    const extra = it.type === 'board' && it.children ? ` · com ${it.children} tarefa(s)`
      : it.type === 'model' && it.children ? ` · com ${it.children} versão(ões)`
        : it.type === 'brand' && it.children ? ` · com ${it.children} arquivo(s)` : '';
    const where = it.type === 'card' ? ` · quadro "${it.context}"` : '';
    return h('div', { class: 'trash-item' },
      icon(t.icon),
      h('div', { class: 'info' },
        h('b', null, it.label),
        h('small', null, `${t.label}${where}${extra} · excluído ${fmtRelative(it.deleted_at)}${it.deleted_by_name ? ` por ${it.deleted_by_name}` : ''} · ${daysLeft(it.purge_at)}`)),
      h('div', { class: 'actions' },
        (it.type === 'brand' ? canEditBrand() : canEdit()) && h('button', { class: 'btn sm', onclick: () => restore(it) }, 'Restaurar'),
        isAdmin() && h('button', { class: 'btn danger sm', onclick: () => destroy(it) }, 'Excluir de vez')));
  }

  async function restore(it) {
    try {
      await api.post(`/api/trash/${it.type}/${it.id}/restore`);
      toast(`"${it.label}" restaurado.`);
      if (it.type === 'board' || it.type === 'card') refreshBoards();
      load();
    } catch (e) { toastError(e); }
  }

  async function destroy(it) {
    const what = it.type === 'board' ? ' e todas as tarefas, comentários e anexos dele'
      : it.type === 'model' ? ', todas as versões, scripts, arquivos (.zip e binários) e o histórico de atualizações'
        : it.type === 'version' ? ' e os arquivos (.zip e binário)'
          : it.type === 'script' ? ' e o arquivo do script'
            : it.type === 'brand' ? ' e todos os arquivos do material' : ', com comentários, checklist e anexos';
    if (!(await confirmDialog(`Excluir de vez "${it.label}"${what}? Não será possível recuperar.`, { okText: 'Excluir de vez' }))) return;
    try { await api.del(`/api/trash/${it.type}/${it.id}`); toast('Excluído definitivamente.'); load(); } catch (e) { toastError(e); }
  }

  async function emptyAll() {
    if (!(await confirmDialog('Esvaziar a lixeira? Tudo o que está nela será apagado de vez, inclusive arquivos. Não será possível recuperar.', { okText: 'Esvaziar lixeira' }))) return;
    try { const r = await api.del('/api/trash'); toast(`${r.deleted} item(ns) apagado(s) definitivamente.`); load(); } catch (e) { toastError(e); }
  }

  await load();
  return { el };
}
