// Mapas (Leaflet + OpenStreetMap, gratuitos) e campo de endereço com busca de coordenadas.
import { api } from './api.js';
import { h, fill, icon, toastError, confirmDialog } from './dom.js';

let leafletPromise = null;

/** Carrega o Leaflet (servido pelo próprio planner, em /vendor) só quando um mapa é aberto. */
export function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (!leafletPromise) {
    leafletPromise = new Promise((resolve, reject) => {
      document.head.append(h('link', { rel: 'stylesheet', href: '/vendor/leaflet/leaflet.css' }));
      const s = h('script', { src: '/vendor/leaflet/leaflet.js' });
      s.onload = () => resolve(window.L);
      s.onerror = () => { leafletPromise = null; reject(new Error('Não foi possível carregar o mapa.')); };
      document.head.append(s);
    });
  }
  return leafletPromise;
}

const BRAZIL = [-15.8, -47.9];

/** Cria um mapa dentro de el. Retorna o objeto Leaflet. */
export async function createMap(el, { center = BRAZIL, zoom = 4 } = {}) {
  const L = await loadLeaflet();
  const map = L.map(el, { center, zoom, scrollWheelZoom: true, attributionControl: true });
  // As imagens vêm do próprio planner (/api/tiles), que busca no OpenStreetMap e guarda em cache.
  L.tileLayer('/api/tiles/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  }).addTo(map);
  // O contêiner pode ter acabado de aparecer (modal/aba): recalcula o tamanho.
  setTimeout(() => map.invalidateSize(), 60);
  return map;
}

/** Marcador circular. kind: 'client' | 'own' | 'outsourced' | 'selected' */
export function dot(L, lat, lng, kind, tooltip) {
  const colors = { client: '#F59E0B', own: '#2DD4BF', outsourced: '#0D9488', selected: '#3ecf8e', muted: '#687B80' };
  const m = L.circleMarker([lat, lng], {
    radius: kind === 'client' ? 9 : 7, color: '#0A0F12', weight: 2, fillColor: colors[kind] || colors.outsourced, fillOpacity: 1,
  });
  if (tooltip) m.bindTooltip(tooltip, { direction: 'top', offset: [0, -6] });
  return m;
}

/** Link para abrir a rota no Google Maps (grátis, sem chave). */
export function routeLink(from, to) {
  if (!to?.lat) return null;
  const dest = `${to.lat},${to.lng}`;
  const url = from?.lat
    ? `https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lng}&destination=${dest}&travelmode=driving`
    : `https://www.google.com/maps/search/?api=1&query=${dest}`;
  return url;
}

/** Distância em linha reta, em km. */
function kmBetween(a, b) {
  const rad = (x) => (x * Math.PI) / 180;
  const s = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(s));
}

const MAX_SHIFT_KM = 1; // acima disso, pede confirmação extra

/**
 * Campo de endereço: digitar + "Localizar" busca as coordenadas e marca no mapa.
 * O ponto fica TRAVADO: só muda pelo botão "Ajustar no mapa" e vale depois de "Confirmar local".
 * Se o ponto ajustado ficar a mais de 1 km do endereço encontrado, pede confirmação.
 * Retorna { el, get(), set(v), hasPoint(), isEditing() }.
 */
export function addressField({ address = '', lat = null, lng = null, label = 'Endereço', onChange } = {}) {
  let point = lat != null && lng != null ? { lat, lng } : null; // ponto confirmado
  let reference = point; // último ponto vindo da busca (base para a trava de distância)
  let referenceLabel = address;
  let approx = false;
  let manual = false;
  let editing = false;
  let draft = null;

  const input = h('input', { class: 'input grow', value: address, placeholder: 'Rua, número, cidade - UF  (ou o CEP)', autocomplete: 'off',
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } },
    oninput: () => { results.classList.add('hidden'); } });
  const btn = h('button', { type: 'button', class: 'btn ghost sm', onclick: () => search() }, icon('search'), 'Localizar');
  const results = h('div', { class: 'addr-results hidden' });
  const status = h('small', { class: 'faint addr-status' });
  const mapEl = h('div', { class: 'map-box small hidden' });
  const lockBar = h('div', { class: 'map-lock-bar hidden' });
  let map = null;
  let marker = null;
  let L = null;
  const canChange = () => !input.disabled;

  function renderStatus() {
    if (!point) { fill(status, 'Sem localização: clique em "Localizar" para buscar o endereço.'); return; }
    fill(status, h('span', { class: 'ok-dot' + (approx || manual ? ' warn' : '') }),
      manual ? 'Local ajustado manualmente no mapa.'
        : approx ? 'Local aproximado (rua, bairro ou cidade). Se precisar, use "Ajustar no mapa".'
          : 'Localizado pelo endereço.');
  }

  function renderLock() {
    lockBar.classList.toggle('hidden', mapEl.classList.contains('hidden'));
    if (editing) {
      lockBar.classList.add('editing');
      fill(lockBar,
        h('span', { class: 'grow small' }, icon('pin'), ' Clique no ponto exato ou arraste o marcador.'),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: cancelEdit }, 'Cancelar'),
        h('button', { type: 'button', class: 'btn sm', disabled: !draft, onclick: confirmEdit }, icon('check'), 'Confirmar local'));
    } else {
      lockBar.classList.remove('editing');
      fill(lockBar,
        h('span', { class: 'grow small faint' }, icon('lock'), ' Local travado'),
        canChange() && h('button', { type: 'button', class: 'btn ghost sm', onclick: startEdit }, icon('edit'), point ? 'Ajustar no mapa' : 'Marcar no mapa'));
    }
  }

  function placeMarker(p) {
    if (!map || !L) return;
    if (!p) { marker?.remove(); marker = null; return; }
    if (!marker) {
      const pin = L.divIcon({ className: 'pin', iconSize: [22, 22], iconAnchor: [11, 22] });
      marker = L.marker([p.lat, p.lng], { draggable: true, icon: pin }).addTo(map);
      marker.on('dragend', () => { if (!editing) return; const ll = marker.getLatLng(); draft = { lat: ll.lat, lng: ll.lng }; renderLock(); });
    } else marker.setLatLng([p.lat, p.lng]);
    if (editing) marker.dragging.enable(); else marker.dragging.disable();
    marker.getElement()?.classList.toggle('editing', editing);
  }

  /** Mostra o mapa centrado no ponto (ou no Brasil, se ainda não houver ponto). */
  async function showMap(center = null, zoom = null) {
    mapEl.classList.remove('hidden');
    try {
      L = await loadLeaflet();
      const p = draft || point;
      const view = p ? [p.lat, p.lng] : center || [-15.8, -47.9];
      const z = zoom || (p ? (approx ? 14 : 16) : 4);
      if (!map) {
        map = await createMap(mapEl, { center: view, zoom: z });
        map.on('click', (e) => {
          if (!editing) return; // travado: clique no mapa não muda nada
          draft = { lat: e.latlng.lat, lng: e.latlng.lng };
          placeMarker(draft);
          renderLock();
        });
      } else {
        map.setView(view, z);
        setTimeout(() => map.invalidateSize(), 30);
      }
      placeMarker(p);
    } catch (e) { toastError(e); }
    renderLock();
  }

  function startEdit() {
    editing = true;
    draft = point ? { ...point } : null;
    mapEl.classList.add('editing');
    showMap();
  }

  function cancelEdit() {
    editing = false;
    draft = null;
    mapEl.classList.remove('editing');
    placeMarker(point);
    if (point) map?.setView([point.lat, point.lng]);
    else mapEl.classList.add('hidden');
    renderLock();
  }

  async function confirmEdit() {
    if (!draft) return;
    if (reference) {
      const km = kmBetween(draft, reference);
      if (km > MAX_SHIFT_KM) {
        const ok = await confirmDialog(
          `O ponto marcado está a ${km.toFixed(1).replace('.', ',')} km do endereço encontrado${referenceLabel ? ` ("${referenceLabel}")` : ''}. ` +
          'Isso muda as distâncias e os custos calculados. Confirma esse local?', { okText: 'Confirmar local' });
        if (!ok) return;
      }
    } else {
      const ok = await confirmDialog('Este ponto foi marcado sem um endereço encontrado na busca. Confira se é o local certo antes de confirmar.', { okText: 'Confirmar local' });
      if (!ok) return;
    }
    point = draft;
    draft = null;
    editing = false;
    manual = true;
    mapEl.classList.remove('editing');
    placeMarker(point);
    renderStatus();
    renderLock();
    onChange?.();
  }

  const PRECISION = {
    exact: { label: 'endereço exato', cls: 'green' },
    street: { label: 'rua (número aproximado)', cls: 'orange' },
    area: { label: 'aproximado: bairro ou cidade', cls: 'red' },
  };

  async function search() {
    const q = input.value.trim();
    if (q.length < 3) { toastError(new Error('Digite o endereço ou o CEP primeiro.')); return; }
    if (editing) cancelEdit();
    btn.disabled = true;
    const old = btn.lastChild.textContent;
    btn.lastChild.textContent = 'Buscando…';
    try {
      const { results: list } = await api.get('/api/geo/search?q=' + encodeURIComponent(q));
      if (!list.length) {
        fill(results, h('div', { class: 'small', style: { padding: '10px 12px' } },
          h('div', null, 'Endereço não encontrado no mapa.'),
          h('div', { class: 'faint' }, 'Tente só "rua, número, cidade", ou o CEP. Em último caso, marque o ponto no mapa (vai pedir confirmação).'),
          canChange() && h('button', { type: 'button', class: 'btn ghost sm', style: { marginTop: '8px' }, onclick: () => { results.classList.add('hidden'); startEdit(); } }, icon('pin'), 'Marcar no mapa')));
      } else {
        fill(results, list.map((r) => h('button', { type: 'button', onclick: () => {
          results.classList.add('hidden');
          point = { lat: r.lat, lng: r.lng };
          reference = point;
          referenceLabel = r.label.split(',').slice(0, 3).join(',');
          approx = r.precision !== 'exact';
          manual = false;
          renderStatus();
          showMap();
          onChange?.();
        } }, h('span', null, r.label), h('span', { class: 'badge ' + (PRECISION[r.precision]?.cls || '') }, PRECISION[r.precision]?.label || ''))));
      }
      results.classList.remove('hidden');
    } catch (e) { toastError(e); } finally { btn.disabled = false; btn.lastChild.textContent = old; }
  }

  renderStatus();
  const el = h('div', { class: 'field' }, h('span', null, label),
    h('div', { class: 'row' }, input, btn),
    results, status, mapEl, lockBar);
  if (point) setTimeout(() => showMap(), 0);
  return {
    el,
    get: () => ({ address: input.value.trim(), lat: point?.lat ?? null, lng: point?.lng ?? null }),
    set: (v) => {
      if (editing) cancelEdit();
      input.value = v.address || '';
      point = v.lat != null ? { lat: v.lat, lng: v.lng } : null;
      reference = point;
      referenceLabel = v.address || '';
      approx = false;
      manual = false;
      renderStatus();
      if (point) showMap(); else { placeMarker(null); mapEl.classList.add('hidden'); renderLock(); }
    },
    hasPoint: () => !!point,
    /** true enquanto um ajuste no mapa não foi confirmado nem cancelado. */
    isEditing: () => editing,
  };
}
