// Modal de detalhes da tarefa.
import { api } from '../api.js';
import {
  h, clear, fill, icon, avatar, fmtRelative, fmtSize, openModal, confirmDialog, toast, toastError, PRIORITIES, parseTs,
} from '../dom.js';
import { state, canEdit, canDeleteOwned, hasFullContent } from '../app.js';
import { activityText } from './activity.js';
import { STATUS, sortVersions } from './firmware.js';

/** Converte o detalhe completo da API no resumo usado pelos cartões do quadro. */
export function summarize(d) {
  const c = d.card;
  return {
    id: c.id, column_id: c.column_id, title: c.title, priority: c.priority, start_date: c.start_date,
    due_date: c.due_date, position: c.position, completed_at: c.completed_at,
    has_description: !!c.description, assignees: c.assignees, labels: c.labels,
    checklist_total: d.checklist.length, checklist_done: d.checklist.filter((i) => i.done).length,
    comments_count: d.comments.length, attachments_count: d.attachments.length,
    firmware: d.firmware.map(({ version_id, version, model_id, model_name }) => ({ version_id, version, model_id, model_name })),
  };
}

const IMAGE = /^image\/(png|jpeg|gif|webp)$/;

export function openCardModal({ cardId, board, onChange, onDelete, onClose }) {
  let detail = null;
  let closedSilently = false;

  // Elementos persistentes (não são recriados para não perder o foco)
  const completeBtn = h('button', { class: 'complete-btn', onclick: () => save({ completed: !detail.card.completed_at }) }, icon('check'));
  const titleInput = h('input', {
    class: 'input bare title', maxlength: 300, 'aria-label': 'Título da tarefa',
    onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
    onchange: (e) => { const t = e.target.value.trim(); if (t) save({ title: t }); else e.target.value = detail.card.title; },
  });
  const descInput = h('textarea', {
    class: 'input', placeholder: 'Adicione detalhes, passos, links…', rows: 5,
    onchange: (e) => save({ description: e.target.value }),
  });
  const firmwareEl = h('div');
  let pickerOpen = false;
  let catalog = null;
  const checklistEl = h('div');
  const attachmentsEl = h('div');
  const commentsEl = h('div');
  const activityEl = h('div', { class: 'hidden' });
  const sideEl = h('div', { class: 'card-modal-side' });

  const header = h('div', { class: 'card-modal-head' },
    completeBtn, titleInput,
    h('button', { class: 'icon-btn', 'aria-label': 'Fechar', onclick: () => m.close() }, icon('close')));

  const section = (ico, title, content, right) => h('section', null,
    h('div', { class: 'section-title' }, icon(ico), title, right && h('span', { class: 'right' }, right)), content);

  const activityToggle = h('button', { class: 'btn ghost sm', onclick: () => {
    activityEl.classList.toggle('hidden');
    activityToggle.textContent = activityEl.classList.contains('hidden') ? 'Mostrar' : 'Ocultar';
  } }, 'Mostrar');

  // Sem perfil definido: os campos ficam visíveis, mas desabilitados (fieldset disabled); links de download continuam funcionando.
  const ro = !canEdit();
  if (ro) { titleInput.readOnly = true; completeBtn.disabled = true; }
  const editable = (...children) => h('fieldset', { class: 'readonly', disabled: ro }, ...children);
  const body = h('div', { class: 'card-modal-body' },
    h('div', { class: 'card-modal-main' },
      ro && h('div', { class: 'readonly-note' }, icon('key'), 'Seu usuário ainda não tem perfil de acesso: você pode consultar, mas não alterar. Peça a um administrador.'),
      editable(
        section('text', 'Descrição', descInput),
        section('chip', 'Firmware', firmwareEl),
        section('list', 'Checklist', checklistEl),
        section('clip', 'Anexos', attachmentsEl),
        section('comment', 'Comentários', commentsEl)),
      section('activity', 'Histórico', activityEl, activityToggle)),
    editable(sideEl));

  const m = openModal({
    wide: true,
    autofocus: false,
    header,
    body: h('div', null, h('div', { class: 'loading', style: { height: '240px' } }, h('div', { class: 'spinner' }))),
    onClose: () => onClose?.(closedSilently),
  });

  async function save(patch) {
    try {
      detail = await api.patch(`/api/cards/${cardId}`, patch);
      render();
      onChange(detail);
    } catch (e) { toastError(e); render(); }
  }

  async function call(promise) {
    try {
      detail = await promise;
      render();
      onChange(detail);
      return true;
    } catch (e) { toastError(e); return false; }
  }

  // ---------- Render ----------
  function render() {
    const c = detail.card;
    const done = !!c.completed_at;
    completeBtn.classList.toggle('on', done);
    completeBtn.title = done ? 'Reabrir tarefa' : 'Marcar como concluída';
    if (document.activeElement !== titleInput) titleInput.value = c.title;
    if (document.activeElement !== descInput) descInput.value = c.description;
    renderSide();
    renderFirmware();
    renderChecklist();
    renderAttachments();
    renderComments();
    renderActivity();
  }

  function renderSide() {
    const c = detail.card;
    const cols = [...board.columns].sort((a, b) => a.position - b.position);
    const field = (label, control) => h('div', { class: 'field' }, h('span', null, label), control);

    const assignees = h('div', { class: 'chips' },
      state.users.filter((u) => u.active || c.assignees.includes(u.id)).map((u) => {
        const on = c.assignees.includes(u.id);
        return h('button', { class: `chip-btn${on ? ' on' : ''}`, 'aria-pressed': String(on),
          onclick: () => save({ assignees: on ? c.assignees.filter((x) => x !== u.id) : [...c.assignees, u.id] }) },
        avatar(u, 'sm'), u.name.split(' ')[0]);
      }));

    const labels = h('div', { class: 'chips' },
      board.labels.length ? board.labels.map((l) => {
        const on = c.labels.includes(l.id);
        return h('button', { class: `chip-btn label${on ? ' on' : ''}`, 'aria-pressed': String(on),
          onclick: () => save({ labels: on ? c.labels.filter((x) => x !== l.id) : [...c.labels, l.id] }) },
        h('span', { class: 'sw', style: { background: l.color } }), l.name);
      }) : h('span', { class: 'faint small' }, 'Nenhuma etiqueta no quadro'));

    const creator = state.usersById.get(c.created_by);
    fill(sideEl, 
      field('Coluna', h('select', { class: 'input', onchange: (e) => save({ column_id: Number(e.target.value) }) },
        cols.map((col) => h('option', { value: col.id, selected: col.id === c.column_id }, col.name)))),
      field('Responsáveis', assignees),
      field('Etiquetas', labels),
      field('Prioridade', h('select', { class: 'input', onchange: (e) => save({ priority: Number(e.target.value) }) },
        PRIORITIES.map((p) => h('option', { value: p.v, selected: p.v === c.priority }, p.label)))),
      field('Data de início', h('input', { class: 'input', type: 'date', value: c.start_date || '', onchange: (e) => save({ start_date: e.target.value || null }) })),
      field('Prazo', h('input', { class: 'input', type: 'date', value: c.due_date || '', onchange: (e) => save({ due_date: e.target.value || null }) })),
      h('div', { class: 'faint small', style: { marginTop: '6px' } },
        `Criada ${fmtRelative(c.created_at)}${creator ? ` por ${creator.name}` : ''}`,
        c.completed_at && h('div', null, `Concluída em ${parseTs(c.completed_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`)),
      canDeleteOwned(c.created_by)
        ? h('button', { class: 'btn danger sm', style: { marginTop: 'auto' }, onclick: deleteCard }, icon('trash'), 'Excluir tarefa')
        : canEdit() && h('p', { class: 'faint small', style: { marginTop: 'auto' } }, 'Só quem criou a tarefa ou um administrador pode excluí-la.'),
    );
  }

  function renderFirmware() {
    const linked = detail.firmware;
    const rows = linked.map((f) => h('div', { class: 'fw-link' },
      icon('chip'),
      h('a', { href: `#/firmware/${f.model_id}`, title: 'Abrir página do modelo' }, h('b', null, f.model_name), ' ', h('span', { class: 'mono' }, f.version)),
      h('span', { class: `badge ${STATUS[f.status]?.cls || ''}` }, STATUS[f.status]?.label || f.status),
      !!f.is_current && h('span', { class: 'badge cyan' }, 'Atual'),
      h('button', { class: 'icon-btn', 'data-write': true, style: { marginLeft: 'auto', width: '26px', height: '26px' }, 'aria-label': `Desvincular ${f.model_name} ${f.version}`, title: 'Desvincular',
        onclick: () => call(api.del(`/api/cards/${cardId}/firmware/${f.version_id}`)) }, icon('close'))));

    if (!pickerOpen) {
      fill(firmwareEl, rows,
        h('button', { class: 'btn ghost sm', 'data-write': true, style: { marginTop: linked.length ? '8px' : '0' }, onclick: async () => {
          pickerOpen = true;
          try { catalog = (await api.get('/api/firmware/catalog')).models; } catch (e) { toastError(e); pickerOpen = false; }
          renderFirmware();
        } }, icon('plus'), linked.length ? 'Vincular outra versão' : 'Vincular versão de firmware'));
      return;
    }

    const models = catalog.filter((m) => m.versions.length);
    if (!models.length) {
      fill(firmwareEl, rows, h('div', { class: 'faint small', style: { marginTop: '6px' } },
        'Nenhuma versão cadastrada ainda. ', h('a', { href: '#/firmware' }, 'Cadastre em Firmware'), '.',
        ' ', h('button', { class: 'link-btn', style: { margin: 0 }, onclick: () => { pickerOpen = false; renderFirmware(); } }, 'Cancelar')));
      return;
    }
    const linkedIds = new Set(linked.map((f) => f.version_id));
    const versionSel = h('select', { class: 'input' });
    const fillVersions = (modelId) => {
      const mdl = models.find((x) => x.id === Number(modelId));
      const vs = sortVersions(mdl.versions).filter((v) => !linkedIds.has(v.id));
      fill(versionSel, vs.length
        ? vs.map((v) => h('option', { value: v.id, selected: !!v.is_current }, `${v.version}${v.is_current ? ' (atual)' : ''} · ${STATUS[v.status]?.label || v.status}`))
        : h('option', { value: '' }, 'Todas já vinculadas'));
    };
    const modelSel = h('select', { class: 'input', onchange: (e) => fillVersions(e.target.value) },
      models.map((x) => h('option', { value: x.id }, x.name)));
    fillVersions(models[0].id);

    fill(firmwareEl, rows,
      h('form', { class: 'fw-picker', onsubmit: async (e) => {
        e.preventDefault();
        if (!versionSel.value) return;
        pickerOpen = false;
        await call(api.post(`/api/cards/${cardId}/firmware`, { version_id: Number(versionSel.value) }));
      } },
      modelSel, versionSel,
      h('button', { class: 'btn sm', type: 'submit' }, 'Vincular'),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { pickerOpen = false; renderFirmware(); } }, 'Cancelar')));
  }

  function renderChecklist() {
    const items = detail.checklist;
    const doneCount = items.filter((i) => i.done).length;
    const input = h('input', { class: 'input', placeholder: 'Novo item', maxlength: 500 });
    fill(checklistEl, 
      items.length > 0 && h('div', { class: 'row', style: { marginBottom: '8px' } },
        h('div', { class: 'progress grow' }, h('i', { style: { width: `${Math.round((doneCount / items.length) * 100)}%` } })),
        h('span', { class: 'faint small' }, `${doneCount}/${items.length}`)),
      items.map((it) => h('div', { class: `checklist-item${it.done ? ' done' : ''}` },
        h('input', { type: 'checkbox', checked: !!it.done, 'aria-label': it.text, style: { accentColor: 'var(--blue)', width: '16px', height: '16px', cursor: 'pointer' },
          onchange: (e) => call(api.patch(`/api/checklist/${it.id}`, { done: e.target.checked })) }),
        h('span', { class: 'txt' }, it.text),
        h('button', { class: 'icon-btn', 'aria-label': 'Remover item', onclick: () => call(api.del(`/api/checklist/${it.id}`)) }, icon('trash')))),
      h('form', { class: 'inline-add', onsubmit: async (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        if (await call(api.post(`/api/cards/${cardId}/checklist`, { text }))) checklistEl.querySelector('.inline-add input')?.focus();
      } }, input, h('button', { class: 'btn ghost sm', type: 'submit' }, 'Adicionar')));
  }

  function renderAttachments() {
    const fileInput = h('input', { type: 'file', multiple: true, class: 'hidden', onchange: (e) => upload([...e.target.files]) });
    const drop = h('div', {
      class: 'dropzone', role: 'button', tabindex: '0', 'data-write': true,
      onclick: () => fileInput.click(),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } },
      ondragover: (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); drop.classList.add('over'); } },
      ondragleave: () => drop.classList.remove('over'),
      ondrop: (e) => { e.preventDefault(); drop.classList.remove('over'); upload([...e.dataTransfer.files]); },
    }, 'Arraste arquivos aqui ou clique para enviar (até 50 MB)');

    fill(attachmentsEl, 
      detail.attachments.map((a) => {
        const url = `/api/attachments/${a.id}`;
        const ext = (a.filename.split('.').pop() || '').slice(0, 4);
        return h('div', { class: 'attachment' },
          IMAGE.test(a.mime)
            ? h('img', { class: 'thumb', src: `${url}?inline=1`, alt: '', loading: 'lazy' })
            : h('div', { class: 'thumb' }, ext),
          h('div', { class: 'info' },
            h('a', { href: a.mime === 'application/pdf' || IMAGE.test(a.mime) ? `${url}?inline=1` : url, target: '_blank', rel: 'noopener' }, a.filename),
            h('small', null, `${fmtSize(a.size)} · ${a.user_name || '?'} · ${fmtRelative(a.created_at)}`)),
          h('a', { class: 'icon-btn', href: url, 'aria-label': 'Baixar', title: 'Baixar' }, icon('download')),
          h('button', { class: 'icon-btn', 'aria-label': 'Remover anexo', title: 'Remover', onclick: async () => {
            if (await confirmDialog(`Remover o anexo "${a.filename}"?`, { okText: 'Remover' })) call(api.del(url));
          } }, icon('trash')));
      }),
      drop, fileInput);
  }

  async function upload(files) {
    for (const f of files) {
      if (f.size > 50 * 1024 * 1024) { toastError(new Error(`"${f.name}" passa de 50 MB.`)); continue; }
      await call(api.upload(`/api/cards/${cardId}/attachments`, f));
    }
  }

  function renderComments() {
    const ta = h('textarea', { class: 'input', placeholder: 'Escreva um comentário… (Ctrl+Enter para enviar)', rows: 2, style: { minHeight: '60px' },
      onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit(); } });
    const form = h('form', { class: 'stack', 'data-write': true, style: { gap: '8px', marginTop: '6px' }, onsubmit: async (e) => {
      e.preventDefault();
      const body = ta.value.trim();
      if (body) await call(api.post(`/api/cards/${cardId}/comments`, { body }));
    } }, ta, h('div', null, h('button', { class: 'btn sm', type: 'submit' }, 'Comentar')));

    fill(commentsEl, 
      detail.comments.map((cm) => h('div', { class: 'comment' },
        avatar(state.usersById.get(cm.user_id) || { id: 0, name: cm.user_name || '?' }),
        h('div', { class: 'bubble' },
          h('div', { class: 'who row' }, h('span', null, cm.user_name || 'Usuário removido', h('small', null, fmtRelative(cm.created_at))),
            (cm.user_id === state.user.id || hasFullContent()) &&
              h('button', { class: 'icon-btn', style: { marginLeft: 'auto', width: '24px', height: '24px' }, 'aria-label': 'Excluir comentário', onclick: async () => {
                if (await confirmDialog('Excluir este comentário?', { okText: 'Excluir' })) call(api.del(`/api/comments/${cm.id}`));
              } }, icon('trash'))),
          h('div', { class: 'body' }, cm.body)))),
      form);
  }

  function renderActivity() {
    fill(activityEl, detail.activity.length
      ? detail.activity.map((a) => h('div', { class: 'activity-item' },
        avatar(state.usersById.get(a.user_id) || { id: 0, name: a.user_name || '?' }, 'sm'),
        h('div', { class: 'txt' }, h('b', null, a.user_name || 'Alguém'), ' ', activityText(a), h('span', { class: 'when' }, fmtRelative(a.created_at)))))
      : h('div', { class: 'faint small' }, 'Sem histórico.'));
  }

  async function deleteCard() {
    if (!(await confirmDialog(`Mover a tarefa "${detail.card.title}" para a lixeira? Ela pode ser restaurada (com comentários, checklist e anexos) por 30 dias.`, { okText: 'Mover para a lixeira' }))) return;
    try {
      await api.del(`/api/cards/${cardId}`);
      onDelete(cardId);
      m.close();
      toast('Tarefa movida para a lixeira. Dá para restaurar em "Lixeira" por 30 dias.');
    } catch (e) { toastError(e); }
  }

  // ---------- Carregamento ----------
  api.get(`/api/cards/${cardId}`).then((d) => {
    detail = d;
    const slot = m.modal.children[1];
    fill(slot, body);
    render();
  }).catch((e) => { toastError(e); m.close(); });

  return {
    close: (silent = false) => { closedSilently = silent; m.close(); },
  };
}
