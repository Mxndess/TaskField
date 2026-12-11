// Scripts de equipamento: cada linha é uma versão de script (ex.: ScriptHorizonte1.2) de um equipamento,
// com o arquivo e, opcionalmente, os clientes que usam essa versão.
import { api } from '../api.js';
import {
  h, fill, icon, fmtSize, fmtRelative, formModal, openModal, openMenu, confirmDialog, toast, toastError, debounce, copyWithFeedback,
} from '../dom.js';
import { state, hasFullContent as isAdmin, canEdit, canDeleteOwned } from '../app.js';

const MAX_MB = 50;
const PREVIEW_MAX = 1024 * 1024; // só mostra o conteúdo na tela até 1 MB
const NEW_MODEL = '__new__';

export async function renderScripts() {
  let [{ scripts }, { models }, { clients }] = await Promise.all([api.get('/api/scripts'), api.get('/api/models'), api.get('/api/clients')]);
  let q = '';
  let fModel = '';
  let fClient = '';

  const modelSel = h('select', { class: 'input' });
  const clientSel = h('select', { class: 'input' });
  const listEl = h('div');

  const reload = async () => {
    [{ scripts }, { models }, { clients }] = await Promise.all([api.get('/api/scripts'), api.get('/api/models'), api.get('/api/clients')]);
    render();
  };

  function renderFilters() {
    const usedModels = models.filter((m) => scripts.some((s) => s.model_id === m.id));
    if (fModel && !usedModels.some((m) => String(m.id) === fModel)) fModel = '';
    fill(modelSel, h('option', { value: '' }, 'Todos os equipamentos'),
      usedModels.map((m) => h('option', { value: m.id, selected: String(m.id) === fModel }, m.name)));
    const usedClients = clients.filter((c) => scripts.some((s) => s.clients.some((x) => x.id === c.id)));
    if (fClient && fClient !== 'none' && !usedClients.some((c) => String(c.id) === fClient)) fClient = '';
    fill(clientSel, h('option', { value: '' }, 'Todos os clientes'),
      h('option', { value: 'none', selected: fClient === 'none' }, 'Sem cliente (genérico)'),
      usedClients.map((c) => h('option', { value: c.id, selected: String(c.id) === fClient }, c.name)));
  }

  function render() {
    renderFilters();
    const list = scripts.filter((s) =>
      (!fModel || String(s.model_id) === fModel) &&
      (!fClient || (fClient === 'none' ? !s.clients.length : s.clients.some((c) => String(c.id) === fClient))) &&
      (!q || `${s.model_name} ${s.name} ${s.file_name || ''} ${s.notes} ${s.clients.map((c) => c.name).join(' ')}`.toLowerCase().includes(q)));

    if (!scripts.length) {
      fill(listEl, h('div', { class: 'panel empty' },
        h('p', null, 'Nenhum script cadastrado ainda.'),
        h('p', { class: 'small', style: { margin: '6px 0 14px' } }, 'Cadastre a versão do script (ex.: ScriptHorizonte1.2), escolha o equipamento, envie o arquivo e, se quiser, marque os clientes que usam essa versão.'),
        h('button', { class: 'btn', 'data-write': 'suporte', onclick: () => scriptForm() }, icon('plus'), 'Cadastrar primeiro script')));
      return;
    }
    fill(listEl, h('div', { class: 'panel', style: { overflowX: 'auto' } },
      list.length ? h('table', { class: 'table scripts-table' },
        h('thead', null, h('tr', null,
          h('th', null, 'Equipamento'), h('th', null, 'Script'), h('th', null, 'Clientes'), h('th', null, 'Arquivo'),
          h('th', { class: 'hide-sm' }, 'Cadastrado'), h('th'))),
        h('tbody', null, list.map(row)))
        : h('div', { class: 'empty' }, 'Nenhum script encontrado com esses filtros.')));
  }

  function row(s) {
    return h('tr', null,
      h('td', { style: { whiteSpace: 'nowrap' } }, h('span', { class: 'row', style: { gap: '6px' } }, icon('chip'), s.model_name)),
      h('td', null,
        h('b', { class: 'mono' }, s.name),
        s.notes && h('div', { class: 'faint small script-notes', title: s.notes }, s.notes)),
      h('td', null, s.clients.length
        ? h('div', { class: 'chips' }, s.clients.map((c) => h('span', { class: `badge${c.active ? ' cyan' : ''}`, title: c.active ? '' : 'Cliente inativo' }, c.name)))
        : h('span', { class: 'faint small' }, 'Genérico')),
      h('td', null, fileCell(s)),
      h('td', { class: 'hide-sm faint small', style: { whiteSpace: 'nowrap' } }, s.created_by_name || '—', h('br'), fmtRelative(s.created_at)),
      h('td', { style: { width: '1%' } },
        menuItems(s).some((it) => it && it !== '-') &&
          h('button', { class: 'icon-btn', 'aria-label': 'Opções do script', onclick: (e) => openMenu(e.currentTarget, menuItems(s)) }, icon('dots'))));
  }

  function fileCell(s) {
    if (!s.has_file) {
      return canEdit('suporte')
        ? h('button', { class: 'file-chip empty', onclick: () => pickAndUpload(s) }, icon('plus'), 'Enviar arquivo')
        : h('span', { class: 'faint small' }, 'Sem arquivo');
    }
    return h('div', { class: 'file-chip' },
      icon('code'),
      h('div', { class: 'info' },
        h('a', { href: `/api/scripts/${s.id}/file`, title: `Baixar ${s.file_name}` }, s.file_name),
        h('small', null, `${fmtSize(s.file_size)} · `,
          h('button', { class: 'sha', title: `SHA-256: ${s.file_sha256}\nClique para copiar`, onclick: () => copyWithFeedback(s.file_sha256, null, 'SHA-256 copiado.') },
            `SHA-256 ${s.file_sha256.slice(0, 10)}…`))),
      s.file_size <= PREVIEW_MAX && h('button', { class: 'icon-btn', 'aria-label': 'Ver conteúdo', title: 'Ver conteúdo', onclick: () => preview(s) }, icon('search')),
      h('a', { class: 'icon-btn', href: `/api/scripts/${s.id}/file`, 'aria-label': 'Baixar', title: 'Baixar' }, icon('download')));
  }

  function menuItems(s) {
    const canReplace = isAdmin() || s.created_by === state.user.id;
    return [
      s.has_file && s.file_size <= PREVIEW_MAX && { icon: 'search', label: 'Ver conteúdo', onclick: () => preview(s) },
      s.has_file && { icon: 'download', label: 'Baixar arquivo', onclick: () => { location.href = `/api/scripts/${s.id}/file`; } },
      canEdit('suporte') && s.has_file && '-',
      canEdit('suporte') && { icon: 'edit', label: 'Editar / atribuir clientes', onclick: () => scriptForm(s) },
      canEdit('suporte') && (!s.has_file || canReplace) && { icon: 'clip', label: s.has_file ? 'Substituir arquivo' : 'Enviar arquivo', onclick: () => pickAndUpload(s) },
      isAdmin() && s.has_file && { icon: 'trash', label: 'Remover arquivo', danger: true, onclick: () => removeFile(s) },
      canDeleteOwned(s.created_by, 'suporte') && '-',
      canDeleteOwned(s.created_by, 'suporte') && { icon: 'trash', label: 'Excluir script', danger: true, onclick: () => deleteScript(s) },
    ];
  }

  // ----- Formulário (novo / editar) -----
  function scriptForm(s) {
    const picked = new Set((s?.clients || []).map((c) => c.id));
    const fileInput = h('input', { type: 'file', class: 'input' });
    const newModelInput = h('input', { class: 'input', placeholder: 'Nome do novo equipamento (ex.: TX-200)', autocomplete: 'off' });
    const newModelField = h('label', { class: 'field hidden' }, h('span', null, 'Novo equipamento'), newModelInput);
    const progress = h('div', { class: 'upload-progress hidden' }, h('div', { class: 'progress' }, h('i', { style: { width: '0%' } })), h('small', { class: 'faint' }));
    const setProgress = (frac) => {
      progress.classList.remove('hidden');
      progress.querySelector('i').style.width = `${Math.round(frac * 100)}%`;
      progress.querySelector('small').textContent = `Enviando arquivo… ${Math.round(frac * 100)}%`;
    };

    let cq = '';
    const clientList = h('div', { class: 'check-list' });
    const renderClients = () => {
      const visible = clients.filter((c) => (c.active || picked.has(c.id)) && (!cq || c.name.toLowerCase().includes(cq)));
      fill(clientList, visible.length
        ? visible.map((c) => h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: picked.has(c.id), onchange: (e) => { e.target.checked ? picked.add(c.id) : picked.delete(c.id); counter(); } }),
          c.name, !c.active && h('span', { class: 'faint small' }, '(inativo)')))
        : h('div', { class: 'faint small' }, clients.length ? 'Nenhum cliente encontrado.' : 'Nenhum cliente cadastrado. Cadastre em Campo → Clientes.'));
    };
    const counterEl = h('small', { class: 'faint' });
    const counter = () => { counterEl.textContent = picked.size ? `${picked.size} cliente(s) selecionado(s).` : 'Nenhum marcado: o script fica como genérico (sem cliente).'; };
    renderClients();
    counter();

    const modelOptions = [...models.map((m) => [m.id, m.name]), [NEW_MODEL, '+ Novo equipamento…']];
    formModal({
      title: s ? `Editar script ${s.name}` : 'Novo script',
      submitText: s ? 'Salvar' : 'Cadastrar script',
      fields: [
        { name: 'model_id', label: 'Equipamento', type: 'select', value: s?.model_id ?? (fModel || models[0]?.id || NEW_MODEL), options: modelOptions },
        { name: 'name', label: 'Versão do script', value: s?.name, required: true, placeholder: 'Ex.: ScriptHorizonte1.2' },
        { name: 'notes', label: 'Observações', type: 'textarea', value: s?.notes, placeholder: 'O que muda nesta versão, parâmetros, cuidados…' },
      ],
      extra: (inputs) => {
        const sel = inputs.model_id;
        const sync = () => newModelField.classList.toggle('hidden', sel.value !== NEW_MODEL);
        sel.addEventListener('change', () => { sync(); if (sel.value === NEW_MODEL) newModelInput.focus(); });
        sync();
        // O formulário só é montado depois que extra() retorna: insere o campo logo abaixo do seletor em seguida.
        queueMicrotask(() => sel.closest('.field')?.after(newModelField));
        return [
          h('div', { class: 'field' },
            h('span', null, 'Clientes que usam esta versão'),
            clients.length > 6 && h('input', { class: 'input', type: 'search', placeholder: 'Buscar cliente…', oninput: (e) => { cq = e.target.value.trim().toLowerCase(); renderClients(); } }),
            clientList, counterEl),
          !s && h('label', { class: 'field' }, h('span', null, 'Arquivo do script'), fileInput, h('small', { class: 'faint' }, `Qualquer formato. Até ${MAX_MB} MB.`)),
          progress,
        ];
      },
      onSubmit: async (v) => {
        const payload = { name: v.name, notes: v.notes, client_ids: [...picked] };
        if (v.model_id === NEW_MODEL) {
          if (!newModelInput.value.trim()) throw new Error('Informe o nome do novo equipamento.');
          payload.new_model_name = newModelInput.value.trim();
        } else payload.model_id = Number(v.model_id);

        if (s) {
          await api.patch(`/api/scripts/${s.id}`, payload);
          toast('Script atualizado.');
          return reload();
        }
        const f = fileInput.files[0];
        if (f && f.size > MAX_MB * 1024 * 1024) throw new Error(`"${f.name}" passa de ${MAX_MB} MB.`);
        const { script } = await api.post('/api/scripts', payload);
        if (f) {
          try {
            await api.uploadProgress(`/api/scripts/${script.id}/file`, f, setProgress);
          } catch (e) {
            await reload();
            throw new Error(`Script cadastrado, mas o envio do arquivo falhou: ${e.message} Use o menu do script para tentar de novo.`);
          }
        }
        toast(`Script ${script.name} cadastrado.`);
        await reload();
      },
    });
  }

  function pickAndUpload(s) {
    const input = h('input', { type: 'file' });
    input.addEventListener('change', async () => {
      const f = input.files[0];
      if (!f) return;
      if (f.size > MAX_MB * 1024 * 1024) return toastError(new Error(`"${f.name}" passa de ${MAX_MB} MB.`));
      const t = h('div', { class: 'toast' }, `Enviando ${f.name}… 0%`);
      document.getElementById('toasts').append(t);
      try {
        await api.uploadProgress(`/api/scripts/${s.id}/file`, f, (p) => { t.textContent = `Enviando ${f.name}… ${Math.round(p * 100)}%`; });
        toast('Arquivo enviado.');
        await reload();
      } catch (e) { toastError(e); } finally { t.remove(); }
    });
    input.click();
  }

  async function preview(s) {
    let text;
    try {
      const res = await fetch(`/api/scripts/${s.id}/file`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`Erro ${res.status} ao abrir o arquivo.`);
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.subarray(0, 8000).includes(0)) return toast('Este arquivo é binário: use Baixar para abrir.', 'error');
      text = new TextDecoder('utf-8').decode(buf);
    } catch (e) { return toastError(e); }
    const m = openModal({
      title: `${s.model_name} · ${s.name}`,
      wide: true,
      autofocus: false,
      body: h('div', { class: 'stack' },
        h('div', { class: 'faint small' }, `${s.file_name} · ${fmtSize(s.file_size)}`),
        h('pre', { class: 'script-preview' }, text)),
      footer: [
        h('button', { class: 'btn ghost', onclick: () => copyWithFeedback(text, null, 'Conteúdo copiado.') }, 'Copiar conteúdo'),
        h('a', { class: 'btn ghost', href: `/api/scripts/${s.id}/file` }, icon('download'), 'Baixar'),
        h('button', { class: 'btn', onclick: () => m.close() }, 'Fechar'),
      ],
    });
  }

  async function removeFile(s) {
    if (!(await confirmDialog(`Remover o arquivo "${s.file_name}" do script ${s.name}? O arquivo é apagado na hora e não vai para a lixeira.`, { okText: 'Remover de vez' }))) return;
    try { await api.del(`/api/scripts/${s.id}/file`); await reload(); } catch (e) { toastError(e); }
  }

  async function deleteScript(s) {
    if (!(await confirmDialog(`Mover o script ${s.name} (${s.model_name}) para a lixeira? Ele pode ser restaurado por 30 dias.`, { okText: 'Mover para a lixeira' }))) return;
    try { await api.del(`/api/scripts/${s.id}`); toast('Script movido para a lixeira.'); await reload(); } catch (e) { toastError(e); }
  }

  modelSel.addEventListener('change', () => { fModel = modelSel.value; render(); });
  clientSel.addEventListener('change', () => { fClient = clientSel.value; render(); });

  const el = h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', null, 'Scripts'),
        h('p', { class: 'sub' }, 'Versões de script por equipamento, com o arquivo e os clientes que usam cada uma.')),
      h('button', { class: 'btn orange', 'data-write': 'suporte', onclick: () => scriptForm() }, icon('plus'), 'Novo script')),
    h('div', { class: 'filters report-filters' },
      h('input', { class: 'input search', type: 'search', placeholder: 'Buscar script, cliente, arquivo…',
        oninput: debounce((e) => { q = e.target.value.trim().toLowerCase(); render(); }, 120) }),
      modelSel, clientSel),
    listEl);
  render();
  return { el, refresh: reload }; // refresh: tempo real recarrega os dados sem perder filtros
}
