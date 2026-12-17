// Integração com IA: tokens de API pessoais e instruções de conexão (MCP e REST).
import { api } from '../api.js';
import { h, fill, icon, fmtRelative, openModal, confirmDialog, toast, toastError, copyWithFeedback } from '../dom.js';
import { state } from '../app.js';
import { profileLabel } from '../dom.js';

// Ferramentas do MCP (src/mcp.js e src/mcp-schedule.js): [nome, o que faz, exemplo de pedido]
const TOOLS = [
  ['Tarefas e quadros', [
    ['list_boards', 'Lista os quadros com total de tarefas, concluídas e atrasadas', 'Quais quadros existem?'],
    ['get_board', 'Mostra um quadro: colunas, etiquetas e tarefas', 'Mostra o quadro Suporte'],
    ['search_tasks', 'Busca tarefas por texto, quadro, responsável, status, etiqueta ou firmware', 'Tarefas atrasadas do Diego'],
    ['get_task', 'Detalhes de uma tarefa: descrição, checklist, comentários, anexos', 'Abre a tarefa 42'],
    ['my_tasks', 'Suas tarefas em aberto, por prazo', 'O que eu tenho para fazer?'],
    ['list_users', 'Pessoas ativas para atribuir tarefas', 'Quem usa o TaskField?'],
    ['create_task', 'Cria tarefa com coluna, prazo, prioridade, responsáveis e etiquetas', 'Cria uma tarefa urgente para o Diego até sexta'],
    ['update_task', 'Move, conclui, renomeia, muda prazo, prioridade, responsáveis ou etiquetas', 'Move a tarefa 42 para Concluído'],
    ['add_comment', 'Comenta numa tarefa (em seu nome)', 'Comenta na 42 que o cliente aprovou'],
    ['add_checklist_item', 'Adiciona item ao checklist', 'Adiciona "testar GPS" no checklist da 42'],
    ['set_checklist_item', 'Marca ou desmarca item do checklist', 'Marca o item "testar GPS" como feito'],
  ]],
  ['Firmware', [
    ['list_firmware_models', 'Modelos de equipamento com a versão atual', 'Qual a versão atual de cada equipamento?'],
    ['get_firmware_model', 'Versões de um modelo, notas, tarefas e atualizações em campo', 'Histórico do TX-200'],
    ['create_firmware_model', 'Cadastra um modelo de equipamento', 'Cadastra o modelo DVR-4'],
    ['create_firmware_version', 'Cadastra uma versão (arquivo é enviado pela tela)', 'Cria a versão 2.4 do TX-200 em testes'],
    ['update_firmware_version', 'Muda status, notas, data ou marca como versão atual', 'Marca a 2.4 como estável e atual'],
    ['register_firmware_update', 'Registra atualização feita em campo', 'Atualizei 12 veículos da Transportadora Horizonte para a 2.4'],
    ['link_firmware_to_task', 'Vincula uma versão a uma tarefa', 'Liga a versão 2.4 à tarefa 42'],
    ['unlink_firmware_from_task', 'Remove o vínculo da versão com a tarefa', 'Tira a 2.4 da tarefa 42'],
  ]],
  ['Agenda de técnicos', [
    ['list_appointments', 'Visitas por período, técnico, cliente ou status; também as sem baixa', 'Agenda da semana que vem / visitas sem baixa'],
    ['get_appointment', 'Detalhes da visita: serviços, valores, distância, pagamento, conflitos', 'Detalhes da visita 10'],
    ['suggest_technicians', 'Técnicos mais perto e mais baratos para um local, com agenda e folgas do dia', 'Quem atende a Transportadora Horizonte dia 10 às 9h, 3 instalações?'],
    ['create_appointment', 'Agenda visita; calcula distância e custo; respeita folgas', 'Agenda o Carlos na Transportadora Horizonte dia 10 às 9h, 3 instalações'],
    ['update_appointment', 'Remarca, troca técnico, confirma, conclui, cancela, custo final, pago', 'Remarca a visita 10 para dia 12 / marca como paga'],
  ]],
  ['Técnicos e clientes', [
    ['list_technicians', 'Técnicos com endereço base, valor por km, preços e próxima visita', 'Quanto o Carlos cobra?'],
    ['create_technician', 'Cadastra técnico (endereço é localizado no mapa)', 'Cadastra o técnico João, terceirizado, R$ 1,50/km'],
    ['update_technician', 'Altera dados, endereço, valor por km, tabela de preços ou desativa', 'Muda a retirada da Juliana para R$ 95 por visita'],
    ['list_clients', 'Clientes com contato, endereço, visitas e última visita', 'Quando foi a última visita na Frota Viva?'],
    ['client_overview', 'Tudo de um cliente: visitas, placas, firmware instalado, scripts e custos', 'O que já foi feito no veículo ABC1D23 da Transportadora Horizonte?'],
    ['create_client', 'Cadastra cliente (endereço é localizado no mapa)', 'Cadastra o cliente Transportes X na Av. Paulista, 1000'],
    ['update_client', 'Altera dados, endereço ou desativa', 'O contato da Transportadora Horizonte agora é a Maria'],
    ['list_service_types', 'Tipos de serviço das visitas', 'Quais serviços existem?'],
  ]],
  ['Indisponibilidade e fechamento', [
    ['list_technician_blocks', 'Folgas, férias, atestados e outros serviços dos técnicos', 'Quem está de folga este mês?'],
    ['add_technician_block', 'Registra folga/férias, também recorrente; avisa visitas a remarcar', 'O Carlos não trabalha às sextas'],
    ['remove_technician_block', 'Remove uma indisponibilidade', 'Tira a folga do Carlos do dia 11'],
    ['monthly_closing', 'Fechamento do mês por técnico: km, serviços, deslocamento, pago e a pagar', 'Quanto devo pagar aos técnicos em novembro?'],
  ]],
  ['Scripts e endereços', [
    ['list_scripts', 'Scripts por equipamento e os clientes que usam cada um', 'Qual script a LogiSul usa?'],
    ['read_script_file', 'Lê o conteúdo de um script em texto (binários não)', 'O que tem no ScriptHorizonte1.2?'],
    ['create_script', 'Cadastra versão de script (arquivo é enviado pela tela)', 'Cadastra o ScriptHorizonte1.3 do TX-200 para a LogiSul'],
    ['update_script', 'Renomeia, muda observações ou os clientes do script', 'A Transportadora Horizonte também usa o ScriptHorizonte1.2'],
    ['find_address', 'Procura endereço no mapa e devolve coordenadas e precisão', 'Onde fica o CEP 13347-000?'],
  ]],
  ['Marketing', [
    ['list_brand_assets', 'Logos, cores e fontes, modelos, fotos e folhetos, com os arquivos para baixar', 'Me passa o logo em PNG para fundo escuro'],
  ]],
  ['Relatórios', [
    ['report_summary', 'Indicadores do período: por pessoa, por quadro e firmware', 'Resumo dos últimos 30 dias'],
  ]],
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
      h('div', { class: 'panel-head' }, icon('list'), h('h3', { class: 'grow' }, 'O que a IA pode fazer'), h('span', { class: 'badge' }, `${TOOLS.reduce((n, [, l]) => n + l.length, 0)} comandos`)),
      h('div', { class: 'panel-body', style: { paddingTop: '0' } },
        h('p', { class: 'muted small', style: { margin: '0 0 10px' } }, 'Peça em português, do seu jeito; os exemplos são só ideias. Nomes de quadros, pessoas, clientes, técnicos e serviços podem ser escritos como você fala. A IA tem as mesmas permissões que você (visualizador só consulta) e pede confirmação antes de agendar, remarcar, cancelar ou marcar como pago.')),
      h('div', { style: { overflowX: 'auto' } }, h('table', { class: 'table compact ai-tools' },
        h('thead', null, h('tr', null, h('th', null, 'Comando'), h('th', null, 'O que faz'), h('th', { class: 'hide-sm' }, 'Exemplo de pedido'))),
        TOOLS.map(([group, list]) => h('tbody', null,
          h('tr', { class: 'ai-group' }, h('td', { colspan: 3 }, group)),
          list.map(([n, d, ex]) => h('tr', null,
            h('td', { class: 'mono small', style: { color: 'var(--cyan)', whiteSpace: 'nowrap' } }, n),
            h('td', { class: 'muted' }, d),
            h('td', { class: 'small hide-sm' }, h('i', null, `"${ex}"`))))))))));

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
      h('p', { class: 'faint small' }, `O token terá as mesmas permissões que você (${profileLabel(state.user)}): a IA só altera o que o seu perfil pode alterar${!['admin', 'content'].includes(state.user.role) && !(state.user.sectors || []).includes('agendamento') ? ' e não vê valores em dinheiro' : ''}.`),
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
