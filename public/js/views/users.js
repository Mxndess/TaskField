import { api } from '../api.js';
import { h, icon, avatar, formModal, openMenu, confirmDialog, toast, toastError, fill, fmtRelative, fmtDate, SECTOR_LABELS, SECTOR_BADGE, PASSWORD_MIN, PASSWORD_HINT } from '../dom.js';
import { state, loadUsers } from '../app.js';
import { resetGeoConfig } from '../map.js';

export async function renderUsers() {
  await loadUsers();
  // Técnicos da agenda, para ligar um login ao perfil Técnico.
  let techs = [];
  try { techs = (await api.get('/api/technicians')).technicians; } catch {}
  const techName = (id) => techs.find((t) => t.id === id)?.name || `técnico #${id}`;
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

  // ---------- Atualização do sistema ----------
  const updBody = h('div', { class: 'panel-body' }, h('div', { class: 'spinner' }));
  const updCheckBtn = h('button', { class: 'btn ghost sm', onclick: () => loadUpdate(true) }, icon('search'), 'Verificar atualizações');
  const updPanel = h('div', { class: 'panel', style: { marginTop: '20px' } },
    h('div', { class: 'panel-head' }, icon('download'), h('h3', { class: 'grow' }, 'Atualização do sistema'), updCheckBtn),
    updBody);
  const commitLine = (c) => h('div', { class: 'upd-commit' },
    h('span', { class: 'mono faint' }, c.hash), h('span', { class: 'grow' }, c.subject),
    h('span', { class: 'faint small', style: { whiteSpace: 'nowrap' } }, fmtDate(c.date.slice(0, 10))));

  function renderUpdate(st, checked) {
    const line = (label, value) => h('div', { class: 'kv' }, h('span', { class: 'faint' }, label), h('span', null, value));
    const canApply = st.supervised && !st.error && !st.dirty.length && st.pending.length > 0;
    fill(updBody, h('div', { class: 'stack', style: { gap: '8px' } },
      line('Versão instalada', st.current ? h('span', null, h('span', { class: 'mono' }, st.current.hash), ` · ${st.current.subject} · ${fmtDate(st.current.date.slice(0, 10))}`) : '—'),
      st.error && h('p', { class: 'form-error' }, st.error),
      !st.supervised && h('p', { class: 'muted small' }, 'Este é um computador de desenvolvimento: a atualização com um clique só fica disponível no servidor instalado pelo 2-importar.'),
      st.dirty.length > 0 && h('p', { class: 'form-error' }, `O código deste servidor tem ${st.dirty.length} arquivo(s) alterado(s) à mão. A atualização fica bloqueada para não perder essas mudanças.`),
      checked && !st.error && (st.pending.length
        ? [h('div', { class: 'section-title' }, `${st.pending.length} novidade(s) disponível(is):`), h('div', { class: 'upd-list' }, st.pending.map(commitLine))]
        : h('p', { class: 'small' }, h('span', { class: 'badge green' }, 'Em dia'), ' O sistema já está na versão mais recente.')),
      canApply && h('div', null, h('button', { class: 'btn orange', onclick: () => applyUpdate(st) }, icon('download'), 'Atualizar agora')),
      !checked && h('p', { class: 'faint small' }, 'Clique em "Verificar atualizações" para ver se há uma versão nova no GitHub.')));
  }

  async function loadUpdate(check = false) {
    updCheckBtn.disabled = true;
    if (check) fill(updBody, h('div', { class: 'row' }, h('div', { class: 'spinner' }), h('span', { class: 'muted small' }, 'Consultando o GitHub…')));
    try { renderUpdate(await api.get(`/api/admin/update${check ? '?check=1' : ''}`), check); }
    catch (e) { fill(updBody, h('p', { class: 'form-error' }, e.message)); }
    finally { updCheckBtn.disabled = false; }
  }

  async function applyUpdate(st) {
    if (!(await confirmDialog(`Instalar ${st.pending.length} novidade(s) agora? Antes é feito um backup do banco. O Planner fica fora do ar por alguns segundos para todo mundo enquanto reinicia.`, { okText: 'Atualizar agora', danger: false }))) return;
    fill(updBody, h('div', { class: 'row' }, h('div', { class: 'spinner' }), h('span', { class: 'muted small' }, 'Fazendo backup e baixando a versão nova…')));
    let r;
    try { r = await api.post('/api/admin/update'); } catch (e) { toastError(e); return loadUpdate(true); }
    if (!r.updated) { toast('Nada para atualizar.'); return loadUpdate(true); }
    fill(updBody, h('div', { class: 'row' }, h('div', { class: 'spinner' }), h('span', { class: 'muted small' }, `Atualizado para ${r.to.hash}. Reiniciando o servidor…`)));
    // Espera o servidor cair e voltar, depois recarrega a página com o código novo.
    await new Promise((ok) => setTimeout(ok, 2500));
    for (let i = 0; i < 60; i++) {
      try { const res = await fetch('/api/auth/status', { cache: 'no-store' }); if (res.ok) { location.reload(); return; } } catch {}
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    fill(updBody, h('p', { class: 'form-error' }, 'O servidor não voltou em 1 minuto. Veja o arquivo servidor.log no computador do servidor.'));
  }

  // ---------- Google Maps ----------
  const GFEATURES = [
    ['geocode', 'Busca de endereço', 'Geocoding API', 'botão "Localizar"'],
    ['autocomplete', 'Sugestões enquanto digita', 'Places API (New)', 'lista de endereços ao digitar'],
    ['routes', 'Distância e tempo de viagem', 'Routes API', 'km por estrada e minutos de carro'],
    ['tiles', 'Mapa do Google', 'Map Tiles API', 'desenho do mapa'],
  ];
  const gBody = h('div', { class: 'panel-body' }, h('div', { class: 'spinner' }));
  const gPanel = h('div', { class: 'panel', style: { marginTop: '20px' } },
    h('div', { class: 'panel-head' }, icon('pin'), h('h3', { class: 'grow' }, 'Google Maps')), gBody);
  let gTest = null;

  function renderGoogle(st) {
    const line = (label, value) => h('div', { class: 'kv' }, h('span', { class: 'faint' }, label), h('span', null, value));
    const keyInput = h('input', { class: 'input grow', type: 'password', autocomplete: 'off', placeholder: st.configured ? 'Colar uma chave nova para trocar' : 'Cole aqui a chave (AIza…)' });
    const save = async () => {
      if (!keyInput.value.trim()) { toastError(new Error('Cole a chave primeiro.')); return; }
      try { const r = await api.patch('/api/admin/google', { key: keyInput.value.trim() }); gTest = null; resetGeoConfig(); toast('Chave salva. Testando…'); renderGoogle(r); runTest(); } catch (e) { toastError(e); }
    };
    const remove = async () => {
      if (!(await confirmDialog('Remover a chave do Google Maps? O Planner volta a usar só o OpenStreetMap (gratuito).', { okText: 'Remover' }))) return;
      try { const r = await api.patch('/api/admin/google', { key: '' }); gTest = null; resetGeoConfig(); toast('Chave removida.'); renderGoogle(r); } catch (e) { toastError(e); }
    };
    const toggle = async (name, on) => {
      try { const r = await api.patch('/api/admin/google', { features: { [name]: on } }); resetGeoConfig(); renderGoogle(r); } catch (e) { toastError(e); }
    };
    fill(gBody, h('div', { class: 'stack', style: { gap: '10px' } },
      line('Situação', st.configured
        ? h('span', null, h('span', { class: 'badge green' }, 'Configurado'), ' ', h('span', { class: 'mono small' }, st.key_hint))
        : h('span', { class: 'badge' }, 'Sem chave: usando OpenStreetMap (gratuito)')),
      h('div', { class: 'row' }, keyInput, h('button', { class: 'btn sm', onclick: save }, icon('check'), 'Salvar chave'),
        st.configured && h('button', { class: 'btn ghost sm', onclick: () => runTest() }, icon('search'), 'Testar'),
        st.configured && h('button', { class: 'btn ghost sm danger', onclick: remove }, 'Remover')),
      st.configured && h('div', { class: 'g-features' }, GFEATURES.map(([name, label, apiName, what]) => {
        const t = gTest?.[name];
        return h('label', { class: 'g-feature' },
          h('input', { type: 'checkbox', checked: st.features[name], onchange: (e) => toggle(name, e.target.checked) }),
          h('div', { class: 'grow' },
            h('div', null, h('b', null, label), h('span', { class: 'faint small' }, ` · ${what}`)),
            h('div', { class: 'small faint' }, apiName),
            t && (t.ok ? h('div', { class: 'small', style: { color: 'var(--green, #3ecf8e)' } }, icon('check'), ' Funcionando')
              : h('div', { class: 'small warn-text' }, icon('alert'), ` ${t.error}`))),
          t === 'testing' && h('div', { class: 'spinner sm' }));
      })),
      h('p', { class: 'faint small' }, st.configured
        ? 'Desmarcado ou com erro, aquele recurso usa o OpenStreetMap. A chave fica só no servidor; o navegador nunca a recebe. No Google Cloud, deixe a chave restrita a estas 4 APIs e defina um alerta de orçamento.'
        : 'Com a chave, o TaskField acha endereços com mais precisão, sugere endereços enquanto você digita, calcula km e tempo de carro pelo Google e mostra o mapa do Google. No Google Cloud, ative Geocoding API, Places API (New), Routes API e Map Tiles API.')));
  }

  async function loadGoogle() {
    try { renderGoogle(await api.get('/api/admin/google')); } catch (e) { fill(gBody, h('p', { class: 'form-error' }, e.message)); }
  }

  async function runTest() {
    let st;
    try { st = await api.get('/api/admin/google'); } catch (e) { toastError(e); return; }
    gTest = Object.fromEntries(GFEATURES.map(([n]) => [n, 'testing']));
    renderGoogle(st);
    try { gTest = await api.post('/api/admin/google/test'); } catch (e) { gTest = null; toastError(e); }
    renderGoogle(st);
  }

  // ---------- Acesso pela internet (HTTPS) ----------
  const webBody = h('div', { class: 'panel-body' }, h('div', { class: 'spinner' }));
  const webPanel = h('div', { class: 'panel', style: { marginTop: '20px' } },
    h('div', { class: 'panel-head' }, icon('lock'), h('h3', { class: 'grow' }, 'Acesso pela internet (HTTPS)')), webBody);
  let webPoll = null;

  function renderWeb(st) {
    const line = (label, value) => h('div', { class: 'kv' }, h('span', { class: 'faint' }, label), h('span', null, value));
    const url = st.url || '';
    const domainInput = h('input', { class: 'input grow', value: st.domain || '', placeholder: 'planner.suaempresa.com.br', autocomplete: 'off' });
    const portInput = h('input', { class: 'input', type: 'number', min: 1, max: 65535, value: st.publicPort || 443, style: { width: '110px' }, title: 'Porta na internet (443 é a padrão; use outra, como 8443, se a operadora bloquear a 443)' });
    const save = async (enabled) => {
      if (enabled && !(await confirmDialog(`Ativar o acesso por ${'https://' + (domainInput.value.trim() || '…')}? O Planner vai abrir as portas ${st.httpsPort} e ${st.acmePort} neste PC e pedir o certificado ao Let's Encrypt.`, { okText: 'Ativar', danger: false }))) return;
      try { renderWeb(await api.patch('/api/admin/https', { domain: domainInput.value.trim(), publicPort: Number(portInput.value) || 443, enabled })); toast(enabled ? 'Ativando…' : 'Acesso pela internet desligado.'); watchWeb(); } catch (e) { toastError(e); }
    };
    const renew = async () => {
      try { renderWeb(await api.post('/api/admin/https/renew')); toast('Pedindo um certificado novo…'); watchWeb(); } catch (e) { toastError(e); }
    };
    const STATUS = {
      off: h('span', { class: 'badge' }, 'Desligado'),
      issuing: h('span', null, h('span', { class: 'badge orange' }, 'Emitindo certificado…'), ' ', h('span', { class: 'spinner sm', style: { display: 'inline-block', verticalAlign: 'middle' } })),
      active: h('span', null, h('span', { class: 'badge green' }, 'No ar'), ' ', h('a', { href: url, target: '_blank', rel: 'noopener', class: 'mono small' }, url)),
      error: h('span', { class: 'badge red' }, 'Com problema'),
    };
    const portProblems = Object.entries(st.ports || {}).filter(([, v]) => v !== 'ok').map(([, v]) => v);
    fill(webBody, h('div', { class: 'stack', style: { gap: '10px' } },
      line('Situação', STATUS[st.status] || STATUS.off),
      st.error && h('p', { class: 'form-error', style: { margin: 0 } }, st.error),
      portProblems.length > 0 && !st.error && h('p', { class: 'form-error', style: { margin: 0 } }, portProblems.join('; ')),
      st.cert && line('Certificado', h('span', null, `válido até ${fmtDate(st.cert.validTo.slice(0, 10))}`, h('span', { class: 'faint small' }, ` · ${st.cert.issuer}${st.cert.matches ? '' : ' · não é deste endereço'} · renova sozinho 30 dias antes`))),
      st.domain && line('DNS', st.dns?.ips ? h('span', { class: 'mono small' }, `${st.domain} → ${st.dns.ips.join(', ')}`) : h('span', { class: 'warn-text small' }, st.dns?.error || '—')),
      st.staging && line('Modo', h('span', { class: 'badge orange' }, 'Teste (certificado não confiável)')),
      h('div', { class: 'row' }, domainInput, h('span', { class: 'faint small' }, 'porta'), portInput,
        st.enabled
          ? [h('button', { class: 'btn sm', onclick: () => save(true) }, icon('check'), 'Salvar'),
            h('button', { class: 'btn ghost sm', onclick: renew, disabled: st.status === 'issuing' }, 'Renovar agora'),
            h('button', { class: 'btn ghost sm danger', onclick: () => save(false) }, 'Desligar')]
          : h('button', { class: 'btn sm', onclick: () => save(true) }, icon('check'), 'Ativar')),
      h('p', { class: 'faint small' },
        `Para funcionar: (1) um registro DNS tipo A com esse endereço apontando para o IP de internet do escritório; `,
        `(2) no roteador, encaminhar a porta externa ${st.publicPort || 443} para a porta ${st.httpsPort} deste PC (com o IP local dele reservado no roteador); a porta ${st.acmePort} é opcional e só redireciona quem digitar o endereço sem https. `,
        (st.publicPort && st.publicPort !== 443) ? `Com porta diferente de 443, o certificado só pode ser conferido pelo DNS: configure a Conferência pelo DNS abaixo. ` : '',
        `O certificado é gratuito e renovado automaticamente. Pela rede do escritório, o endereço de sempre continua funcionando.`),
      cpanelBox(st)));
  }

  // Conferência do certificado pelo DNS (cPanel): para quando a operadora bloqueia as portas 80 e 443.
  let cpTest = null;
  function cpanelBox(st) {
    const c = st.cpanel;
    const urlIn = h('input', { class: 'input grow', value: c?.url || '', placeholder: 'https://br000.hostgator.com.br:2083', autocomplete: 'off' });
    const userIn = h('input', { class: 'input', value: c?.user || '', placeholder: 'usuário do cPanel', autocomplete: 'off', style: { width: '180px' } });
    const tokenIn = h('input', { class: 'input grow', type: 'password', autocomplete: 'off', placeholder: c ? `Token salvo (${c.token_hint}). Cole outro para trocar` : 'Token de API do cPanel' });
    const save = async () => {
      try { renderWeb(await api.patch('/api/admin/https/cpanel', { url: urlIn.value, user: userIn.value, token: tokenIn.value.trim() || undefined })); cpTest = null; toast('Acesso ao cPanel salvo. Clique em Testar.'); } catch (e) { toastError(e); }
    };
    const remove = async () => {
      if (!(await confirmDialog('Remover o acesso ao cPanel? A conferência do certificado volta a depender das portas 443 e 80.', { okText: 'Remover' }))) return;
      try { renderWeb(await api.patch('/api/admin/https/cpanel', { remove: true })); cpTest = null; toast('Acesso ao cPanel removido.'); } catch (e) { toastError(e); }
    };
    const test = async () => {
      cpTest = 'testing'; renderWeb(st);
      try { cpTest = await api.post('/api/admin/https/cpanel/test'); } catch (e) { cpTest = { ok: false, error: e.message }; }
      renderWeb(await api.get('/api/admin/https'));
    };
    return h('div', { class: 'stack', style: { gap: '8px', marginTop: '6px', paddingTop: '12px', borderTop: '1px solid var(--border, rgba(255,255,255,.08))' } },
      h('div', null, h('b', null, 'Conferência pelo DNS (cPanel)'), ' ',
        c ? h('span', { class: 'badge green' }, 'Configurada') : h('span', { class: 'badge' }, 'Opcional')),
      h('p', { class: 'faint small', style: { margin: 0 } }, 'Use se a operadora bloquear as portas 80 e 443: o TaskField cria sozinho um registro TXT temporário na Zona de DNS para o Let\'s Encrypt conferir. No cPanel: Segurança → Gerenciar tokens de API.'),
      h('div', { class: 'row' }, urlIn, userIn),
      h('div', { class: 'row' }, tokenIn,
        h('button', { class: 'btn sm', onclick: save }, icon('check'), 'Salvar'),
        c && h('button', { class: 'btn ghost sm', onclick: test, disabled: cpTest === 'testing' }, icon('search'), 'Testar'),
        c && h('button', { class: 'btn ghost sm danger', onclick: remove }, 'Remover')),
      cpTest === 'testing' && h('div', { class: 'small faint' }, h('span', { class: 'spinner sm', style: { display: 'inline-block', verticalAlign: 'middle' } }), ' Testando: criando um registro de teste e esperando aparecer no DNS (pode levar até 2 minutos)…'),
      cpTest && cpTest !== 'testing' && (cpTest.ok
        ? h('div', { class: 'small', style: { color: 'var(--green, #3ecf8e)' } }, icon('check'), ' Funcionando: ', cpTest.steps.join(' · '))
        : h('div', { class: 'small warn-text' }, icon('alert'), ' ', cpTest.error)));
  }

  async function loadWeb() {
    try { const st = await api.get('/api/admin/https'); renderWeb(st); return st; } catch (e) { fill(webBody, h('p', { class: 'form-error' }, e.message)); return null; }
  }
  // Enquanto o certificado está sendo emitido, atualiza a situação a cada 3 segundos.
  function watchWeb() {
    clearTimeout(webPoll);
    webPoll = setTimeout(async () => {
      if (!webBody.isConnected) return;
      const st = await loadWeb();
      if (st?.status === 'issuing') watchWeb();
    }, 3000);
  }

  const el = h('div', { class: 'page', style: { maxWidth: '980px' } },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', null, 'Usuários'),
        h('p', { class: 'sub' }, 'Cada pessoa tem seu próprio login e um ou mais perfis: Suporte (equipamentos, firmwares e scripts), Agendamento (técnicos, clientes, agenda e valores), Marketing (marca e materiais) ou Administrador (tudo). Todos veem os dados e alteram os quadros.')),
      h('button', { class: 'btn orange', onclick: () => userForm() }, icon('plus'), 'Novo usuário')),
    h('div', { class: 'panel', style: { overflowX: 'auto' } },
      h('table', { class: 'table' },
        h('thead', null, h('tr', null, h('th', null, 'Nome'), h('th', { class: 'hide-sm' }, 'E-mail'), h('th', null, 'Perfil'), h('th', null, 'Status'), h('th', null, ''))),
        tbody)),
    gPanel,
    webPanel,
    backupPanel,
    updPanel);

  const render = () => {
    fill(tbody, ...state.users.map((u) => h('tr', { class: u.active ? '' : 'inactive' },
      h('td', null, h('div', { class: 'row' }, avatar(u), h('span', null, u.name), u.id === state.user.id && h('span', { class: 'badge cyan' }, 'você'))),
      h('td', { class: 'hide-sm muted' }, u.email),
      h('td', null, h('div', { class: 'chips' }, u.role === 'admin'
        ? h('span', { class: 'badge orange', title: 'Poder total' }, 'Administrador')
        : u.role === 'content' ? h('span', { class: 'badge cyan', title: 'Altera e exclui todo o conteúdo; não mexe em usuários nem configurações' }, 'Acesso total')
        : u.technician_id ? h('span', { class: 'badge', title: 'Vê só a própria agenda' }, `Técnico · ${techName(u.technician_id)}`)
        : (u.sectors || []).length ? u.sectors.map((s) => h('span', { class: `badge ${SECTOR_BADGE[s] || ''}` }, SECTOR_LABELS[s] || s))
          : h('span', { class: 'badge red', title: 'Edite o usuário e marque pelo menos um perfil' }, 'Sem perfil'))),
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
        !u && { name: 'password', label: 'Senha inicial', type: 'password', required: true, minlength: PASSWORD_MIN, autocomplete: 'new-password', hint: `${PASSWORD_HINT} A pessoa pode alterá-la em "Meu perfil".` },
        { type: 'heading', label: 'Perfis de acesso', hint: 'Marque um ou mais. Todos veem os dados e alteram os quadros; cada perfil só altera o que é do seu setor.' },
        { name: 'suporte', label: 'Suporte', type: 'checkbox', value: !!u?.sectors?.includes('suporte'), hint: 'Equipamentos, firmwares, atualizações em campo e scripts.' },
        { name: 'agendamento', label: 'Agendamento', type: 'checkbox', value: !!u?.sectors?.includes('agendamento'), hint: 'Técnicos, clientes e agenda. Único perfil (além do administrador) que vê e exporta valores em dinheiro.' },
        { name: 'marketing', label: 'Marketing', type: 'checkbox', value: !!u?.sectors?.includes('marketing'), hint: 'Marca, logos e materiais.' },
        { name: 'content', label: 'Acesso total', type: 'checkbox', value: u?.role === 'content', hint: 'Adiciona, edita e exclui qualquer conteúdo de todos os setores e vê valores em dinheiro. Não vê nem altera usuários, configurações (Google Maps, HTTPS, backup, atualização) e não apaga de vez da lixeira. Bom para um robô de IA.' },
        { name: 'admin', label: 'Administrador', type: 'checkbox', value: u?.role === 'admin', hint: 'Poder total, inclusive usuários, configurações e lixeira.' },
        { name: 'tecnico', label: 'Técnico', type: 'checkbox', value: !!u?.technician_id, hint: 'Vê só a própria agenda (sem valores), confirma e conclui as visitas dele e marca as próprias folgas. Não combina com outros perfis.' },
        { name: 'technician_id', label: 'Qual técnico da agenda', type: 'select', value: u?.technician_id || '',
          options: [['', techs.length ? 'Escolha o técnico…' : 'Nenhum técnico cadastrado'], ...techs.filter((t) => t.active || t.id === u?.technician_id).map((t) => [t.id, t.name])] },
      ].filter(Boolean),
      // Técnico é exclusivo: ao marcar, desmarca os outros perfis e mostra a escolha do técnico.
      extra: (inputs) => {
        const others = ['suporte', 'agendamento', 'marketing', 'content', 'admin'].map((k) => inputs[k]);
        const sync = () => { inputs.technician_id.parentElement.style.display = inputs.tecnico.checked ? '' : 'none'; };
        inputs.tecnico.addEventListener('change', () => { if (inputs.tecnico.checked) others.forEach((x) => { x.checked = false; }); sync(); });
        others.forEach((x) => x.addEventListener('change', () => { if (x.checked) { inputs.tecnico.checked = false; sync(); } }));
        sync();
        return null;
      },
      onSubmit: async ({ suporte, agendamento, marketing, content, admin, tecnico, technician_id, ...v }) => {
        const sectors = Object.entries({ suporte, agendamento, marketing }).filter(([, on]) => on).map(([k]) => k);
        if (tecnico && (admin || content || sectors.length)) throw new Error('O perfil Técnico não pode ser combinado com outros perfis.');
        if (tecnico && !technician_id) throw new Error('Escolha qual técnico da agenda é este usuário.');
        if (!admin && !content && !sectors.length && !tecnico) throw new Error('Marque pelo menos um perfil.');
        const body = { ...v, role: admin ? 'admin' : content ? 'content' : 'member', sectors, technician_id: tecnico ? Number(technician_id) : null };
        if (u) await api.patch(`/api/users/${u.id}`, body);
        else await api.post('/api/users', body);
        toast(u ? 'Usuário atualizado.' : 'Usuário criado.');
        await reload();
      },
    });
  }

  function resetPassword(u) {
    formModal({
      title: `Nova senha para ${u.name}`,
      submitText: 'Redefinir',
      fields: [{ name: 'password', label: 'Nova senha', type: 'password', required: true, minlength: PASSWORD_MIN, autocomplete: 'new-password', hint: `${PASSWORD_HINT} As sessões abertas dessa pessoa serão encerradas.` }],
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
  loadGoogle();
  loadBackup();
  loadUpdate(false);
  loadWeb().then((st) => { if (st?.status === 'issuing') watchWeb(); });
  return { el, refresh: reload }; // refresh: tempo real recarrega os dados sem perder filtros
}
