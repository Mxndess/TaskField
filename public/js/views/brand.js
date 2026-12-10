// Marca e materiais (marketing): logos, cores e fontes, modelos, fotos, folhetos...
// Cada material reúne vários arquivos (formatos/variações), tem status atual/obsoleto e pode estar ligado a um equipamento.
import { api } from '../api.js';
import {
  h, fill, icon, fmtSize, fmtRelative, formModal, openModal, confirmDialog, toast, toastError, debounce, copyWithFeedback,
} from '../dom.js';
import { canEditBrand } from '../app.js';

const MAX_MB = 200;
const CAT_ICONS = { logo: 'image', cores: 'palette', modelo: 'file', foto: 'image', folheto: 'file', video: 'video', outro: 'clip' };
const viewUrl = (f) => `/api/brand/files/${f.id}/view`;
const fileUrl = (f) => `/api/brand/files/${f.id}`;

export async function renderBrand(openId = null) {
  let { assets, categories } = await api.get('/api/brand');
  let models = [];
  try { ({ models } = await api.get('/api/models')); } catch {}
  let cat = '';
  let q = '';
  let fModel = '';
  let showObsolete = false;

  const tabsEl = h('div', { class: 'tabs' });
  const modelSel = h('select', { class: 'input' });
  const obsoleteBox = h('label', { class: 'check' });
  const listEl = h('div');

  const reload = async () => { ({ assets, categories } = await api.get('/api/brand')); render(); };

  function render() {
    const counts = {};
    for (const a of assets) if (a.status !== 'obsolete' || showObsolete) counts[a.category] = (counts[a.category] || 0) + 1;
    const visibleTotal = Object.values(counts).reduce((s, n) => s + n, 0);
    if (cat && !counts[cat]) cat = '';
    const tabBtn = (key, label, n) => h('button', { class: `tab${cat === key ? ' active' : ''}`, onclick: () => { cat = key; render(); } },
      label, h('span', { class: 'badge' }, n));
    fill(tabsEl, tabBtn('', 'Todos', visibleTotal),
      Object.entries(categories).filter(([k]) => counts[k]).map(([k, label]) => tabBtn(k, label, counts[k])));

    const usedModels = models.filter((m) => assets.some((a) => a.model_id === m.id));
    if (fModel && !usedModels.some((m) => String(m.id) === fModel)) fModel = '';
    modelSel.classList.toggle('hidden', !usedModels.length);
    fill(modelSel, h('option', { value: '' }, 'Todos os equipamentos'),
      usedModels.map((m) => h('option', { value: m.id, selected: String(m.id) === fModel }, m.name)));

    const nObsolete = assets.filter((a) => a.status === 'obsolete').length;
    obsoleteBox.classList.toggle('hidden', !nObsolete);
    fill(obsoleteBox,
      h('input', { type: 'checkbox', checked: showObsolete, onchange: (e) => { showObsolete = e.target.checked; render(); } }),
      `Mostrar obsoletos (${nObsolete})`);

    if (!assets.length) {
      fill(listEl, h('div', { class: 'panel empty' },
        h('p', null, 'Nenhum material cadastrado ainda.'),
        h('p', { class: 'small', style: { margin: '6px 0 14px' } },
          'Comece pelo logo da empresa: crie o material "Logo principal" e envie as versões (fundo claro, fundo escuro, SVG, PNG…). Depois as cores e fontes, modelos de apresentação, fotos e folhetos.'),
        canEditBrand()
          ? h('button', { class: 'btn', onclick: () => assetForm() }, icon('plus'), 'Cadastrar primeiro material')
          : h('p', { class: 'faint small' }, 'Quem cadastra é a equipe de Marketing ou um administrador.')));
      return;
    }
    const list = assets.filter((a) =>
      (showObsolete || a.status !== 'obsolete') &&
      (!cat || a.category === cat) &&
      (!fModel || String(a.model_id) === fModel) &&
      (!q || `${a.name} ${a.description} ${a.category_label} ${a.model_name || ''} ${a.files.map((f) => f.name).join(' ')} ${a.colors.map((c) => `${c.name} ${c.hex}`).join(' ')}`
        .toLowerCase().includes(q)));
    fill(listEl, list.length
      ? h('div', { class: 'brand-grid' }, list.map(card))
      : h('div', { class: 'panel empty' }, 'Nenhum material encontrado com esses filtros.'));
  }

  // ----- Cartão da grade -----
  function thumb(a, big = false) {
    const cover = a.files.find((f) => f.id === a.cover_file_id);
    if (cover) return h('div', { class: `brand-thumb${big ? ' big' : ''}` }, h('img', { src: viewUrl(cover), alt: a.name, loading: 'lazy' }));
    if (a.colors.length) {
      return h('div', { class: `brand-thumb swatches${big ? ' big' : ''}` },
        a.colors.slice(0, 8).map((c) => h('span', { style: { background: c.hex }, title: `${c.name} ${c.hex}`.trim() })));
    }
    const exts = [...new Set(a.files.map((f) => f.ext))];
    return h('div', { class: `brand-thumb placeholder${big ? ' big' : ''}` }, icon(CAT_ICONS[a.category] || 'clip'),
      exts.length ? h('small', null, exts.slice(0, 3).join(' · ')) : h('small', null, 'sem arquivo'));
  }

  function card(a) {
    const exts = [...new Set(a.files.map((f) => f.ext))];
    return h('button', { class: `brand-card${a.status === 'obsolete' ? ' obsolete' : ''}`, onclick: () => openDetail(a.id) },
      thumb(a),
      h('div', { class: 'brand-card-body' },
        h('b', { class: 'brand-name' }, a.name),
        h('div', { class: 'chips' },
          a.status === 'obsolete' ? h('span', { class: 'badge red' }, 'Obsoleto') : h('span', { class: 'badge green' }, 'Atual'),
          !cat && h('span', { class: 'badge' }, a.category_label),
          a.model_name && h('span', { class: 'badge cyan' }, a.model_name)),
        h('small', { class: 'faint' }, exts.length ? `${exts.join(' · ')} · ${a.files.length} arquivo(s)` : 'Nenhum arquivo ainda')));
  }

  // ----- Detalhe -----
  function openDetail(id) {
    let a = assets.find((x) => x.id === id);
    if (!a) return toast('Material não encontrado (pode ter sido excluído).', 'error');
    const body = h('div', { class: 'stack brand-detail' });
    const footer = h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', width: '100%' } });
    // Fecha sozinho se a pessoa mudar de página com o detalhe aberto (ex.: clicou no menu ou no equipamento).
    const onHash = () => m.close();
    const m = openModal({ title: a.name, wide: true, autofocus: false, body, footer, onClose: () => window.removeEventListener('hashchange', onHash) });
    window.addEventListener('hashchange', onHash);

    const refresh = async () => {
      await reload();
      a = assets.find((x) => x.id === id);
      if (!a) return m.close();
      m.modal.querySelector('.modal-head h2')?.replaceChildren(a.name);
      draw();
    };

    function draw() {
      fill(body,
        h('div', { class: 'brand-detail-top' },
          thumb(a, true),
          h('div', { class: 'stack', style: { gap: '8px', minWidth: 0 } },
            h('div', { class: 'chips' },
              a.status === 'obsolete' ? h('span', { class: 'badge red' }, 'Obsoleto: não use em material novo') : h('span', { class: 'badge green' }, 'Versão atual'),
              h('span', { class: 'badge' }, a.category_label),
              a.model_name && h('a', { class: 'badge cyan', href: `#/firmware/${a.model_id}`, onclick: () => m.close() }, a.model_name)),
            a.description ? h('p', { class: 'brand-desc' }, a.description) : h('p', { class: 'faint small' }, 'Sem descrição.'),
            h('small', { class: 'faint' }, `Cadastrado por ${a.created_by_name || '—'} · atualizado ${fmtRelative(a.updated_at)}`))),
        a.colors.length > 0 && h('div', { class: 'stack', style: { gap: '8px' } },
          h('h4', { class: 'brand-sub' }, icon('palette'), 'Cores (clique para copiar o código)'),
          h('div', { class: 'brand-colors' }, a.colors.map((c) => h('button', { class: 'brand-color', onclick: () => copyWithFeedback(c.hex, null, `${c.hex} copiado.`) },
            h('span', { class: 'sw', style: { background: c.hex } }),
            h('span', { class: 'stack', style: { gap: '0', textAlign: 'left' } }, h('b', null, c.name || c.hex), c.name && h('small', { class: 'mono faint' }, c.hex)))))),
        h('div', { class: 'stack', style: { gap: '8px' } },
          h('div', { class: 'row' },
            h('h4', { class: 'brand-sub grow' }, icon('clip'), `Arquivos (${a.files.length})`),
            canEditBrand() && h('button', { class: 'btn ghost sm', onclick: () => pickAndUpload(a, refresh) }, icon('plus'), 'Adicionar arquivos')),
          a.files.length
            ? h('div', { class: 'brand-files' }, a.files.map((f) => h('div', { class: 'brand-file' },
              f.is_image
                ? h('a', { class: 'mini', href: viewUrl(f), target: '_blank', rel: 'noopener', title: 'Abrir imagem' }, h('img', { src: viewUrl(f), alt: '', loading: 'lazy' }))
                : h('span', { class: 'mini' }, icon('file')),
              h('div', { class: 'info' },
                h('a', { href: fileUrl(f), title: `Baixar ${f.name}` }, f.name),
                h('small', { class: 'faint' }, `${f.ext} · ${fmtSize(f.size)} · enviado por ${f.created_by_name || '—'} ${fmtRelative(f.created_at)}`)),
              h('a', { class: 'btn ghost sm', href: fileUrl(f) }, icon('download'), 'Baixar'),
              canEditBrand() &&
                h('button', { class: 'icon-btn', 'aria-label': 'Remover arquivo', title: 'Remover arquivo', onclick: () => removeFile(f, refresh) }, icon('trash')))))
            : h('div', { class: 'faint small' }, canEditBrand() ? 'Nenhum arquivo ainda. Use "Adicionar arquivos" (pode escolher vários de uma vez).' : 'Nenhum arquivo ainda.')));

      fill(footer,
        canEditBrand() && h('button', { class: 'btn ghost', onclick: () => assetForm(a, refresh) }, icon('edit'), 'Editar'),
        canEditBrand() && h('button', { class: 'btn ghost', onclick: () => setStatus(a, refresh) },
          a.status === 'obsolete' ? 'Marcar como atual' : 'Marcar como obsoleto'),
        canEditBrand() && h('button', { class: 'btn ghost danger', onclick: async () => { if (await deleteAsset(a)) m.close(); } }, icon('trash'), 'Excluir'),
        h('div', { class: 'grow' }),
        h('button', { class: 'btn', onclick: () => m.close() }, 'Fechar'));
    }
    draw();
  }

  // ----- Formulário (novo / editar) -----
  function assetForm(a, after) {
    const fileInput = h('input', { type: 'file', class: 'input', multiple: true });
    const progress = h('small', { class: 'faint hidden' });
    let rows = (a?.colors || []).map((c) => ({ ...c }));
    const colorsList = h('div', { class: 'stack', style: { gap: '6px' } });
    const drawColors = () => fill(colorsList,
      rows.map((c, i) => {
        const hexInput = h('input', { class: 'input mono', value: c.hex, maxlength: 7, style: { width: '110px' },
          oninput: (e) => { c.hex = e.target.value.trim(); if (/^#[0-9a-fA-F]{6}$/.test(c.hex)) picker.value = c.hex; } });
        const picker = h('input', { type: 'color', class: 'color-picker', value: /^#[0-9a-fA-F]{6}$/.test(c.hex) ? c.hex : '#000000',
          oninput: (e) => { c.hex = e.target.value.toUpperCase(); hexInput.value = c.hex; } });
        return h('div', { class: 'row', style: { gap: '6px' } }, picker, hexInput,
          h('input', { class: 'input grow', value: c.name, placeholder: 'Nome (ex.: Azul principal)', maxlength: 60, oninput: (e) => { c.name = e.target.value; } }),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Remover cor', onclick: () => { rows.splice(i, 1); drawColors(); } }, icon('close')));
      }),
      h('button', { type: 'button', class: 'btn ghost sm', style: { alignSelf: 'flex-start' }, onclick: () => { rows.push({ name: '', hex: '#000000' }); drawColors(); } },
        icon('plus'), 'Adicionar cor'));
    drawColors();
    const colorsField = h('div', { class: 'field' }, h('span', null, 'Cores da marca'), colorsList,
      h('small', { class: 'faint' }, 'Os códigos aparecem no material e qualquer pessoa copia com um clique. Fontes e regras de uso podem ir na descrição.'));

    formModal({
      title: a ? `Editar ${a.name}` : 'Novo material',
      submitText: a ? 'Salvar' : 'Cadastrar material',
      fields: [
        { name: 'name', label: 'Nome', value: a?.name, required: true, placeholder: 'Ex.: Logo principal, Apresentação comercial, Folheto TX-200' },
        { name: 'category', label: 'Categoria', type: 'select', value: a?.category ?? (cat || 'logo'), options: Object.entries(categories) },
        { name: 'status', label: 'Situação', type: 'select', value: a?.status ?? 'current', options: [['current', 'Atual (pode usar)'], ['obsolete', 'Obsoleto (não usar em material novo)']] },
        { name: 'model_id', label: 'Equipamento (opcional)', type: 'select', value: a?.model_id ?? '',
          options: [['', 'Nenhum: material geral da empresa'], ...models.map((m) => [m.id, m.name])] },
        { name: 'description', label: 'Descrição e regras de uso', type: 'textarea', value: a?.description,
          placeholder: 'Quando usar, fontes, tamanhos mínimos, o que não fazer…' },
      ],
      extra: (inputs) => {
        const sync = () => colorsField.classList.toggle('hidden', inputs.category.value !== 'cores' && !rows.length);
        inputs.category.addEventListener('change', sync);
        sync();
        return [colorsField,
          !a && h('label', { class: 'field' }, h('span', null, 'Arquivos'), fileInput,
            h('small', { class: 'faint' }, `Pode escolher vários (ex.: o mesmo logo em SVG, PNG e PDF). Até ${MAX_MB} MB cada. Imagens viram miniatura.`)),
          progress];
      },
      onSubmit: async (v) => {
        const payload = {
          name: v.name, category: v.category, status: v.status, description: v.description,
          model_id: v.model_id ? Number(v.model_id) : null,
          colors: rows.filter((c) => c.hex).map((c) => ({ name: c.name.trim(), hex: c.hex.trim() })),
        };
        if (a) {
          await api.patch(`/api/brand/${a.id}`, payload);
          toast('Material atualizado.');
          return after ? after() : reload();
        }
        const files = [...fileInput.files];
        const big = files.find((f) => f.size > MAX_MB * 1024 * 1024);
        if (big) throw new Error(`"${big.name}" passa de ${MAX_MB} MB.`);
        const { asset } = await api.post('/api/brand', payload);
        const failed = [];
        for (const [i, f] of files.entries()) {
          progress.classList.remove('hidden');
          try {
            await api.uploadProgress(`/api/brand/${asset.id}/files`, f, (p) => { progress.textContent = `Enviando ${i + 1} de ${files.length}: ${f.name}… ${Math.round(p * 100)}%`; });
          } catch (e) { failed.push(`${f.name} (${e.message})`); }
        }
        await reload();
        if (failed.length) throw new Error(`Material cadastrado, mas ${failed.length} arquivo(s) não foram enviados: ${failed.join('; ')}. Abra o material e use "Adicionar arquivos".`);
        toast(`Material "${asset.name}" cadastrado.`);
        openDetail(asset.id);
      },
    });
  }

  function pickAndUpload(a, after) {
    const input = h('input', { type: 'file', multiple: true });
    input.addEventListener('change', async () => {
      const files = [...input.files];
      if (!files.length) return;
      const big = files.find((f) => f.size > MAX_MB * 1024 * 1024);
      if (big) return toastError(new Error(`"${big.name}" passa de ${MAX_MB} MB.`));
      const t = h('div', { class: 'toast' }, 'Enviando…');
      document.getElementById('toasts').append(t);
      let ok = 0;
      try {
        for (const [i, f] of files.entries()) {
          try {
            await api.uploadProgress(`/api/brand/${a.id}/files`, f, (p) => { t.textContent = `Enviando ${i + 1} de ${files.length}: ${f.name}… ${Math.round(p * 100)}%`; });
            ok++;
          } catch (e) { toastError(new Error(`${f.name}: ${e.message}`)); }
        }
        if (ok) toast(`${ok} arquivo(s) enviado(s).`);
        await after();
      } finally { t.remove(); }
    });
    input.click();
  }

  async function removeFile(f, after) {
    if (!(await confirmDialog(`Remover o arquivo "${f.name}"? Ele é apagado na hora e não vai para a lixeira.`, { okText: 'Remover de vez' }))) return;
    try { await api.del(`/api/brand/files/${f.id}`); toast('Arquivo removido.'); await after(); } catch (e) { toastError(e); }
  }

  async function setStatus(a, after) {
    const next = a.status === 'obsolete' ? 'current' : 'obsolete';
    try {
      await api.patch(`/api/brand/${a.id}`, { status: next });
      toast(next === 'obsolete' ? 'Marcado como obsoleto: some da lista padrão.' : 'Marcado como atual.');
      await after();
    } catch (e) { toastError(e); }
  }

  async function deleteAsset(a) {
    if (!(await confirmDialog(`Mover "${a.name}" e seus ${a.files.length} arquivo(s) para a lixeira? Pode ser restaurado por 30 dias.`, { okText: 'Mover para a lixeira' }))) return false;
    try { await api.del(`/api/brand/${a.id}`); toast('Material movido para a lixeira.'); await reload(); return true; } catch (e) { toastError(e); return false; }
  }

  modelSel.addEventListener('change', () => { fModel = modelSel.value; render(); });

  const el = h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', null, 'Marca e materiais'),
        h('p', { class: 'sub' }, 'Logos, cores, modelos e materiais da empresa, sempre na versão certa para baixar.',
          !canEditBrand() && h('span', { class: 'faint' }, ' Só a equipe de Marketing e os administradores alteram.'))),
      canEditBrand() && h('button', { class: 'btn orange', onclick: () => assetForm() }, icon('plus'), 'Novo material')),
    tabsEl,
    h('div', { class: 'filters report-filters' },
      h('input', { class: 'input search', type: 'search', placeholder: 'Buscar material, arquivo, cor…',
        oninput: debounce((e) => { q = e.target.value.trim().toLowerCase(); render(); }, 120) }),
      modelSel, obsoleteBox),
    listEl);
  render();
  return { el, mounted: () => { if (openId) openDetail(openId); }, refresh: reload };
}
