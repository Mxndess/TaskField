import { api } from '../api.js';
import { h } from '../dom.js';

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
  field('Senha', { name: 'password', type: 'password', minlength: needsSetup ? 8 : null, autocomplete: needsSetup ? 'new-password' : 'current-password' }),
  needsSetup && field('Confirmar senha', { name: 'confirm', type: 'password', minlength: 8, autocomplete: 'new-password' }),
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
