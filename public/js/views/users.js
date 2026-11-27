import { api } from '../api.js';
import { h, icon, avatar, formModal, openMenu, confirmDialog, toast, toastError, fill, fmtRelative, ROLE_LABELS, ROLE_BADGE } from '../dom.js';
import { state, loadUsers } from '../app.js';

export async function renderUsers() {
  await loadUsers();
  const tbody = h('tbody');
  // ---------- Backup ----------
  const backupBody = h('div', { class: 'panel-body' }, h('div', { class: 'spinner' }));
  const backupBtn = h('button', { class: 'btn ghost sm', onclick: backupNow }, icon('download'), 'Fazer backup agora');
  const backupPanel = h('div', { class: 'panel', style: { marginTop: '20px' } },
    h('div', { class: 'panel-head' }, icon('archive'), h('h3', { class: 'grow' }, 'Backup'), backupBtn),
    backupBody);

  function renderBackup(st) {
    backupBtn.disabled = !st.enabled;
    const line = (label, value) => h('div', { class: 'kv' }, h('span', { class: 'faint' }, label), h('span', null, value));
    fill(backupBody,
      st.enabled
        ? h('div', { class: 'stack', style: { gap: '6px' } },
          line('Situação', h('span', { class: `badge ${st.last ? 'green' : 'orange'}` }, st.last ? 'Ativo' : 'Ativo, aguardando o primeiro backup')),
          line('Último backup', st.last ? `${fmtRelative(st.last.at)} (${Math.max(1, Math.round(st.last.size / 1024))} KB)` : 'ainda nenhum'),
          line('Frequência', `a cada ${st.everyHours} h, mantendo as últimas ${st.keep} cópias (${st.count} hoje)`),
          line('Salvo em', h('span', { class: 'mono small' }, st.dir)),
          line('Banco de dados em', h('span', { class: 'mono small' }, st.dataDir)))
        : h('p', { class: 'muted small' }, 'Backup automático desligado. Defina "backupDir" no arquivo planner.config.json.'));
  }

  async function loadBackup() {
    try { renderBackup(await api.get('/api/admin/backup')); } catch (e) { fill(backupBody, h('p', { class: 'form-error' }, e.message)); }
  }

  async function backupNow() {
    backupBtn.disabled = true;
    try {
      const r = await api.post('/api/admin/backup');
      toast(`Backup feito (${Math.max(1, Math.round(r.size / 1024))} KB${r.uploadsCopied ? `, ${r.uploadsCopied} arquivo(s) novo(s)` : ''}).`);
      renderBackup(r.status);
    } catch (e) { toastError(e); } finally { backupBtn.disabled = false; }
  }

  const el = h('div', { class: 'page', style: { maxWidth: '980px' } },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', null, 'Usuários'),
        h('p', { class: 'sub' }, 'Cada pessoa tem seu próprio login. Membros criam e editam; Visualizadores só consultam; Administradores também gerenciam usuários e a lixeira.')),
      h('button', { class: 'btn orange', onclick: () => userForm() }, icon('plus'), 'Novo usuário')),
    h('div', { class: 'panel', style: { overflowX: 'auto' } },
      h('table', { class: 'table' },
        h('thead', null, h('tr', null, h('th', null, 'Nome'), h('th', { class: 'hide-sm' }, 'E-mail'), h('th', null, 'Perfil'), h('th', null, 'Status'), h('th', null, ''))),
        tbody)),
    backupPanel);

  const render = () => {
    fill(tbody, ...state.users.map((u) => h('tr', { class: u.active ? '' : 'inactive' },
      h('td', null, h('div', { class: 'row' }, avatar(u), h('span', null, u.name), u.id === state.user.id && h('span', { class: 'badge cyan' }, 'você'))),
      h('td', { class: 'hide-sm muted' }, u.email),
      h('td', null, h('span', { class: `badge ${ROLE_BADGE[u.role] || ''}` }, ROLE_LABELS[u.role] || u.role)),
      h('td', null, h('span', { class: `badge ${u.active ? 'green' : 'red'}` }, u.active ? 'Ativo' : 'Desativado')),
      h('td', { style: { textAlign: 'right' } },
        h('button', { class: 'icon-btn', 'aria-label': 'Ações', onclick: (e) => openMenu(e.currentTarget, [
          { icon: 'edit', label: 'Editar', onclick: () => userForm(u) },
          { icon: 'key', label: 'Redefinir senha', onclick: () => resetPassword(u) },
          '-',
          { icon: 'user', label: u.active ? 'Desativar' : 'Reativar', danger: u.active, onclick: () => toggleActive(u) },
        ]) }, icon('dots'))))));
  };

  const reload = async () => { await loadUsers(); render(); };

  function userForm(u) {
    formModal({
      title: u ? 'Editar usuário' : 'Novo usuário',
      submitText: u ? 'Salvar' : 'Criar usuário',
      fields: [
        { name: 'name', label: 'Nome', value: u?.name, required: true },
        { name: 'email', label: 'E-mail', type: 'email', value: u?.email, required: true },
        { name: 'role', label: 'Perfil', type: 'select', value: u?.role || 'member', options: [['member', 'Membro — cria e edita'], ['viewer', 'Visualizador — só consulta'], ['admin', 'Administrador — tudo, inclusive usuários e lixeira']] },
        !u && { name: 'password', label: 'Senha inicial', type: 'password', required: true, minlength: 8, autocomplete: 'new-password', hint: 'Mínimo de 8 caracteres. A pessoa pode alterá-la em "Meu perfil".' },
      ].filter(Boolean),
      onSubmit: async (v) => {
        if (u) await api.patch(`/api/users/${u.id}`, v);
        else await api.post('/api/users', v);
        toast(u ? 'Usuário atualizado.' : 'Usuário criado.');
        await reload();
      },
    });
  }

  function resetPassword(u) {
    formModal({
      title: `Nova senha para ${u.name}`,
      submitText: 'Redefinir',
      fields: [{ name: 'password', label: 'Nova senha', type: 'password', required: true, minlength: 8, autocomplete: 'new-password', hint: 'As sessões abertas dessa pessoa serão encerradas.' }],
      onSubmit: async (v) => {
        await api.patch(`/api/users/${u.id}`, { password: v.password });
        toast('Senha redefinida.');
      },
    });
  }

  async function toggleActive(u) {
    if (u.active && !(await confirmDialog(`Desativar ${u.name}? A pessoa não conseguirá mais entrar, mas o histórico dela será mantido.`, { okText: 'Desativar' }))) return;
    try {
      await api.patch(`/api/users/${u.id}`, { active: !u.active });
      await reload();
    } catch (e) { toastError(e); }
  }

  render();
  loadBackup();
  return { el };
}
