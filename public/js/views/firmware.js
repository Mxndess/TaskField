// Firmware: modelos de equipamento, versões (com .zip do código e binário) e registro de atualizações.
import { api } from '../api.js';
import {
  h, fill, icon, fmtDate, fmtSize, fmtRelative, formModal, openMenu, confirmDialog, toast, toastError, todayISO, debounce, copyWithFeedback,
} from '../dom.js';
import { state, navigate, canEdit, isAdmin, canDeleteOwned } from '../app.js';

const MAX_MB = 300;
export const STATUS = {
  dev: { label: 'Desenvolvimento', cls: '' },
  testing: { label: 'Em teste', cls: 'orange' },
  stable: { label: 'Estável', cls: 'green' },
  deprecated: { label: 'Obsoleta', cls: 'red' },
};
const statusBadge = (s) => h('span', { class: `badge ${STATUS[s]?.cls || ''}` }, STATUS[s]?.label || s);

/** Ordena versões: data de lançamento (mais recente primeiro), depois número de versão. */
export function sortVersions(list) {
  return [...list].sort((a, b) =>
    (b.release_date || '').localeCompare(a.release_date || '') ||
    b.version.localeCompare(a.version, undefined, { numeric: true, sensitivity: 'base' }));
}

// ---------- Formulário de modelo ----------
function modelForm(model, onSaved) {
  formModal({
    title: model ? 'Editar modelo' : 'Novo modelo de equipamento',
    submitText: model ? 'Salvar' : 'Criar modelo',
    fields: [
      { name: 'name', label: 'Nome do modelo', value: model?.name, required: true, placeholder: 'Ex.: G40 Pro' },
      { name: 'manufacturer', label: 'Fabricante', value: model?.manufacturer, placeholder: 'Opcional' },
      { name: 'category', label: 'Categoria', value: model?.category, placeholder: 'Ex.: Rastreador, MDVR, Câmera DMS' },
      { name: 'description', label: 'Descrição', type: 'textarea', value: model?.description, placeholder: 'Detalhes de hardware, observações…' },
    ],
    onSubmit: async (v) => {
      const res = model ? await api.patch(`/api/models/${model.id}`, v) : await api.post('/api/models', v);
      toast(model ? 'Modelo atualizado.' : 'Modelo criado.');
      onSaved(res.model);
    },
  });
}

// ---------- Lista de modelos ----------
export async function renderFirmwareList() {
  const { models } = await api.get('/api/models');
  let q = '';
  const grid = h('div', { class: 'boards-grid' });

  const render = () => {
    const list = models.filter((m) => !q || `${m.name} ${m.manufacturer} ${m.category}`.toLowerCase().includes(q));
    fill(grid,
      list.map((m) => h('a', { class: 'board-tile model-tile', href: `#/firmware/${m.id}`, '--c': 'var(--cyan)' },
        h('div', { class: 'row' }, icon('chip'), h('h3', { class: 'grow' }, m.name)),
        (m.manufacturer || m.category) && h('p', { class: 'desc' }, [m.manufacturer, m.category].filter(Boolean).join(' · ')),
        h('div', { class: 'current-version' },
          h('small', null, 'Versão atual'),
          m.current_version ? h('b', null, m.current_version) : h('span', { class: 'faint' }, 'não definida')),
        h('div', { class: 'meta' },
          h('span', null, `${m.versions_count} ${m.versions_count === 1 ? 'versão' : 'versões'}` +
            (m.last_update ? ` · última atualização em campo: ${fmtDate(m.last_update)}` : ''))))),
      !q && h('button', { class: 'board-tile new', onclick: () => modelForm(null, (m) => navigate(`#/firmware/${m.id}`)) }, icon('plus'), 'Novo modelo'),
      q && !list.length && h('div', { class: 'empty' }, 'Nenhum modelo encontrado.'));
  };

  const el = h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', null, 'Firmware'),
        h('p', { class: 'sub' }, 'Modelos de equipamento, versões de firmware, código-fonte e histórico de atualizações.')),
      h('input', { class: 'input', type: 'search', placeholder: 'Buscar modelo…', style: { width: '220px' },
        oninput: debounce((e) => { q = e.target.value.trim().toLowerCase(); render(); }, 120) }),
      h('button', { class: 'btn orange', 'data-write': 'suporte', onclick: () => modelForm(null, (m) => navigate(`#/firmware/${m.id}`)) }, icon('plus'), 'Novo modelo')),
    models.length ? grid : h('div', { class: 'panel empty' },
      h('p', null, 'Nenhum modelo cadastrado ainda.'),
      h('p', { class: 'small', style: { margin: '6px 0 14px' } }, 'Comece criando um modelo (ex.: G40 Pro) e depois cadastre as versões de firmware dele.'),
      h('button', { class: 'btn', 'data-write': 'suporte', onclick: () => modelForm(null, (m) => navigate(`#/firmware/${m.id}`)) }, icon('plus'), 'Criar primeiro modelo')));
  render();
  return { el };
}

// ---------- Detalhe do modelo ----------
export async function renderFirmwareModel(modelId) {
  let data = await api.get(`/api/models/${modelId}`);
  const loadBrand = () => api.get(`/api/brand?model_id=${modelId}`).then((r) => r.assets).catch(() => []);
  let brand = await loadBrand();
  let tab = 'versions';
  const expanded = new Set();

  const headEl = h('div');
  const statsEl = h('div', { class: 'fw-stats' });
  const tabsEl = h('div', { class: 'tabs' });
  const contentEl = h('div');
  const el = h('div', { class: 'page' }, headEl, statsEl, tabsEl, contentEl);

  const reload = async () => { [data, brand] = await Promise.all([api.get(`/api/models/${modelId}`), loadBrand()]); render(); };
  const current = () => data.versions.find((v) => v.is_current);

  function render() {
    const m = data.model;
    fill(headEl,
      h('a', { href: '#/firmware', class: 'small back-link' }, '← Todos os modelos'),
      h('div', { class: 'page-head', style: { marginTop: '6px' } },
        h('div', { class: 'grow' },
          h('h1', null, m.name),
          (m.manufacturer || m.category) && h('p', { class: 'sub' }, [m.manufacturer, m.category].filter(Boolean).join(' · '))),
        h('button', { class: 'btn ghost', 'data-write': 'suporte', onclick: () => updateForm(), disabled: !data.versions.length, title: data.versions.length ? '' : 'Cadastre uma versão primeiro' }, icon('activity'), 'Registrar atualização'),
        h('button', { class: 'btn orange', 'data-write': 'suporte', onclick: () => versionForm() }, icon('plus'), 'Nova versão'),
        h('button', { class: 'icon-btn', 'data-write': 'suporte', 'aria-label': 'Opções do modelo', onclick: (e) => openMenu(e.currentTarget, [
          { icon: 'edit', label: 'Editar modelo', onclick: () => modelForm(m, () => reload()) },
          canDeleteOwned(m.created_by, 'suporte') && '-',
          canDeleteOwned(m.created_by, 'suporte') && { icon: 'trash', label: 'Excluir modelo', danger: true, onclick: deleteModel },
        ]) }, icon('dots'))),
      m.description && h('p', { class: 'muted fw-desc' }, m.description));

    const cur = current();
    const lastUpd = data.updates[0];
    fill(statsEl,
      h('div', { class: 'stat' }, h('small', null, 'Versão atual'), cur ? h('b', { class: 'mono' }, cur.version) : h('b', { class: 'faint' }, '—'),
        cur && h('span', null, statusBadge(cur.status))),
      h('div', { class: 'stat' }, h('small', null, 'Versões cadastradas'), h('b', null, data.versions.length)),
      h('div', { class: 'stat' }, h('small', null, 'Última atualização em campo'),
        lastUpd ? h('b', null, fmtDate(lastUpd.update_date)) : h('b', { class: 'faint' }, '—'),
        lastUpd && h('span', { class: 'faint small' }, `${lastUpd.version_text} · ${lastUpd.target}`)));

    const tabBtn = (key, label, count) => h('button', { class: `tab${tab === key ? ' active' : ''}`, onclick: () => { tab = key; render(); } }, label, h('span', { class: 'badge' }, count));
    fill(tabsEl, tabBtn('versions', 'Versões', data.versions.length), tabBtn('updates', 'Atualizações em campo', data.updates.length),
      brand.length > 0 && tabBtn('brand', 'Materiais de marketing', brand.length));
    if (tab === 'brand' && !brand.length) tab = 'versions';

    fill(contentEl, tab === 'versions' ? versionsView() : tab === 'brand' ? brandView() : updatesView());
  }

  // ----- Materiais de marketing ligados a este equipamento (ficha técnica, folheto, fotos...) -----
  function brandView() {
    return h('div', { class: 'brand-grid' }, brand.map((a) => {
      const cover = a.files.find((f) => f.id === a.cover_file_id);
      return h('a', { class: `brand-card${a.status === 'obsolete' ? ' obsolete' : ''}`, href: `#/brand/${a.id}`, style: { textDecoration: 'none' } },
        cover
          ? h('div', { class: 'brand-thumb' }, h('img', { src: `/api/brand/files/${cover.id}/view`, alt: a.name, loading: 'lazy' }))
          : h('div', { class: 'brand-thumb placeholder' }, icon('file'), h('small', null, [...new Set(a.files.map((f) => f.ext))].join(' · ') || 'sem arquivo')),
        h('div', { class: 'brand-card-body' },
          h('b', { class: 'brand-name' }, a.name),
          h('div', { class: 'chips' },
            a.status === 'obsolete' ? h('span', { class: 'badge red' }, 'Obsoleto') : h('span', { class: 'badge green' }, 'Atual'),
            h('span', { class: 'badge' }, a.category_label))));
    }));
  }

  // ----- Versões -----
  function versionsView() {
    if (!data.versions.length) {
      return h('div', { class: 'panel empty' }, h('p', null, 'Nenhuma versão cadastrada.'),
        h('button', { class: 'btn', 'data-write': 'suporte', style: { marginTop: '12px' }, onclick: () => versionForm() }, icon('plus'), 'Cadastrar primeira versão'));
    }
    return h('div', { class: 'stack' }, sortVersions(data.versions).map(versionCard));
  }

  function fileChip(v, kind) {
    const has = kind === 'source' ? v.has_source : v.has_binary;
    const label = kind === 'source' ? 'Código-fonte (.zip)' : 'Binário';
    if (!has) {
      return h('button', { class: 'file-chip empty', onclick: () => pickAndUpload(v, kind) }, icon('plus'), `Enviar ${kind === 'source' ? '.zip do código' : 'binário'}`);
    }
    const sha = v[`${kind}_sha256`];
    return h('div', { class: 'file-chip' },
      icon(kind === 'source' ? 'archive' : 'chip'),
      h('div', { class: 'info' },
        h('a', { href: `/api/versions/${v.id}/files/${kind}`, title: `Baixar ${v[`${kind}_name`]}` }, v[`${kind}_name`]),
        h('small', null, `${label} · ${fmtSize(v[`${kind}_size`])} · `,
          h('button', { class: 'sha', title: `SHA-256: ${sha}\nClique para copiar`, onclick: () => {
            copyWithFeedback(sha, null, 'SHA-256 copiado.');
          } }, `SHA-256 ${sha.slice(0, 10)}…`))),
      h('a', { class: 'icon-btn', href: `/api/versions/${v.id}/files/${kind}`, 'aria-label': 'Baixar' }, icon('download')));
  }

  function versionCard(v) {
    const isOpen = expanded.has(v.id);
    const long = v.changelog.split('\n').length > 4 || v.changelog.length > 320;
    return h('article', { class: `panel version-card${v.is_current ? ' current' : ''}` },
      h('div', { class: 'version-head' },
        h('span', { class: 'version-num mono' }, v.version),
        statusBadge(v.status),
        !!v.is_current && h('span', { class: 'badge cyan' }, icon('check'), 'Atual'),
        h('span', { class: 'grow faint small' },
          v.release_date ? `Lançada em ${fmtDate(v.release_date)}` : 'Sem data de lançamento',
          v.created_by_name && ` · cadastrada por ${v.created_by_name} ${fmtRelative(v.created_at)}`),
        h('button', { class: 'icon-btn', 'data-write': 'suporte', 'aria-label': 'Opções da versão', onclick: (e) => openMenu(e.currentTarget, [
          { icon: 'edit', label: 'Editar versão', onclick: () => versionForm(v) },
          !v.is_current && { icon: 'check', label: 'Marcar como versão atual', onclick: () => patchVersion(v, { is_current: true }, 'Versão atual definida.') },
          v.is_current && { icon: 'close', label: 'Desmarcar como atual', onclick: () => patchVersion(v, { is_current: false }) },
          { icon: 'activity', label: 'Registrar atualização com esta versão', onclick: () => updateForm(v) },
          '-',
          (!v.has_source || isAdmin()) && { icon: 'archive', label: v.has_source ? 'Substituir .zip do código' : 'Enviar .zip do código', onclick: () => pickAndUpload(v, 'source') },
          (!v.has_binary || isAdmin()) && { icon: 'chip', label: v.has_binary ? 'Substituir binário' : 'Enviar binário', onclick: () => pickAndUpload(v, 'binary') },
          isAdmin() && v.has_source && { icon: 'trash', label: 'Remover .zip do código', danger: true, onclick: () => removeFileOf(v, 'source') },
          isAdmin() && v.has_binary && { icon: 'trash', label: 'Remover binário', danger: true, onclick: () => removeFileOf(v, 'binary') },
          isAdmin() && '-',
          isAdmin() && { icon: 'trash', label: 'Excluir versão', danger: true, onclick: () => deleteVersion(v) },
        ]) }, icon('dots'))),
      v.changelog
        ? h('div', { class: `changelog${long && !isOpen ? ' clamp' : ''}` }, v.changelog)
        : h('div', { class: 'faint small' }, 'Sem notas de versão.'),
      long && h('button', { class: 'link-btn', onclick: () => { isOpen ? expanded.delete(v.id) : expanded.add(v.id); render(); } }, isOpen ? 'Mostrar menos' : 'Mostrar tudo'),
      h('div', { class: 'files' }, fileChip(v, 'source'), fileChip(v, 'binary')),
      v.tasks.length > 0 && h('div', { class: 'fw-tasks' },
        h('div', { class: 'section-title', style: { marginBottom: '4px' } }, icon('tasks'), `Tarefas vinculadas (${v.tasks.length})`),
        v.tasks.map((t) => h('a', { class: `task-row${t.completed_at ? ' done' : ''}`, href: `#/board/${t.board_id}/card/${t.card_id}` },
          h('span', { class: `complete-btn${t.completed_at ? ' on' : ''}`, 'aria-hidden': 'true' }, icon('check')),
          h('div', { class: 't' },
            h('b', null, t.title),
            h('small', null, h('i', { style: { background: t.board_color } }), `${t.board_name} · ${t.column_name}`)),
          t.due_date && !t.completed_at && h('span', { class: `due small ${t.due_date < todayISO() ? 'late' : ''}` }, fmtDate(t.due_date))))));
  }

  function versionForm(v) {
    const zip = h('input', { type: 'file', accept: '.zip,application/zip', class: 'input' });
    const bin = h('input', { type: 'file', class: 'input' });
    const progress = h('div', { class: 'upload-progress hidden' }, h('div', { class: 'progress' }, h('i', { style: { width: '0%' } })), h('small', { class: 'faint' }));
    const setProgress = (label, frac) => {
      progress.classList.remove('hidden');
      progress.querySelector('i').style.width = `${Math.round(frac * 100)}%`;
      progress.querySelector('small').textContent = `${label} ${Math.round(frac * 100)}%`;
    };
    formModal({
      title: v ? `Editar versão ${v.version}` : `Nova versão · ${data.model.name}`,
      submitText: v ? 'Salvar' : 'Cadastrar versão',
      fields: [
        { name: 'version', label: 'Versão', value: v?.version, required: true, placeholder: 'Ex.: 2.3.1' },
        { name: 'release_date', label: 'Data de lançamento', type: 'date', value: v ? v.release_date : todayISO() },
        { name: 'status', label: 'Status', type: 'select', value: v?.status || 'testing', options: Object.entries(STATUS).map(([k, s]) => [k, s.label]) },
        { name: 'is_current', label: 'Esta é a versão atual em uso', type: 'checkbox', value: v ? !!v.is_current : !current() },
        { name: 'changelog', label: 'Notas da versão (changelog)', type: 'textarea', value: v?.changelog, placeholder: '- Corrigido…\n- Adicionado…' },
      ],
      extra: () => !v && [
        h('label', { class: 'field' }, h('span', null, 'Código-fonte (.zip)'), zip, h('small', { class: 'faint' }, `Opcional. Até ${MAX_MB} MB.`)),
        h('label', { class: 'field' }, h('span', null, 'Binário do firmware'), bin, h('small', { class: 'faint' }, 'Opcional (.bin, .hex, .img…).')),
        progress,
      ],
      onSubmit: async (vals) => {
        const payload = { ...vals, release_date: vals.release_date || null };
        if (v) {
          await api.patch(`/api/versions/${v.id}`, payload);
          toast('Versão atualizada.');
          return reload();
        }
        const z = zip.files[0];
        const b = bin.files[0];
        if (z && !/\.zip$/i.test(z.name)) throw new Error('O código-fonte deve ser um arquivo .zip.');
        for (const f of [z, b]) if (f && f.size > MAX_MB * 1024 * 1024) throw new Error(`"${f.name}" passa de ${MAX_MB} MB.`);
        const { version } = await api.post(`/api/models/${modelId}/versions`, payload);
        try {
          if (z) await api.uploadProgress(`/api/versions/${version.id}/files/source`, z, (p) => setProgress('Enviando .zip…', p));
          if (b) await api.uploadProgress(`/api/versions/${version.id}/files/binary`, b, (p) => setProgress('Enviando binário…', p));
        } catch (e) {
          await reload();
          throw new Error(`Versão criada, mas o envio do arquivo falhou: ${e.message} Use o menu da versão para tentar de novo.`);
        }
        toast(`Versão ${version.version} cadastrada.`);
        await reload();
      },
    });
  }

  function pickAndUpload(v, kind) {
    const input = h('input', { type: 'file', accept: kind === 'source' ? '.zip,application/zip' : null });
    input.addEventListener('change', async () => {
      const f = input.files[0];
      if (!f) return;
      if (kind === 'source' && !/\.zip$/i.test(f.name)) return toastError(new Error('O código-fonte deve ser um arquivo .zip.'));
      if (f.size > MAX_MB * 1024 * 1024) return toastError(new Error(`"${f.name}" passa de ${MAX_MB} MB.`));
      const t = h('div', { class: 'toast' }, `Enviando ${f.name}… 0%`);
      document.getElementById('toasts').append(t);
      try {
        await api.uploadProgress(`/api/versions/${v.id}/files/${kind}`, f, (p) => { t.textContent = `Enviando ${f.name}… ${Math.round(p * 100)}%`; });
        toast('Arquivo enviado.');
        await reload();
      } catch (e) { toastError(e); } finally { t.remove(); }
    });
    input.click();
  }

  async function patchVersion(v, patch, msg) {
    try { await api.patch(`/api/versions/${v.id}`, patch); if (msg) toast(msg); await reload(); } catch (e) { toastError(e); }
  }

  async function removeFileOf(v, kind) {
    if (!(await confirmDialog(`Remover o arquivo "${v[`${kind}_name`]}" da versão ${v.version}? O arquivo é apagado na hora e não vai para a lixeira.`, { okText: 'Remover de vez' }))) return;
    try { await api.del(`/api/versions/${v.id}/files/${kind}`); await reload(); } catch (e) { toastError(e); }
  }

  async function deleteVersion(v) {
    const linked = v.tasks.length ? ` Enquanto estiver na lixeira, ela some de ${v.tasks.length} tarefa(s) vinculada(s).` : '';
    if (!(await confirmDialog(`Mover a versão ${v.version} (com os arquivos) para a lixeira? Ela pode ser restaurada por 30 dias.${linked} Os registros de atualização são mantidos.`, { okText: 'Mover para a lixeira' }))) return;
    try { await api.del(`/api/versions/${v.id}`); toast('Versão movida para a lixeira.'); await reload(); } catch (e) { toastError(e); }
  }

  async function deleteModel() {
    const n = data.versions.length;
    if (!(await confirmDialog(`Mover o modelo "${data.model.name}"${n ? ` (com ${n} versões, arquivos e histórico)` : ''} para a lixeira? Ele pode ser restaurado por 30 dias.`, { okText: 'Mover para a lixeira' }))) return;
    try { await api.del(`/api/models/${modelId}`); toast('Modelo movido para a lixeira.'); navigate('#/firmware'); } catch (e) { toastError(e); }
  }

  // ----- Atualizações em campo -----
  function updatesView() {
    if (!data.updates.length) {
      return h('div', { class: 'panel empty' },
        h('p', null, 'Nenhuma atualização registrada.'),
        h('p', { class: 'small', style: { margin: '6px 0 14px' } }, 'Registre aqui sempre que atualizar equipamentos em campo: qual versão, de qual versão, onde e quantos.'),
        data.versions.length > 0 && h('button', { class: 'btn', onclick: () => updateForm() }, icon('plus'), 'Registrar atualização'));
    }
    return h('div', { class: 'panel', style: { overflowX: 'auto' } },
      h('table', { class: 'table' },
        h('thead', null, h('tr', null, ['Data', 'Versão', 'Cliente / equipamentos', 'Qtd.', 'Responsável', 'Observações', ''].map((t) => h('th', null, t)))),
        h('tbody', null, data.updates.map((u) => h('tr', null,
          h('td', { style: { whiteSpace: 'nowrap' } }, fmtDate(u.update_date)),
          h('td', { class: 'mono', style: { whiteSpace: 'nowrap' } }, u.from_version && h('span', { class: 'faint' }, `${u.from_version} → `), h('b', null, u.version_text)),
          h('td', null, u.target),
          h('td', null, u.quantity ?? '—'),
          h('td', { class: 'muted' }, u.user_name || '—'),
          h('td', { class: 'muted small', style: { maxWidth: '280px', whiteSpace: 'pre-wrap' } }, u.notes || ''),
          h('td', null, (u.user_id === state.user.id || state.user.role === 'admin') &&
            h('button', { class: 'icon-btn', 'aria-label': 'Excluir registro', onclick: async () => {
              if (!(await confirmDialog('Excluir este registro de atualização?', { okText: 'Excluir' }))) return;
              try { await api.del(`/api/updates/${u.id}`); await reload(); } catch (e) { toastError(e); }
            } }, icon('trash'))))))));
  }

  function updateForm(preset) {
    const versions = sortVersions(data.versions);
    const target = preset || current() || versions[0];
    formModal({
      title: `Registrar atualização · ${data.model.name}`,
      submitText: 'Registrar',
      fields: [
        { name: 'version_id', label: 'Versão instalada', type: 'select', value: target?.id, options: versions.map((v) => [v.id, `${v.version}${v.is_current ? ' (atual)' : ''}`]) },
        { name: 'from_version', label: 'Versão anterior', type: 'select', value: '', options: [['', 'Não informada'], ...versions.map((v) => [v.version, v.version])] },
        { name: 'target', label: 'Cliente / equipamentos', required: true, placeholder: 'Ex.: Cliente X — frota 120 a 135, ou nº de série' },
        { name: 'quantity', label: 'Quantidade de equipamentos', type: 'number', placeholder: 'Opcional' },
        { name: 'update_date', label: 'Data da atualização', type: 'date', value: todayISO(), required: true },
        { name: 'notes', label: 'Observações', type: 'textarea', placeholder: 'Problemas encontrados, equipamentos que falharam…' },
      ],
      onSubmit: async (v) => {
        await api.post(`/api/models/${modelId}/updates`, { ...v, version_id: Number(v.version_id) });
        toast('Atualização registrada.');
        tab = 'updates';
        await reload();
      },
    });
  }

  render();
  return { el, refresh: reload }; // refresh: tempo real recarrega os dados sem perder filtros
}
