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

  return h('div', { class: 'auth-wrap' },
    h('div', { class: 'auth-card' },
      h('img', { src: '/img/logo-taskfield.svg', alt: 'TaskField' }),
      h('h1', null, needsSetup ? 'Configuração inicial' : 'TaskField'),
      h('p', { class: 'lead' }, needsSetup ? 'Crie a conta do primeiro administrador.' : 'Entre com sua conta para continuar.'),
      form,
      !needsSetup && h('a', { class: 'small', href: '/api/shortcut/windows', download: '',
        style: { display: 'block', textAlign: 'center', marginTop: '18px', color: 'var(--mute)' } },
      'Criar atalho na área de trabalho (Windows)')));
}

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
      h('p', { class: 'lead' }, `Olá, ${user.name.split(' ')[0]}. Como o Planner agora pode ser acessado pela internet, a sua senha atual não é mais aceita por ser fácil de adivinhar. Crie uma nova para continuar.`),
      form,
      h('a', { class: 'small', href: '#', style: { display: 'block', textAlign: 'center', marginTop: '18px', color: 'var(--mute)' },
        onclick: (e) => { e.preventDefault(); onLogout(); } }, 'Sair')));
}
