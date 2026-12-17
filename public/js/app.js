// Ponto de entrada: autenticação, layout e roteamento por hash.
import { api, TAB_ID } from './api.js';
import { h, clear, fill, icon, avatar, toastError, profileLabel, applyTheme, themeButton } from './dom.js';

import { renderLogin, renderStrongPassword } from './views/login.js';
import { renderHome, newBoardModal } from './views/home.js';
import { renderTasks } from './views/tasks.js';
import { renderBoard } from './views/board.js';
import { renderUsers } from './views/users.js';
import { renderProfile } from './views/profile.js';
import { renderFirmwareList, renderFirmwareModel } from './views/firmware.js';
import { renderCalendar } from './views/calendar.js';
import { renderReports } from './views/reports.js';
import { renderIntegrations } from './views/integrations.js';
import { renderTrash } from './views/trash.js';
import { renderArchived } from './views/archived.js';
import { renderSchedule } from './views/schedule.js';
import { renderTechnicians, renderClients } from './views/people.js';
import { renderClientPage } from './views/client.js';
import { openShareDialog } from './views/share.js';
import { renderScripts } from './views/scripts.js';
import { renderBrand } from './views/brand.js';
import { renderTechHome, renderMySchedule } from './views/tech.js';

applyTheme(); // antes de desenhar qualquer tela, para não piscar o tema errado

export const state = {
  user: null,
  users: [],
  boards: [],
  archivedCount: 0,
  usersById: new Map(),
};

const root = document.getElementById('root');
let shell = null; // { app, sidebar, main }
let cleanup = null;

export async function loadUsers() {
  const { users } = await api.get('/api/users');
  state.users = users;
  state.usersById = new Map(users.map((u) => [u.id, u]));
}

export async function refreshBoards() {
  const { boards, archived_count } = await api.get('/api/boards');
  state.boards = boards;
  state.archivedCount = archived_count || 0;
  if (shell) renderSidebar();
}

export const navigate = (hash) => { location.hash = hash; };

export const isAdmin = () => state.user?.role === 'admin';
/** Administrador ou perfil "Acesso total": altera e exclui qualquer conteúdo (sem usuários e configurações). */
export const hasFullContent = () => isAdmin() || state.user?.role === 'content';
/** Perfil Técnico: só a própria agenda. */
export const isTechnician = () => !!state.user?.technician_id && state.user?.role === 'member';
export const AREAS = ['suporte', 'agendamento', 'marketing'];
/** Setores do usuário logado (administrador tem todos). */
export const mySectors = () => (hasFullContent() ? [...AREAS] : (state.user?.sectors || []));
/**
 * Pode alterar nesta área? 'quadros' (qualquer setor), 'suporte' (equipamentos, firmwares, scripts),
 * 'agendamento' (técnicos, clientes, agenda) ou 'marketing' (marca e materiais). Administrador pode tudo.
 */
export const canEdit = (area = 'quadros') => hasFullContent() || (area === 'quadros' ? mySectors().length > 0 : mySectors().includes(area));
/** Valores em dinheiro: só Agendamento e administradores. */
export const canSeeMoney = () => canEdit('agendamento');
/** Marca e materiais: administradores e o setor de Marketing. */
export const canEditBrand = () => canEdit('marketing');
/** Pode excluir algo criado por ownerId? (admin, ou o próprio autor se for do setor responsável). */
export const canDeleteOwned = (ownerId, area = 'quadros') => hasFullContent() || (canEdit(area) && ownerId === state.user?.id);

async function boot() {
  try {
    const { user } = await api.get('/api/auth/me');
    state.user = user;
  } catch {
    state.user = null;
  }
  if (!state.user) {
    shell = null;
    const { needsSetup } = await api.get('/api/auth/status');
    fill(root, renderLogin({ needsSetup, onLogin: boot }));
    return;
  }
  if (state.user.must_change_password) {
    shell = null;
    fill(root, renderStrongPassword({ user: state.user, onDone: boot, onLogout: logout }));
    return;
  }
  if (!isTechnician()) await Promise.all([loadUsers(), refreshBoards()]);
  buildShell();
  route();
  connectLive();
}

// ---------- Tempo real ----------
// O servidor avisa (sem dados) quando algo muda; a tela atual recarrega se o assunto for dela.
let live = null;
let liveResumed = false; // reabriu depois de voltar do cache de "voltar" do navegador
let livePending = false;
let liveTimer = null;
function viewTopics(hash) {
  if (isTechnician()) return ['schedule'];
  if (hash === '#/' || hash === '') return ['boards', 'schedule'];
  if (/^#\/(board\/|tasks$|archived$)/.test(hash)) return ['boards'];
  if (/^#\/(schedule|technicians|clients)/.test(hash)) return ['schedule', 'firmware', 'scripts'];
  if (hash.startsWith('#/firmware')) return ['firmware', 'brand', 'scripts'];
  if (hash === '#/scripts') return ['scripts', 'firmware', 'schedule'];
  if (hash.startsWith('#/brand')) return ['brand', 'firmware'];
  if (hash === '#/calendar') return ['boards', 'firmware'];
  if (hash === '#/trash') return ['trash', 'boards', 'firmware', 'scripts', 'brand'];
  if (hash === '#/users') return ['users'];
  return []; // relatórios, perfil, integração: sem recarga automática
}
/** Não atrapalha quem está mexendo: espera fechar janelas, menus, arrastes e campos em edição. */
function liveBusy() {
  const a = document.activeElement;
  return !!(document.querySelector('.modal-backdrop, .menu, .dragging') || document.hidden
    || (a && shell?.main.contains(a) && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)));
}
async function applyLive() {
  if (!livePending || !shell) return;
  if (liveBusy()) { clearTimeout(liveTimer); liveTimer = setTimeout(applyLive, 1500); return; }
  livePending = false;
  try {
    if (currentView?.refresh) await currentView.refresh();
    else await route({ soft: true });
  } catch {}
}
function onLive(topics) {
  if (!isTechnician()) {
    if (topics.includes('boards')) refreshBoards().catch(() => {}); // menu lateral (quadros e atrasadas)
    if (topics.includes('users')) loadUsers().catch(() => {});
  }
  if (!topics.some((t) => viewTopics(location.hash || '#/').includes(t))) return;
  livePending = true;
  clearTimeout(liveTimer);
  liveTimer = setTimeout(applyLive, 400); // junta vários avisos seguidos numa recarga só
}
function connectLive() {
  live?.close();
  if (!state.user || !window.EventSource) return;
  let opened = false;
  live = new EventSource(`/api/events?tab=${TAB_ID}`);
  live.onmessage = (e) => { try { onLive(JSON.parse(e.data).topics || []); } catch {} };
  live.onopen = async () => {
    if (!opened) { opened = true; if (!liveResumed) return; liveResumed = false; }
    // Reconectou (servidor reiniciou ou meu perfil mudou): confere o perfil e atualiza a tela.
    try {
      const { user } = await api.get('/api/auth/me');
      const key = (u) => JSON.stringify([u.role, u.sectors, u.technician_id]);
      if (key(user) !== key(state.user)) { state.user = user; boot(); return; }
    } catch { return; }
    livePending = true;
    applyLive();
  };
}
// Página guardada no cache de "voltar" do navegador: fecha a conexão de tempo real (senão ela segue
// aberta e ocupa uma das ~6 conexões que o navegador permite por site) e reabre ao voltar, conferindo
// o perfil e atualizando a tela com o que mudou enquanto a página estava guardada.
window.addEventListener('pagehide', () => { live?.close(); live = null; });
window.addEventListener('pageshow', (e) => { if (e.persisted && state.user) { liveResumed = true; connectLive(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && livePending) applyLive(); });
// Fechou uma janela (modal) com aviso pendente: aplica.
new MutationObserver(() => { if (livePending && !document.querySelector('.modal-backdrop')) { clearTimeout(liveTimer); liveTimer = setTimeout(applyLive, 300); } })
  .observe(document.body, { childList: true });

function buildShell() {
  const sidebar = h('aside', { class: 'sidebar' });
  const main = h('main', { class: 'main', id: 'main' });
  const app = h('div', { class: 'app' },
    sidebar,
    h('div', { style: { minWidth: 0, display: 'flex', flexDirection: 'column', height: '100vh' } },
      h('div', { class: 'mobile-bar' },
        h('button', { class: 'icon-btn', 'aria-label': 'Abrir menu', onclick: () => app.classList.toggle('nav-open') }, icon('menu')),
        h('img', { src: '/img/logo-taskfield.svg', alt: 'TaskField' })),
      main));
  main.style.flex = '1';
  setupSidebarResize(app);
  shell = { app, sidebar, main };
  ['quadros', ...AREAS].forEach((a) => document.body.classList.toggle(`no-${a}`, !canEdit(a)));
  fill(root, app);
  renderSidebar();
}

// ---------- Menu lateral: largura ajustável e recolhível (guardado no navegador) ----------
const SIDEBAR_KEY = 'planner-sidebar';
const SIDEBAR_MIN = 200, SIDEBAR_MAX = 380, SIDEBAR_DEFAULT = 248, SIDEBAR_COLLAPSED = 72;
function sidebarPrefs() {
  try { return { width: SIDEBAR_DEFAULT, collapsed: false, ...JSON.parse(localStorage.getItem(SIDEBAR_KEY) || '{}') }; } catch { return { width: SIDEBAR_DEFAULT, collapsed: false }; }
}
function setupSidebarResize(app) {
  let prefs = sidebarPrefs();
  const save = () => { try { localStorage.setItem(SIDEBAR_KEY, JSON.stringify(prefs)); } catch {} };
  const clamp = (w) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(w)));
  const toggle = h('button', { class: 'sidebar-toggle', type: 'button' });
  const apply = () => {
    app.classList.toggle('nav-collapsed', prefs.collapsed);
    app.style.setProperty('--sidebar', `${prefs.collapsed ? SIDEBAR_COLLAPSED : clamp(prefs.width)}px`);
    const label = prefs.collapsed ? 'Expandir o menu' : 'Recolher o menu';
    toggle.title = label; toggle.setAttribute('aria-label', label);
    toggle.replaceChildren(icon(prefs.collapsed ? 'right' : 'left'));
    handle.setAttribute('aria-valuenow', String(prefs.collapsed ? SIDEBAR_COLLAPSED : clamp(prefs.width)));
  };
  const setCollapsed = (c) => { prefs.collapsed = c; apply(); save(); };
  const handle = h('div', {
    class: 'sidebar-resizer', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': 'Largura do menu',
    'aria-valuemin': String(SIDEBAR_MIN), 'aria-valuemax': String(SIDEBAR_MAX),
    title: 'Arraste para mudar a largura do menu. Clique duas vezes para recolher ou expandir.',
    ondblclick: () => setCollapsed(!prefs.collapsed),
    onkeydown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCollapsed(!prefs.collapsed); return; }
      const step = e.key === 'ArrowRight' ? 16 : e.key === 'ArrowLeft' ? -16 : 0;
      if (!step) return;
      e.preventDefault();
      if (prefs.collapsed) { if (step > 0) setCollapsed(false); return; }
      if (step < 0 && prefs.width <= SIDEBAR_MIN) { setCollapsed(true); return; }
      prefs.width = clamp(prefs.width + step); apply(); save();
    },
    onpointerdown: (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      app.classList.add('resizing');
      const move = (ev) => {
        const x = ev.clientX;
        if (x < SIDEBAR_MIN - 60) { if (!prefs.collapsed) { prefs.collapsed = true; apply(); } return; }
        prefs.collapsed = false; prefs.width = clamp(x); apply();
      };
      const up = () => {
        app.classList.remove('resizing');
        handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
        save();
      };
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
    },
  });
  toggle.addEventListener('click', () => setCollapsed(!prefs.collapsed));
  app.append(handle, toggle);
  apply();
}

function renderSidebar() {
  const { sidebar } = shell;
  const hash = location.hash || '#/';
  const link = (href, ico, label, extra) => h('a', { class: `nav-link${hash === href || (href !== '#/' && hash.startsWith(href + '/')) ? ' active' : ''}`, href, title: label }, icon(ico), h('span', { class: 'label' }, label), extra);
  const userBox = () => h('div', { class: 'user-box' },
    avatar(state.user, 'lg'),
    h('a', { class: 'info', href: '#/profile', style: { color: 'inherit', textDecoration: 'none' } },
      h('div', { class: 'name' }, state.user.name),
      h('div', { class: 'role' }, profileLabel(state.user))),
    themeButton(),
    h('button', { class: 'icon-btn', title: 'Sair', 'aria-label': 'Sair', onclick: logout }, icon('logout')));

  if (isTechnician()) {
    fill(sidebar,
      h('a', { class: 'brand', href: '#/' }, h('img', { src: '/img/logo-taskfield.svg', alt: 'TaskField' })),
      link('#/', 'home', 'Início'),
      link('#/my-schedule', 'calendar', 'Minha agenda'),
      h('div', { class: 'spacer' }),
      userBox());
    return;
  }

  fill(sidebar, 
    h('a', { class: 'brand', href: '#/' }, h('img', { src: '/img/logo-taskfield.svg', alt: 'TaskField' })),
    link('#/', 'home', 'Início'),
    link('#/tasks', 'tasks', 'Minhas tarefas'),
    h('div', { class: 'nav-section' }, 'Quadros',
      h('button', { class: 'icon-btn', 'data-write': true, style: { width: '24px', height: '24px' }, 'aria-label': 'Novo quadro', title: 'Novo quadro', onclick: () => newBoardModal() }, icon('plus'))),
    state.boards.length
      ? state.boards.map((b) => h('a', { class: `nav-link${hash === `#/board/${b.id}` ? ' active' : ''}`, href: `#/board/${b.id}`, title: b.name },
        h('span', { class: 'dot', style: { background: b.color } }), h('span', { class: 'label' }, b.name),
        b.cards_late > 0 && h('span', { class: 'badge red', title: 'Tarefas atrasadas' }, b.cards_late)))
      : h('div', { class: 'faint small', style: { padding: '4px 10px' } }, 'Nenhum quadro ainda'),
    state.archivedCount > 0 && h('a', { class: `nav-link small-link${hash === '#/archived' ? ' active' : ''}`, href: '#/archived' },
      icon('archive'), h('span', { class: 'label' }, 'Arquivados'), h('span', { class: 'badge' }, state.archivedCount)),
    h('div', { class: 'nav-section' }, 'Campo'),
    link('#/schedule', 'truck', 'Agendamentos'),
    link('#/technicians', 'user', 'Técnicos'),
    link('#/clients', 'pin', 'Clientes'),
    h('div', { class: 'nav-section' }, 'Marketing'),
    link('#/brand', 'megaphone', 'Marca e materiais'),
    h('div', { class: 'nav-section' }, 'Engenharia'),
    h('a', { class: `nav-link${hash.startsWith('#/firmware') ? ' active' : ''}`, href: '#/firmware' }, icon('chip'), h('span', { class: 'label' }, 'Firmware')),
    link('#/scripts', 'code', 'Scripts'),
    link('#/calendar', 'calendar', 'Calendário'),
    link('#/reports', 'chart', 'Relatórios'),
    link('#/integrations', 'key', 'Integração com IA'),
    link('#/trash', 'trash', 'Lixeira'),
    state.user.role === 'admin' && [h('div', { class: 'nav-section' }, 'Administração'), link('#/users', 'users', 'Usuários')],
    h('div', { class: 'spacer' }),
    h('button', { class: 'nav-link small-link', onclick: openShareDialog }, icon('share'), h('span', { class: 'label' }, 'Compartilhar acesso')),
    h('div', { class: 'user-box' },
      avatar(state.user, 'lg'),
      h('a', { class: 'info', href: '#/profile', style: { color: 'inherit', textDecoration: 'none' } },
        h('div', { class: 'name' }, state.user.name),
        h('div', { class: 'role' }, profileLabel(state.user))),
      themeButton(),
    h('button', { class: 'icon-btn', title: 'Sair', 'aria-label': 'Sair', onclick: logout }, icon('logout'))),
  );
}

async function logout() {
  live?.close();
  live = null;
  try { await api.post('/api/auth/logout'); } catch {}
  state.user = null;
  location.hash = '#/';
  boot();
}

let currentView = null; // { key, update?, cleanup? }

async function route({ soft = false } = {}) {
  if (!shell) return;
  const hash = location.hash || '#/';
  shell.app.classList.remove('nav-open');

  // Mesmo quadro, só mudou o cartão aberto: não recarrega a página.
  const bm = hash.match(/^#\/board\/(\d+)(?:\/card\/(\d+))?$/);
  if (bm && currentView?.key === `board:${bm[1]}` && currentView.update) {
    currentView.update(bm[2] ? Number(bm[2]) : null);
    return;
  }

  cleanup?.();
  cleanup = null;
  currentView = null;
  renderSidebar();
  const main = shell.main;
  const scroll = main.scrollTop;
  if (!soft) { clear(main); main.append(h('div', { class: 'loading' }, h('div', { class: 'spinner' }))); }
  try {
    let m;
    let view;
    if (isTechnician()) { // Técnico: só o início e a própria agenda
      if (hash === '#/my-schedule') view = await renderMySchedule();
      else if (hash === '#/profile') view = await renderProfile();
      else view = await renderTechHome();
    } else if (hash === '#/' || hash === '') view = await renderHome();
    else if (hash === '#/tasks') view = await renderTasks();
    else if ((m = hash.match(/^#\/board\/(\d+)(?:\/card\/(\d+))?$/))) view = await renderBoard(Number(m[1]), m[2] ? Number(m[2]) : null);
    else if (hash === '#/schedule') view = await renderSchedule();
    else if (hash === '#/technicians') view = await renderTechnicians();
    else if (hash === '#/clients') view = await renderClients();
    else if ((m = hash.match(/^#\/clients\/(\d+)$/))) view = await renderClientPage(Number(m[1]));
    else if (hash === '#/calendar') view = await renderCalendar();
    else if (hash === '#/reports') view = await renderReports();
    else if (hash === '#/integrations') view = await renderIntegrations();
    else if (hash === '#/trash') view = await renderTrash();
    else if (hash === '#/archived') view = await renderArchived();
    else if (hash === '#/firmware') view = await renderFirmwareList();
    else if ((m = hash.match(/^#\/firmware\/(\d+)$/))) view = await renderFirmwareModel(Number(m[1]));
    else if (hash === '#/scripts') view = await renderScripts();
    else if (hash === '#/brand') view = await renderBrand();
    else if ((m = hash.match(/^#\/brand\/(\d+)$/))) view = await renderBrand(Number(m[1]));
    else if (hash === '#/users' && state.user.role === 'admin') view = await renderUsers();
    else if (hash === '#/profile') view = await renderProfile();
    else view = { el: h('div', { class: 'page' }, h('h1', null, 'Página não encontrada'), h('p', { class: 'muted' }, h('a', { href: '#/' }, 'Voltar ao início'))) };
    fill(main, view.el);
    if (soft) main.scrollTop = scroll;
    cleanup = view.cleanup || null;
    currentView = { key: bm ? `board:${bm[1]}` : hash, update: view.update, refresh: view.refresh };
    view.mounted?.();
  } catch (e) {
    fill(main, h('div', { class: 'page' }, h('h1', null, 'Erro ao carregar'), h('p', { class: 'muted' }, e.message)));
    if (e.status !== 401) toastError(e);
  }
}

window.addEventListener('hashchange', route);
window.addEventListener('auth:expired', () => { if (state.user) { state.user = null; boot(); } });
boot();
