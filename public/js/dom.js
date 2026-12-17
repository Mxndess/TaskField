// Utilitários de DOM e interface. Todo texto do usuário entra via textContent (sem innerHTML).

/** Regras de senha (as mesmas que o servidor confere). */
export const PASSWORD_MIN = 8;
export const PASSWORD_HINT = 'Mínimo de 8 caracteres, misturando letras com números ou símbolos. Não use seu nome, seu e-mail, o nome da empresa nem senhas comuns. Dica: uma frase curta, como "cafe-quente-na-obra-27".';

/** Cria um elemento: h('div', { class: 'x', onclick: fn }, 'texto', filho) */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'selected') el.selected = !!v;
      else if (k.startsWith('--')) el.style.setProperty(k, v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) { el.replaceChildren(); return el; }

/** Limpa o elemento e insere os filhos (aceita arrays aninhados, ignora null/false). */
export function fill(el, ...children) { el.replaceChildren(); append(el, children); return el; }

// Ícones (SVG estáticos e confiáveis).
const ICONS = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  tasks: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/>',
  board: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 010 7M18 14.8c1.8.8 3 2.6 3.5 5.2"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  logout: '<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11"/>',
  dots: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  comment: '<path d="M4 5h16v11H9l-5 4V5z"/>',
  clip: '<path d="M20 11l-8.5 8.5a5 5 0 01-7-7L13 4a3.5 3.5 0 015 5l-8.5 8.5a2 2 0 01-3-3L14 7"/>',
  list: '<path d="M4 7h3M4 12h3M4 17h3M10 7h10M10 12h10M10 17h10"/>',
  text: '<path d="M4 6h16M4 11h16M4 16h10"/>',
  flag: '<path d="M5 21V4M5 4h12l-2 4 2 4H5"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8L3 12z"/><circle cx="7.5" cy="8.5" r="1.3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4.5 4.2-7 8-7s7 2.5 8 7"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v11h14V9M10 13h4"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3"/>',
  share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  columns: '<path d="M4 4h16v16H4zM12 4v16"/>',
  left: '<path d="M15 5l-7 7 7 7"/>',
  right: '<path d="M9 5l7 7-7 7"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16"/>',
  truck: '<path d="M3 6h11v10H3zM14 9h4l3 3v4h-7"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
  pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 0114 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>',
  alert: '<path d="M12 3l10 18H2L12 3z"/><path d="M12 10v4M12 17.5v.5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9.5" r="1.8"/><path d="M21 16l-5-5-9 9"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z"/>',
  palette: '<path d="M12 3a9 9 0 100 18c1.1 0 1.9-.8 1.9-1.8 0-.5-.2-.9-.5-1.2-.3-.4-.5-.8-.5-1.3 0-1 .8-1.7 1.8-1.7H17a4 4 0 004-4c0-4.4-4-8-9-8z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/>',
  megaphone: '<path d="M3 10v4h3l8 4V6l-8 4H3z"/><path d="M18 9a4 4 0 010 6"/>',
};

// ---------- Tema (escuro/claro), guardado no navegador de cada pessoa ----------
const THEME_KEY = 'planner-theme';
export function currentTheme() {
  try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
}
export function applyTheme(theme = currentTheme()) {
  if (theme === 'light') document.documentElement.dataset.theme = 'light';
  else delete document.documentElement.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#F2F6F6' : '#05090B');
}
export function toggleTheme() {
  const next = currentTheme() === 'light' ? 'dark' : 'light';
  try { localStorage.setItem(THEME_KEY, next); } catch {}
  applyTheme(next);
  return next;
}
/** Botão de sol/lua que troca o tema. */
export function themeButton() {
  const btn = h('button', { class: 'icon-btn theme-btn' });
  const paint = () => {
    const light = currentTheme() === 'light';
    const label = light ? 'Usar tema escuro' : 'Usar tema claro';
    btn.title = label; btn.setAttribute('aria-label', label);
    btn.replaceChildren(icon(light ? 'moon' : 'sun'));
  };
  btn.addEventListener('click', () => { toggleTheme(); paint(); });
  paint();
  return btn;
}

export function icon(name, cls = '') {
  const s = h('span', { class: `icon ${cls}`, 'aria-hidden': 'true' });
  s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
  return s;
}

// ---------- Toasts ----------
export function toast(msg, type = 'ok') {
  const t = h('div', { class: `toast ${type}`, role: 'status' }, msg);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), type === 'error' ? 5000 : 2800);
}
export const toastError = (e) => toast(e?.message || String(e), 'error');

// ---------- Modal ----------
export function openModal({ title, body, footer, wide = false, onClose, header, autofocus = true }) {
  const prevFocus = document.activeElement;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
    prevFocus?.focus?.();
    onClose?.();
  };
  const onKey = (e) => {
    const all = document.querySelectorAll('.modal-backdrop');
    if (e.key === 'Escape' && all[all.length - 1] === backdrop && !document.querySelector('.menu')) close();
  };
  const modal = h('div', { class: `modal${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true' },
    header || h('div', { class: 'modal-head' },
      h('h2', null, title),
      h('button', { class: 'icon-btn', 'aria-label': 'Fechar', onclick: () => close() }, icon('close'))),
    body && h('div', { class: header ? '' : 'modal-body' }, body),
    footer && h('div', { class: 'modal-foot' }, footer),
  );
  const backdrop = h('div', { class: 'modal-backdrop', onmousedown: (e) => { if (e.target === backdrop) close(); } }, modal);
  document.body.append(backdrop);
  document.addEventListener('keydown', onKey);
  if (autofocus) setTimeout(() => modal.querySelector('input, textarea, select')?.focus(), 30);
  return { close, modal };
}

export function confirmDialog(message, { okText = 'Confirmar', danger = true } = {}) {
  return new Promise((resolve) => {
    let result = false;
    const m = openModal({
      title: 'Confirmação',
      body: h('p', { class: 'muted' }, message),
      footer: [
        h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancelar'),
        h('button', { class: `btn ${danger ? 'danger' : ''}`, onclick: () => { result = true; m.close(); } }, okText),
      ],
      onClose: () => resolve(result),
    });
  });
}

/** Formulário em modal. fields: [{name,label,type,value,options,required,placeholder}] */
export function formModal({ title, fields, submitText = 'Salvar', onSubmit, extra }) {
  const err = h('div', { class: 'form-error' });
  const inputs = {};
  const form = h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    const values = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.value]));
    btn.disabled = true;
    try {
      await onSubmit(values);
      m.close();
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false;
    }
  } },
  fields.map((f) => {
    let input;
    if (f.type === 'select') {
      input = h('select', { class: 'input', name: f.name }, f.options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(f.value) }, l)));
    } else if (f.type === 'textarea') {
      input = h('textarea', { class: 'input', name: f.name, placeholder: f.placeholder, value: f.value ?? '' });
    } else if (f.type === 'heading') {
      return h('div', { class: 'form-heading' }, h('b', null, f.label), f.hint && h('small', { class: 'faint' }, f.hint));
    } else if (f.type === 'checkbox') {
      input = h('input', { type: 'checkbox', name: f.name, checked: f.value });
      inputs[f.name] = input;
      return h('label', { class: 'check' }, input, f.hint ? h('span', null, h('b', null, f.label), h('small', { class: 'faint', style: { display: 'block' } }, f.hint)) : f.label);
    } else {
      input = h('input', { class: 'input', name: f.name, type: f.type || 'text', value: f.value ?? '', placeholder: f.placeholder,
        required: f.required, minlength: f.minlength, autocomplete: f.autocomplete || 'off' });
    }
    inputs[f.name] = input;
    return h('label', { class: 'field' }, h('span', null, f.label), input, f.hint && h('small', { class: 'faint' }, f.hint));
  }),
  extra?.(inputs),
  err);
  const btn = h('button', { class: 'btn', type: 'submit' }, submitText);
  const m = openModal({
    title,
    body: form,
    footer: [h('button', { class: 'btn ghost', type: 'button', onclick: () => m.close() }, 'Cancelar'), btn],
  });
  btn.addEventListener('click', () => form.requestSubmit());
  return m;
}

// ---------- Menu suspenso ----------
export function openMenu(anchor, items) {
  document.querySelector('.menu')?.remove();
  const menu = h('div', { class: 'menu', role: 'menu' },
    items.filter(Boolean).map((it) => it === '-' ? h('hr') :
      h('button', { class: it.danger ? 'danger' : '', role: 'menuitem', onclick: () => { close(); it.onclick(); } },
        it.icon && icon(it.icon), it.label)));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8))}px`;
  menu.style.top = `${r.bottom + mh + 6 > window.innerHeight ? r.top - mh - 6 : r.bottom + 6}px`;
  const close = () => { menu.remove(); document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', esc, true); };
  const outside = (e) => { if (!menu.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  setTimeout(() => { document.addEventListener('mousedown', outside, true); document.addEventListener('keydown', esc, true); });
  return close;
}

// ---------- Formatação ----------
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** '2026-11-24' -> '24 nov' (ano incluso se diferente do atual) */
export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const yr = y !== new Date().getFullYear() ? ` ${y}` : '';
  return `${d} ${MONTHS[m - 1]}${yr}`;
}

/** Classe de status do prazo: late | today | soon | '' */
export function dueStatus(iso, done) {
  if (!iso || done) return done && iso ? 'ok' : '';
  const t = todayISO();
  if (iso < t) return 'late';
  if (iso === t) return 'today';
  return '';
}

/** Converte data/hora do SQLite (UTC) ou ISO para Date. */
export function parseTs(ts) {
  if (!ts) return null;
  return new Date(ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z');
}

export function fmtRelative(ts) {
  const d = parseTs(ts);
  if (!d) return '';
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return 'agora';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  if (s < 86400 * 7) return `há ${Math.floor(s / 86400)} d`;
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

// ---------- Avatares ----------
const AVATAR_COLORS = ['#0D9488', '#F59E0B', '#1fa971', '#5b4bdb', '#2fa6d9', '#E0302A', '#c2410c', '#0e7490'];
export function initials(name = '?') {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] || '') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase() || '?';
}
export function avatar(user, size = '') {
  if (!user) return null;
  return h('span', { class: `avatar ${size}`, title: user.name, style: { background: AVATAR_COLORS[user.id % AVATAR_COLORS.length] } }, initials(user.name));
}

export const ROLE_LABELS = { admin: 'Administrador', member: 'Membro' };
export const SECTOR_LABELS = { suporte: 'Suporte', agendamento: 'Agendamento', marketing: 'Marketing' };
export const SECTOR_BADGE = { suporte: 'cyan', agendamento: 'green', marketing: 'purple' };
/** Perfis de acesso por extenso: "Administrador" ou os setores ("Suporte · Marketing"). */
export const profileLabel = (u) => (u?.role === 'admin' ? 'Administrador' : u?.role === 'content' ? 'Acesso total' : u?.technician_id ? 'Técnico'
  : (u?.sectors || []).map((s) => SECTOR_LABELS[s] || s).join(' · ') || 'Sem perfil');

export const PRIORITIES = [
  { v: 0, label: 'Nenhuma' }, { v: 1, label: 'Baixa' }, { v: 2, label: 'Média' }, { v: 3, label: 'Alta' }, { v: 4, label: 'Urgente' },
];
export const BOARD_COLORS = ['#0D9488', '#2DD4BF', '#F59E0B', '#3ecf8e', '#FFB547', '#ff6b6b', '#C9BCFF', '#5b4bdb'];

/**
 * Copia texto para a área de transferência. Funciona também em http://IP-da-rede, onde o navegador
 * bloqueia navigator.clipboard (só liberado em HTTPS/localhost): nesse caso usa um campo oculto + execCommand.
 * Retorna true se copiou.
 */
export async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* tenta o método alternativo */ }
  }
  const ta = h('textarea', { readonly: true, 'aria-hidden': 'true', style: { position: 'fixed', top: '0', left: '-9999px', opacity: '0' } });
  ta.value = text;
  // Dentro de um modal, o campo precisa ficar no modal (o foco não sai dele).
  (document.activeElement?.closest('.modal') || document.body).append(ta);
  const prev = document.activeElement;
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  prev?.focus?.();
  return ok;
}

/** Botão "Copiar" padrão: copia e avisa; se o navegador bloquear, seleciona o texto para Ctrl+C. */
export async function copyWithFeedback(text, selectEl, okMsg = 'Copiado.') {
  if (await copyText(text)) { toast(okMsg); return; }
  if (selectEl) {
    const range = document.createRange();
    range.selectNodeContents(selectEl);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  toast('Não deu para copiar automaticamente. O texto foi selecionado: pressione Ctrl+C.', 'error');
}

/** Debounce simples. */
export function debounce(fn, ms = 300) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
