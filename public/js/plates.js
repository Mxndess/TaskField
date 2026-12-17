// Caixa de placas do agendamento: adiciona uma placa por vez (ou várias coladas de uma vez),
// sugere as placas já atendidas do cliente e devolve o texto "ABC1D23, XYZ9K88" que o servidor já entende.
import { api } from './api.js';
import { h, icon } from './dom.js';

/** Placa brasileira: antiga (ABC1234) ou Mercosul (ABC1D23). */
export const isPlate = (p) => /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(p);
export const normPlate = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const split = (text) => String(text || '').split(/[\s,;/]+/).map(normPlate).filter(Boolean);

const knownCache = new Map(); // id do cliente -> [{ plate, last }]
async function knownPlates(clientId) {
  if (!clientId) return [];
  if (!knownCache.has(clientId)) {
    knownCache.set(clientId, api.get(`/api/clients/${clientId}/overview`)
      .then((o) => (o.vehicles || []).map((v) => ({ plate: v.plate, last: v.last?.date || null })))
      .catch(() => []));
  }
  return knownCache.get(clientId);
}

/**
 * @param {{ value: string, editable: boolean, onChange?: (plates: string[]) => void }} opts
 * @returns {{ el: HTMLElement, value: () => string, plates: () => string[], setClient: (id) => void }}
 */
export function plateEditor({ value, editable, onChange }) {
  let plates = [];
  for (const p of split(value)) if (!plates.includes(p)) plates.push(p);
  let known = [];
  let clientToken = 0;

  const chips = h('div', { class: 'plate-chips' });
  const suggestions = h('div', { class: 'plate-suggest' });
  const msg = h('small', { class: 'plate-msg' });
  const listId = `plates-${Math.random().toString(36).slice(2, 8)}`;
  const datalist = h('datalist', { id: listId });
  const input = h('input', {
    class: 'input', placeholder: 'Digite ou escolha uma placa', list: listId, autocomplete: 'off', maxlength: '60',
    'aria-label': 'Nova placa',
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(input.value); } },
    onpaste: (e) => {
      const text = e.clipboardData?.getData('text') || '';
      if (/[\s,;/]/.test(text.trim())) { e.preventDefault(); add(text); }
    },
    // Escolher uma sugestão do datalist já adiciona
    oninput: () => { if (known.some((k) => k.plate === normPlate(input.value)) && isPlate(normPlate(input.value))) add(input.value); },
  });
  const addBtn = h('button', { type: 'button', class: 'btn ghost sm', onclick: () => add(input.value) }, icon('plus'), 'Adicionar placa');

  function add(text) {
    const items = split(text);
    if (!items.length) { input.focus(); return; }
    const bad = items.filter((p) => !isPlate(p));
    const fresh = items.filter((p) => isPlate(p) && !plates.includes(p));
    plates.push(...fresh);
    msg.textContent = bad.length
      ? `Placa inválida: ${bad.join(', ')}. Use o formato ABC1234 ou ABC1D23.`
      : (items.length > fresh.length ? 'Essa placa já está na lista.' : '');
    msg.classList.toggle('bad', !!bad.length);
    input.value = bad.join(', ');
    render(); changed();
    input.focus();
  }
  function remove(p) { plates = plates.filter((x) => x !== p); msg.textContent = ''; render(); changed(); }
  const changed = () => onChange?.(plates.slice());

  function render() {
    chips.replaceChildren(...plates.map((p) => h('span', { class: `plate-chip${isPlate(p) ? '' : ' warn'}`, title: isPlate(p) ? '' : 'Não parece uma placa' },
      h('b', null, p),
      editable && h('button', { type: 'button', class: 'plate-x', 'aria-label': `Tirar ${p}`, title: 'Tirar', onclick: () => remove(p) }, icon('close')))));
    if (!plates.length) chips.append(h('span', { class: 'faint small' }, editable ? 'Nenhuma placa ainda.' : 'Sem placas.'));
    const left = known.filter((k) => !plates.includes(k.plate));
    datalist.replaceChildren(...left.map((k) => h('option', { value: k.plate })));
    suggestions.replaceChildren();
    if (editable && left.length) {
      suggestions.append(h('span', { class: 'faint small' }, 'Já atendidas neste cliente:'),
        ...left.slice(0, 10).map((k) => h('button', { type: 'button', class: 'plate-chip ghost', title: k.last ? `Última visita: ${k.last.split('-').reverse().join('/')}` : '', onclick: () => add(k.plate) },
          icon('plus'), h('b', null, k.plate))));
      if (left.length > 10) suggestions.append(h('span', { class: 'faint small' }, `e mais ${left.length - 10} (digite para buscar)`));
    }
  }

  async function setClient(id) {
    const token = ++clientToken;
    const list = await knownPlates(id ? Number(id) : null);
    if (token !== clientToken) return; // trocou de cliente no meio
    known = list; render();
  }

  render();
  const el = h('div', { class: 'plate-box' },
    chips,
    editable && h('div', { class: 'plate-add' }, input, addBtn, datalist),
    msg,
    suggestions);
  return { el, value: () => plates.join(', '), plates: () => plates.slice(), setClient };
}
