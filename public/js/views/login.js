import { api } from '../api.js';
import { h, PASSWORD_MIN, PASSWORD_HINT } from '../dom.js';

export function renderLogin({ needsSetup, onLogin }) {
  const err = h('div', { class: 'form-error' });
  const btn = h('button', { class: 'btn block', type: 'submit' }, needsSetup ? 'Criar administrador' : 'Entrar');

  const field = (label, attrs) => h('label', { class: 'field' }, h('span', null, label), h('input', { class: 'input', required: true, ...attrs }));

  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const data = Object.fromEntries(new FormData(form));
      if (needsSetup && data.password !== data.confirm) { err.textContent = 'As senhas não conferem.'; return; }
      btn.disabled = true;
      try {
        await api.post(needsSetup ? '/api/auth/setup' : '/api/auth/login', data);
        onLogin();
      } catch (ex) {
        err.textContent = ex.message;
        btn.disabled = false;
      }
    },
  },
  needsSetup && field('Nome', { name: 'name', autocomplete: 'name' }),
  field('E-mail', { name: 'email', type: 'email', autocomplete: 'username' }),
  field('Senha', { name: 'password', type: 'password', minlength: needsSetup ? PASSWORD_MIN : null, autocomplete: needsSetup ? 'new-password' : 'current-password' }),
  needsSetup && field('Confirmar senha', { name: 'confirm', type: 'password', minlength: PASSWORD_MIN, autocomplete: 'new-password' }),
  needsSetup && h('p', { class: 'small muted' }, PASSWORD_HINT),
  err,
  btn);

  return h('div', { class: 'login' },
    routeArt(),
    h('main', { class: 'login-main' },
      h('div', { class: 'login-form' },
        h('img', { src: '/img/logo-taskfield.svg', alt: 'TaskField' }),
        h('h1', null, needsSetup ? 'Configuração inicial' : 'Entrar no TaskField'),
        h('p', { class: 'lead' }, needsSetup ? 'Crie a conta do primeiro administrador.' : 'Use o e-mail e a senha da sua conta.'),
        form,
        !needsSetup && h('a', { class: 'login-shortcut', href: '/api/shortcut/windows', download: '' },
          'Criar atalho na área de trabalho (Windows)'))));
}

/* Mapa de ruas com a rota de um técnico: sai do escritório, passa por duas visitas
   e termina no pino laranja. A rota se desenha uma única vez ao abrir a tela. */
const ROUTE = [[160, 440], [160, 360], [320, 360], [320, 200], [400, 200], [400, 120], [480, 120]];
const STOPS = [[320, 360], [320, 200]];

function routeArt() {
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const d = 'M' + ROUTE.map((p) => p.join(' ')).join(' L');
  const [ex, ey] = ROUTE[ROUTE.length - 1];
  const streets = [];
  for (let v = -400; v <= 1200; v += 80) {
    const avenue = v === 280 || v === 480;
    const attrs = `class="${avenue ? 'avenue' : 'street'}"`;
    streets.push(`<line x1="${v}" y1="-400" x2="${v}" y2="1200" ${attrs}/>`, `<line x1="-400" y1="${v}" x2="1200" y2="${v}" ${attrs}/>`);
  }
  const pin = still
    ? `<g transform="translate(${ex} ${ey})">${pinShape()}</g>`
    : `<g opacity="0">${pinShape()}<set attributeName="opacity" to="1" begin="0.35s" fill="freeze"/>`
      + `<animateMotion dur="2.4s" begin="0.35s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines=".6 0 .2 1" path="${d}"/></g>`;
  const wrap = h('aside', { class: 'login-art', 'aria-hidden': 'true' });
  wrap.innerHTML = `
    <svg viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice">
      <g transform="translate(0 50) rotate(-14 300 400)">
        ${streets.join('')}
        <path d="${d}" class="route-glow" pathLength="1"/>
        <path d="${d}" class="route-line${still ? ' still' : ''}" pathLength="1"/>
        <rect x="${ROUTE[0][0] - 9}" y="${ROUTE[0][1] - 9}" width="18" height="18" rx="4" class="route-start"/>
        ${STOPS.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="7" class="route-stop"/>`).join('')}
        ${pin}
      </g>
    </svg>`;
  wrap.append(h('p', null, 'Agenda, visitas e tarefas da sua equipe, do escritório até o último cliente do dia.'));
  // No celular o mapa vira uma faixa baixa: enquadra o alto do mapa, onde termina a rota.
  const svg = wrap.querySelector('svg');
  const narrow = window.matchMedia?.('(max-width: 860px)');
  const frame = () => svg.setAttribute('preserveAspectRatio', narrow?.matches ? 'xMidYMin slice' : 'xMidYMid slice');
  frame();
  narrow?.addEventListener?.('change', frame);
  return wrap;
}

const pinShape = () => '<circle r="22" class="pin-halo"/><circle r="9" class="pin-dot"/>';

/** Senha fraca descoberta no login: a pessoa cria uma senha forte antes de entrar no sistema. */
export function renderStrongPassword({ user, onDone, onLogout }) {
  const err = h('div', { class: 'form-error' });
  const btn = h('button', { class: 'btn block', type: 'submit' }, 'Salvar nova senha');
  const field = (label, attrs) => h('label', { class: 'field' }, h('span', null, label), h('input', { class: 'input', required: true, type: 'password', ...attrs }));
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const d = Object.fromEntries(new FormData(form));
      if (d.password !== d.confirm) { err.textContent = 'As senhas não conferem.'; return; }
      btn.disabled = true;
      try {
        await api.post('/api/auth/password', { current: d.current, password: d.password });
        onDone();
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    },
  },
  field('Senha atual', { name: 'current', autocomplete: 'current-password' }),
  field('Nova senha', { name: 'password', minlength: PASSWORD_MIN, autocomplete: 'new-password' }),
  field('Confirmar nova senha', { name: 'confirm', minlength: PASSWORD_MIN, autocomplete: 'new-password' }),
  h('p', { class: 'small muted' }, PASSWORD_HINT),
  err,
  btn);

  return h('div', { class: 'auth-wrap' },
    h('div', { class: 'auth-card' },
      h('img', { src: '/img/logo-taskfield.svg', alt: 'TaskField' }),
      h('h1', null, 'Crie uma senha forte'),
      h('p', { class: 'lead' }, `Olá, ${user.name.split(' ')[0]}. Como o TaskField agora pode ser acessado pela internet, a sua senha atual não é mais aceita por ser fácil de adivinhar. Crie uma nova para continuar.`),
      form,
      h('a', { class: 'small', href: '#', style: { display: 'block', textAlign: 'center', marginTop: '18px', color: 'var(--mute)' },
        onclick: (e) => { e.preventDefault(); onLogout(); } }, 'Sair')));
}
