// Integração com IA: tokens de API pessoais e instruções de conexão (MCP e REST).
import { api } from '../api.js';
import { h, fill, icon, fmtRelative, openModal, confirmDialog, toast, toastError, copyWithFeedback } from '../dom.js';
import { state } from '../app.js';
import { ROLE_LABELS } from '../dom.js';

const TOOLS = [
  ['list_boards / get_board', 'Ver quadros, colunas, etiquetas e tarefas'],
  ['search_tasks / get_task / my_tasks', 'Buscar tarefas por texto, pessoa, status, etiqueta ou firmware'],
  ['create_task / update_task', 'Criar, mover, concluir, atribuir, mudar prazo e prioridade'],
  ['add_comment / add_checklist_item / set_checklist_item', 'Comentar e trabalhar no checklist'],
  ['list_firmware_models / get_firmware_model', 'Consultar modelos, versões, versão atual e histórico'],
  ['create_firmware_model / create_firmware_version / update_firmware_version', 'Cadastrar modelos e versões, marcar a atual'],
  ['register_firmware_update', 'Registrar atualização feita em campo'],
  ['link_firmware_to_task / unlink_firmware_from_task', 'Vincular firmware a tarefas'],
  ['report_summary', 'Resumo de indicadores do período'],
  ['list_users', 'Pessoas disponíveis para atribuição'],
];

function codeBlock(text) {
  const pre = h('pre', { class: 'code' }, text);
  return h('div', { class: 'code-wrap' }, pre,
    h('button', { class: 'btn ghost sm copy-btn', type: 'button', onclick: () => copyWithFeedback(text, pre) }, 'Copiar'));
}

export async function renderIntegrations() {
  const origin = location.origin;
  const mcpUrl = `${origin}/api/mcp`;
  let lastToken = null;
  const tokensEl = h('div');
  const howEl = h('div');

  const el = h('div', { class: 'page', style: { maxWidth: '1000px' } },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' },
        h('h1', null, 'Integração com IA'),
        h('p', { class: 'sub' }, 'Conecte o Claude (ou outra IA compatível com MCP) ao planner. A IA age em seu nome, com as suas permissões, e tudo fica no histórico.'))),
    h('section', { class: 'panel', style: { marginBottom: '20px' } },
      h('div', { class: 'panel-head' }, icon('key'), h('h3', { class: 'grow' }, 'Meus tokens de API'),
        h('button', { class: 'btn orange sm', onclick: createToken }, icon('plus'), 'Gerar token')),
      tokensEl),
    h('section', { class: 'panel', style: { marginBottom: '20px' } },
      h('div', { class: 'panel-head' }, icon('activity'), h('h3', null, 'Como conectar')),
      howEl),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, icon('list'), h('h3', null, 'O que a IA pode fazer')),
      h('table', { class: 'table compact' }, h('tbody', null, TOOLS.map(([n, d]) => h('tr', null, h('td', { class: 'mono small', style: { color: 'var(--cyan)' } }, n), h('td', { class: 'muted' }, d)))))));

  async function loadTokens() {
    const { tokens } = await api.get('/api/tokens');
    fill(tokensEl, tokens.length
      ? h('table', { class: 'table compact' },
        h('thead', null, h('tr', null, h('th', null, 'Nome'), h('th', null, 'Token'), h('th', null, 'Criado'), h('th', null, 'Último uso'), h('th', null, ''))),
        h('tbody', null, tokens.map((t) => h('tr', null,
          h('td', null, t.name),
          h('td', { class: 'mono small faint' }, `${t.prefix}…`),
          h('td', { class: 'muted small' }, fmtRelative(t.created_at)),
          h('td', { class: 'muted small' }, t.last_used_at ? fmtRelative(t.last_used_at) : 'nunca'),
          h('td', { style: { textAlign: 'right' } }, h('button', { class: 'btn danger sm', onclick: async () => {
            if (!(await confirmDialog(`Revogar o token "${t.name}"? Qualquer IA ou script usando ele perde o acesso na hora.`, { okText: 'Revogar' }))) return;
            try { await api.del(`/api/tokens/${t.id}`); toast('Token revogado.'); loadTokens(); } catch (e) { toastError(e); }
          } }, 'Revogar'))))))
      : h('div', { class: 'empty' }, 'Nenhum token ainda. Gere um para conectar uma IA.'));
  }

  function renderHow() {
    const tk = lastToken || 'SEU_TOKEN_AQUI';
    fill(howEl, h('div', { class: 'panel-body stack', style: { gap: '18px' } },
      h('div', null,
        h('div', { class: 'section-title' }, '1. Claude Code (terminal ou VS Code)'),
        h('p', { class: 'muted small', style: { marginBottom: '8px' } }, 'Rode no terminal:'),
        codeBlock(`claude mcp add --transport http taskfield ${mcpUrl} --header "Authorization: Bearer ${tk}"`)),
      h('div', null,
        h('div', { class: 'section-title' }, '2. Claude Desktop'),
        h('p', { class: 'muted small', style: { marginBottom: '8px' } }, 'Em Configurações → Desenvolvedor → Editar configuração (claude_desktop_config.json), cole o bloco abaixo e reinicie o Claude Desktop (feche pela bandeja do Windows). Requer Node.js instalado no computador:'),
        codeBlock(JSON.stringify({
          mcpServers: {
            taskfield: { command: 'npx', args: ['-y', 'mcp-remote', mcpUrl, '--header', 'Authorization:${AUTH}', ...(mcpUrl.startsWith('http:') && !/\/\/(localhost|127\.0\.0\.1)[:/]/.test(mcpUrl) ? ['--allow-http'] : [])], env: { AUTH: `Bearer ${tk}` } },
          },
        }, null, 2))),
      h('div', null,
        h('div', { class: 'section-title' }, '3. API REST (scripts, n8n, Power Automate…)'),
        h('p', { class: 'muted small', style: { marginBottom: '8px' } }, 'Todas as rotas /api/* aceitam o token no cabeçalho. Exemplo:'),
        codeBlock(`curl ${origin}/api/my-tasks -H "Authorization: Bearer ${tk}"`)),
      h('p', { class: 'faint small' },
        'Endereço do servidor MCP: ', h('span', { class: 'mono' }, mcpUrl),
        origin.includes('localhost') ? ' — "localhost" só funciona neste computador. Em outra máquina, use o IP da rede (ex.: http://192.168.x.x:3000).' : '')));
  }

  function createToken() {
    const input = h('input', { class: 'input', placeholder: 'Ex.: Claude Code no meu notebook', maxlength: 80, required: true });
    const err = h('div', { class: 'form-error' });
    const m = openModal({
      title: 'Gerar token de API',
      body: h('form', { class: 'stack', onsubmit: async (e) => {
        e.preventDefault();
        try {
          const { token } = await api.post('/api/tokens', { name: input.value });
          m.close();
          lastToken = token;
          renderHow();
          loadTokens();
          showToken(token);
        } catch (ex) { err.textContent = ex.message; }
      } },
      h('label', { class: 'field' }, h('span', null, 'Nome (para lembrar onde está sendo usado)'), input),
      h('p', { class: 'faint small' }, `O token terá as mesmas permissões que você (${(ROLE_LABELS[state.user.role] || '').toLowerCase()}${state.user.role === 'viewer' ? ': a IA só poderá consultar' : ''}).`),
      err,
      h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, h('button', { class: 'btn', type: 'submit' }, 'Gerar'))),
    });
  }

  function showToken(token) {
    openModal({
      title: 'Token gerado',
      body: h('div', { class: 'stack' },
        h('p', { class: 'muted' }, 'Copie agora: por segurança ele não será mostrado de novo. Os comandos em "Como conectar" já foram preenchidos com ele.'),
        codeBlock(token),
        h('p', { class: 'faint small' }, 'Trate como uma senha. Se vazar, revogue na lista de tokens.')),
    });
  }

  renderHow();
  await loadTokens();
  return { el, cleanup: () => { lastToken = null; } };
}
