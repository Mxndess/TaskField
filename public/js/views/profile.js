import { api } from '../api.js';
import { h, icon, avatar, toast, profileLabel, PASSWORD_MIN, PASSWORD_HINT } from '../dom.js';
import { state } from '../app.js';

export async function renderProfile() {
  const err = h('div', { class: 'form-error' });
  const form = h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const d = Object.fromEntries(new FormData(form));
      if (d.password !== d.confirm) { err.textContent = 'As senhas não conferem.'; return; }
      try {
        await api.post('/api/auth/password', { current: d.current, password: d.password });
        form.reset();
        toast('Senha alterada.');
      } catch (ex) { err.textContent = ex.message; }
    },
  },
  h('label', { class: 'field' }, h('span', null, 'Senha atual'), h('input', { class: 'input', type: 'password', name: 'current', required: true, autocomplete: 'current-password' })),
  h('label', { class: 'field' }, h('span', null, 'Nova senha'), h('input', { class: 'input', type: 'password', name: 'password', required: true, minlength: PASSWORD_MIN, autocomplete: 'new-password' })),
  h('label', { class: 'field' }, h('span', null, 'Confirmar nova senha'), h('input', { class: 'input', type: 'password', name: 'confirm', required: true, minlength: PASSWORD_MIN, autocomplete: 'new-password' })),
  h('p', { class: 'small muted' }, PASSWORD_HINT),
  err,
  h('div', null, h('button', { class: 'btn', type: 'submit' }, 'Alterar senha')));

  const u = state.user;
  const el = h('div', { class: 'page', style: { maxWidth: '640px' } },
    h('div', { class: 'page-head' }, h('h1', null, 'Meu perfil')),
    h('div', { class: 'panel', style: { marginBottom: '20px' } },
      h('div', { class: 'panel-body row', style: { gap: '16px' } },
        avatar(u, 'lg'),
        h('div', null, h('h3', null, u.name), h('p', { class: 'muted small' }, `${u.email} · ${profileLabel(u)}`)))),
    h('div', { class: 'panel', style: { marginBottom: '20px' } },
      h('div', { class: 'panel-head' }, h('h3', null, 'Alterar senha')),
      h('div', { class: 'panel-body' }, form)),
    h('div', { class: 'panel' },
      h('div', { class: 'panel-head' }, icon('download'), h('h3', null, 'Atalho na área de trabalho')),
      h('div', { class: 'panel-body stack' },
        h('p', { class: 'muted small' }, 'Crie um atalho com o ícone da TaskField que abre o planner neste computador. Pode repetir em qualquer PC da rede.'),
        h('div', null,
          h('b', { class: 'small' }, 'Opção 1: instalador (Windows)'),
          h('p', { class: 'muted small', style: { margin: '4px 0 8px' } }, 'Baixe e dê dois cliques no arquivo. Se o Windows avisar que o arquivo é desconhecido, clique em "Mais informações" e depois em "Executar assim mesmo".'),
          h('a', { class: 'btn sm', href: '/api/shortcut/windows', download: '' }, icon('download'), 'Baixar instalador do atalho')),
        h('div', null,
          h('b', { class: 'small' }, 'Opção 2: pelo navegador'),
          h('p', { class: 'muted small', style: { marginTop: '4px' } },
            'Chrome: menu ⋮ → Transmitir, salvar e compartilhar → Criar atalho → marque "Abrir como janela". ',
            'Edge: menu ··· → Mais ferramentas → Fixar na barra de tarefas (ou Aplicativos → Instalar este site como aplicativo).')),
        h('p', { class: 'faint small' }, `Endereço deste servidor: ${location.origin}`))));
  return { el };
}
