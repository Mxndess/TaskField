# TaskField

> 🇺🇸 [English version](README.md)

Sistema web para equipes pequenas organizarem **tarefas** (quadros Kanban), **versões de firmware** de equipamentos e o **agendamento de técnicos em campo**, com cálculo de custo por distância e fechamento mensal.
Feito em **HTML, CSS e JavaScript puros**. O servidor é Node.js, **sem nenhuma dependência externa**, e o banco SQLite vem embutido no Node.

![Quadro de tarefas](docs/screenshots/board.png)

## Capturas de tela

| | |
|---|---|
| ![Início (Painel do dia)](docs/screenshots/home.png) | ![Detalhes da tarefa](docs/screenshots/card.png) |
| ![Firmware](docs/screenshots/firmware.png) | ![Relatórios](docs/screenshots/reports.png) |
| ![Agenda da semana](docs/screenshots/agenda.png) | ![Custo da visita](docs/screenshots/visit.png) |
| ![Técnico mais perto](docs/screenshots/nearest.png) | ![Fechamento mensal](docs/screenshots/closing.png) |
| ![Página do cliente](docs/screenshots/client.png) | ![Técnicos e preços](docs/screenshots/technicians.png) |
| ![Scripts de equipamento](docs/screenshots/scripts.png) | ![Marca e materiais](docs/screenshots/brand.png) |
| ![Calendário](docs/screenshots/calendar.png) | ![Lixeira](docs/screenshots/trash.png) |
| ![Perfil Técnico: início](docs/screenshots/tech-home.png) | ![Perfil Técnico: minha agenda](docs/screenshots/tech-agenda.png) |
| ![Usuários e perfis de acesso](docs/screenshots/users.png) | ![Integração com IA (MCP)](docs/screenshots/integrations.png) |
| ![HTTPS embutido com conferência pelo DNS](docs/screenshots/https.png) | ![Senha forte obrigatória](docs/screenshots/strong-password.png) |
| ![Tela de login](docs/screenshots/login.png) | ![Tema claro](docs/screenshots/home-light.png) |

*Todos os dados das imagens são fictícios.*

## Como rodar

Requisito: **Node.js 22.13 ou superior** (recomendado: 24).

```bash
cd taskfield
npm start            # ou: node server.js
```

Depois abra **http://localhost:3000**. No primeiro acesso, o sistema pede para criar a conta do administrador.

Outras pessoas da mesma rede podem acessar por `http://IP-DO-SEU-PC:3000`.

| Variável   | Padrão   | Descrição                          |
|------------|----------|------------------------------------|
| `PORT`     | `3000`   | Porta HTTP                         |
| `HOST`     | `0.0.0.0`| Interface de rede                  |
| `DATA_DIR` | `./data` | Onde ficam o banco e os anexos     |

Para desenvolvimento com recarga automática: `npm run dev`.

### Abrir com dois cliques (Windows)

- **`Iniciar Planner.vbs`**: liga o servidor em segundo plano, sem janela, e abre o navegador. Se o servidor já estiver ligado, só abre o navegador. O log fica em `servidor.log`, na raiz do projeto.
- **`Parar Planner.vbs`**: desliga o servidor.

Para criar um atalho com o ícone da TaskField, aponte o atalho para `wscript.exe "<pasta>\Iniciar Planner.vbs"` e escolha o ícone `public/img/taskfield.ico`. Se a pasta do projeto mudar de lugar, recrie o atalho.

## Tarefas e quadros

- Login individual com senha criptografada (scrypt), sessão em cookie HttpOnly e limite de tentativas
- Perfis de acesso **Suporte**, **Agendamento**, **Marketing**, **Administrador** (vários por pessoa) e **Técnico** (só a própria agenda); administradores criam, editam e desativam usuários e redefinem senhas
- **Painel do dia** na tela inicial: visitas de hoje, visitas sem baixa, minhas tarefas, atrasadas na equipe, valor a pagar a técnicos e alertas de amanhã
- **Quadros** com cor, descrição, arquivamento e exclusão
- **Colunas** que podem ser criadas, renomeadas, reordenadas (arrastar) e excluídas
- **Tarefas** com arrastar e soltar entre colunas, responsáveis, etiquetas, prioridade, data de início, prazo, checklist, comentários e anexos (até 50 MB)
- **Filtros** por texto, responsável, etiqueta, prioridade e prazo
- **Minhas tarefas**: tudo o que está atribuído a você, agrupado por prazo
- **Registro de atividades** por quadro e por tarefa: quem fez o quê e quando

## Firmware

- **Modelos de equipamento** (ex.: um rastreador, uma câmera): todos podem criar e editar; excluir fica com quem criou ou com um administrador
- **Versões** cadastradas manualmente: número, data, status (Desenvolvimento, Em teste, Estável ou Obsoleta), notas da versão e a marcação de **versão atual**
- Cada versão guarda o **código-fonte em .zip** (o servidor confere se é mesmo um zip) e, se quiser, o **binário** compilado, até 300 MB cada. O SHA-256 é calculado para conferir a integridade
- **Atualizações em campo**: um registro manual de qual versão foi instalada, vinda de qual versão, em qual cliente ou equipamentos, quantos e quando

- **Vínculo com tarefas**: no modal da tarefa, vincule uma ou mais versões (ex.: Modelo X 2.3.1). O cartão no quadro mostra um selo com a versão, o quadro ganha um filtro por modelo de firmware, e cada versão lista as tarefas vinculadas a ela

## Agendamento de técnicos (campo)

Para instalações, manutenções, retiradas e trocas de equipamento. **Os técnicos não têm login**: são um cadastro gerenciado pela equipe do escritório.

- **Técnicos**: próprio ou terceirizado, telefone, CPF/CNPJ, PIX, **endereço base** (marcado no mapa) e quanto cobra: **valor por km** de deslocamento e uma **tabela de preço por tipo de serviço**, cobrado **por veículo** ou **por visita**. Os tipos padrão são Instalação, Manutenção, Retirada e Troca de equipamento, e a equipe pode **adicionar novos** (ex.: Vídeo telemetria) pelo cadastro do técnico ou em Técnicos → Tipos de serviço (renomear, desativar ou reativar). Quem tem visitas no histórico não pode ser excluído, só desativado
- **Clientes**: contato e endereço. O endereço do cliente vira o local padrão da visita
- **Página do cliente**: contato com atalho para WhatsApp, endereço no mapa, indicadores do ano (visitas, próxima e última visita, veículos atendidos, gasto e custo médio) e abas **Visitas**, **Veículos** (histórico por placa), **Equipamentos e firmware** (versão instalada x atual), **Scripts** e **Custos** (por mês e por técnico), com exportação das visitas em Excel
- **Agenda da semana**: uma linha por técnico e um dia por coluna. Arrastar uma visita muda o dia ou o técnico (o custo é recalculado). Conflitos de horário do mesmo técnico ficam em vermelho
- **Sugerir técnicos pela distância**: mostra os técnicos ativos ordenados pela distância por estrada até o local, com o custo estimado (km × valor por km, ida e volta ou só ida) e quem já tem visita no horário, tudo num mapa. A página Técnicos → "Mapa e distâncias" faz a mesma consulta para qualquer endereço
- **Custo da visita = soma dos serviços + deslocamento**. Uma visita pode ter **vários serviços** (ex.: Instalação em 3 veículos + Vídeo telemetria). Cada linha: valor da tabela do técnico × quantidade (ou fixo por visita). Deslocamento: km × valor por km (ida e volta ou só ida). Os valores ficam **gravados na visita**, então reajustar a tabela não muda visitas antigas. Dá para ajustar o valor do serviço ou a distância só naquela visita, e lançar o custo final combinado
- **Indisponibilidade**: folga, férias, atestado, outro serviço etc., para um dia, um período, só um horário ou **toda semana** (ex.: não atende aos sábados). Na agenda, o dia aparece hachurado com o motivo. **Ninguém consegue agendar** o técnico nesse período (formulário, arrastar na agenda ou API); só um **administrador** pode agendar mesmo assim, com confirmação, e a visita registra quem liberou e quando. Na sugestão, técnicos indisponíveis vão para o fim da lista. Ao criar um bloqueio, o sistema lista as visitas já marcadas que caem nele. Remover um bloqueio guarda quem removeu
- **Firmware**: a visita pode ter modelo e versão. Ao concluir, o sistema registra automaticamente a atualização em **Firmware → Atualizações em campo** (cliente, placas, quantidade e data)
- **Fechamento mensal**: por técnico, mostra visitas concluídas, total separado em **serviços**, **deslocamento** e **ajustes** (diferença do custo final para o estimado), km rodados, pago e a pagar, com o botão "Pagar" (marca o mês como pago) e a **exportação para Excel (.xlsx)**, com uma aba de resumo por técnico e outra com cada visita (valores em R$, datas, filtros e totais por fórmula). O .xlsx é gerado pelo próprio servidor, sem bibliotecas (`src/xlsx.js`)

**Mapas e distâncias** usam serviços gratuitos, sem chave nem cadastro, sempre chamados pelo servidor:
- **Imagens do mapa**: OpenStreetMap, servidas pelo próprio planner em `/api/tiles` com cache em `dataDir/tiles` (renovado a cada 30 dias). A política do OSM bloqueia o acesso direto do navegador sem identificação
- **Endereços**: CEP pelo ViaCEP, depois Nominatim e Photon em paralelo, testando variações do texto (sem bairro, sem número). Cada resultado mostra a precisão (exato, rua ou aproximado). O ponto fica **travado**: para mudá-lo, use "Ajustar no mapa", clique no local e "Confirmar local". Se o ponto ficar a mais de 1 km do endereço encontrado, o sistema pede confirmação; com um ajuste pendente, não dá para salvar
- **Distância por estrada**: OSRM. Se ele não responder, o sistema usa a linha reta e avisa
- Mapa: Leaflet, incluído em `public/vendor/leaflet`

**Google Maps (opcional)**: o administrador cola uma chave da Google Cloud em **Usuários → Google Maps** e escolhe quais recursos usar: Geocoding (botão "Localizar"), Places (sugestões de endereço enquanto digita), Routes (km e **tempo de carro** por estrada) e Map Tiles (mapa do Google). A chave fica só no banco e **nunca vai para o navegador**: tudo passa pelo servidor. Se um recurso do Google falhar, o sistema volta sozinho para o OpenStreetMap e fica 10 minutos sem tentar de novo. Há um botão de teste por API, com o motivo do erro em português.

É preciso ter internet no PC do servidor.

## Marca e materiais (Marketing)

- Materiais por categoria: **logos, cores e fontes, modelos, fotos, folhetos e vídeos**
- Cada material reúne **vários arquivos** (ex.: o mesmo logo em SVG, PNG e PDF), com miniatura das imagens e download em um clique
- Situação **atual** ou **obsoleto**: os obsoletos somem da lista padrão e ficam marcados para ninguém usar em material novo
- **Paleta de cores** com nome e código, copiável com um clique
- Ligação opcional com um **equipamento**: o material aparece na aba "Materiais de marketing" da página do modelo em Firmware
- **Só administradores e a "Equipe de Marketing"** (opção por usuário em Usuários) alteram; todos os outros veem e baixam
- SVG é exibido com CSP `sandbox` (nunca executa script embutido); os demais arquivos são sempre baixados

## Scripts de equipamento

- Cada registro é uma **versão de script** (ex.: `ScriptHorizonte1.2`) de um modelo de equipamento (os mesmos modelos do Firmware), com um arquivo, observações e SHA-256
- Pode ser **genérico** ou atribuído a um ou mais **clientes**; a página do cliente mostra os scripts dele
- Filtros por equipamento e cliente, visualização do conteúdo em texto e integração com a lixeira

## Aparência e navegação

- **Tema escuro (padrão) ou claro**: o botão de sol/lua no rodapé do menu troca o tema. A escolha fica salva no navegador de cada pessoa.
- **Menu lateral ajustável**: arraste a borda direita para mudar a largura, ou recolha (botão de seta no alto do menu ou clique duplo na borda) para ficar só com os ícones. Também fica salvo no navegador.
- **Placas na visita**: adicionadas uma a uma (ou coladas várias de uma vez), com as placas já atendidas do cliente como sugestão. Placas fora do formato ABC1234/ABC1D23 são recusadas. A quantidade de veículos acompanha o número de placas.
- **Aba Veículos do cliente**: lista as visitas com placas, cada uma com todas as placas juntas, com filtro de período (atalhos e datas De/Até) e busca por placa; clicar numa placa mostra o histórico dela.

## Perfis e permissões

Cada usuário tem um ou mais perfis: **Suporte**, **Agendamento**, **Marketing** ou **Administrador**. Quem tem dois perfis soma as permissões dos dois. Há também os perfis **Técnico** e **Acesso total**, descritos abaixo da tabela.

| Ação | Suporte | Agendamento | Marketing | Administrador |
|---|:-:|:-:|:-:|:-:|
| Ver todos os dados (quadros, agenda, firmware, scripts, marca) e baixar arquivos | ✓ | ✓ | ✓ | ✓ |
| Criar e editar quadros, colunas, etiquetas e tarefas | ✓ | ✓ | ✓ | ✓ |
| Cadastrar e alterar equipamentos, firmwares, atualizações em campo e scripts | ✓ | | | ✓ |
| Cadastrar e alterar técnicos, clientes, tipos de serviço, agenda e indisponibilidades | | ✓ | | ✓ |
| Cadastrar e alterar marcas, logos e materiais | | | ✓ | ✓ |
| Ver e exportar valores em dinheiro (custos, preços, chave PIX, fechamento) | | ✓ | | ✓ |
| Excluir itens da própria área | só os que criou | só os que criou | só os que criou | ✓ |
| Excluir versão de firmware, substituir ou remover arquivo já enviado | | | | ✓ |
| Restaurar da lixeira | itens do Suporte e tarefas | tarefas | itens do Marketing e tarefas | ✓ |
| Excluir definitivamente ou esvaziar a lixeira, gerenciar usuários e configurações | | | | ✓ |

Para quem não é do Agendamento nem administrador, os valores aparecem como `******`: o servidor nem envia os números, e o fechamento mensal (tela e Excel) fica bloqueado. A planilha de visitas do cliente sai sem as colunas de valores.

As regras valem para o site, para a API REST e para a IA (MCP): a IA age com o perfil do dono do token.

**Perfil Técnico**: um login ligado a um técnico da agenda (não combina com outros perfis). Ele vê só o **Início** (visitas de hoje e de amanhã, folgas) e a **Minha agenda** (calendário do mês), sem nenhum valor em dinheiro. Pode confirmar e concluir as próprias visitas (com observação, que entra no fim das observações da visita; concluir só no dia ou depois) e marcar folgas a partir de hoje. A folga vale na hora e bloqueia a agenda: o Agendamento não consegue marcar visita para ele nesse período (só um administrador força). Se já houver visita marcada, ela aparece em "Remarcar: técnico indisponível" no Painel do dia do Agendamento. Ele só apaga as folgas que ele mesmo marcou.

**Perfil Acesso total**: pensado para um robô de IA (ex.: ligado pela Integração com IA). Adiciona, edita e exclui **qualquer conteúdo de todos os setores**, inclusive o que outras pessoas criaram, vê os valores em dinheiro, restaura da lixeira e pode agendar um técnico indisponível. **Não** vê a tela de Usuários, não cria, edita nem desativa usuários, não vê as configurações (Google Maps, Acesso pela internet, Backup, Atualização do sistema) e não apaga itens de vez da lixeira. Não combina com o perfil Técnico.

**Lixeira**: tarefas, quadros, modelos e versões excluídos ficam restauráveis por 30 dias, com comentários, anexos, arquivos e vínculos. Depois disso, o servidor apaga tudo de vez automaticamente (ao iniciar e a cada 6 horas), inclusive os arquivos em disco.

## Atualização em tempo real

Quem está com o Planner aberto vê na hora o que outra pessoa altera (quadros, tarefas, agenda, técnicos, firmware, scripts, materiais e lixeira), inclusive o que a IA faz pelo MCP. O servidor manda pelo canal `GET /api/events` (Server-Sent Events) só o assunto da alteração, nunca os dados: cada tela busca de novo pela API, com as permissões de quem está vendo. O técnico só recebe avisos da própria agenda.

A tela não atrapalha quem está mexendo: com uma janela aberta, um menu, um arraste ou um campo em edição, a atualização espera e é aplicada logo depois, mantendo filtros e posição. Se o servidor reiniciar, o navegador reconecta sozinho. Se o perfil de alguém mudar, a tela dessa pessoa se ajusta na hora.

## Acesso pela internet (HTTPS)

O próprio Planner pede e renova um certificado gratuito do **Let's Encrypt**. Nenhum programa extra é instalado. Para ligar, vá em **Usuários → Acesso pela internet (HTTPS)** (só administrador), informe o endereço, por exemplo `planner.suaempresa.com.br`, e clique em **Ativar**.

Antes de ativar:

1. **DNS:** crie um registro **A** com esse endereço apontando para o IP de internet do escritório.
2. **Roteador:** reserve o IP local do PC do servidor e encaminhe a porta **443** para ele. A porta **80** é opcional: serve para redirecionar quem digitar o endereço sem `https://` e como segundo jeito de conferir o certificado.

Como funciona:

- **Porta 443:** o Planner pela internet, com o certificado. A conferência do Let's Encrypt também é feita por ela (método `tls-alpn-01`), então funciona mesmo quando a operadora bloqueia a porta 80.
- **Porta 80:** se estiver aberta, redireciona para o HTTPS e serve de segunda tentativa de conferência (`http-01`).
- **Porta de sempre (3000):** continua em `http://` para a rede do escritório.
- O certificado vale 90 dias e é renovado sozinho quando faltam 30. A troca acontece sem reiniciar e sem derrubar ninguém. Se a renovação falhar, o Planner tenta de novo a cada 3 horas e mostra o motivo na tela.
- O certificado e a chave ficam em `dataDir/tls/`. A conta do Let's Encrypt fica no banco.
- **Porta pública diferente (ex.: 8443):** se a operadora bloquear as portas 443 e 80, informe outra porta no campo **porta** do painel e encaminhe no roteador essa porta externa para a 443 do PC. O endereço passa a ser `https://planner.suaempresa.com.br:8443`. Nesse caso a conferência precisa ser pelo DNS (abaixo).
- **Conferência pelo DNS (`dns-01`, cPanel):** no painel, informe o endereço do cPanel, o usuário e um token criado em **cPanel → Segurança → Gerenciar tokens de API**, e clique em **Testar**. Na emissão, o Planner cria `_acme-challenge.<endereço>` na Zona de DNS, espera aparecer nos servidores DNS do domínio e apaga depois. Nenhum outro registro é tocado e nenhuma porta precisa estar aberta. O token fica só no banco do servidor e nunca volta para a tela.
- As portas podem ser trocadas com `httpsPort` e `acmePort` no `planner.config.json`, ou com as variáveis `HTTPS_PORT` e `ACME_HTTP_PORT`. O Let's Encrypt sempre confere pelas portas externas 443 e 80; se mudar as portas internas, encaminhe no roteador as externas para elas.

## Segurança para acesso pela internet

- **Login:** 10 senhas erradas seguidas do mesmo IP, ou 10 erradas na mesma conta (vindas de qualquer lugar), bloqueiam novas tentativas por 15 minutos. Na troca de senha, 5 erros da senha atual também bloqueiam. Cada login recusado fica registrado no log com o e-mail e o IP.
- **Trocar a senha** desconecta a conta de todos os outros aparelhos.
- **Senha forte:** mínimo de 8 caracteres, misturando letras com números ou símbolos. São recusadas senhas comuns (ex.: `Senha12345`, `qwerty123`), com o nome ou o e-mail da pessoa, ou com o nome da empresa ou do sistema. Vale para o primeiro administrador, para os usuários criados pelo admin e para a troca de senha. A nova senha precisa ser diferente da atual.
- **Senhas antigas fracas:** como o banco guarda a senha embaralhada, ela só é conferida no login. Se não seguir as regras, a pessoa entra numa tela que pede uma senha forte e não consegue usar o sistema até trocar. A atualização que trouxe essa regra desconecta todo mundo uma única vez. Tokens da integração com IA não são afetados.
- **Sessões:** o banco guarda só o hash do token de sessão, então uma cópia do backup não permite entrar no sistema. O bloqueio por conta não vale para IPs da rede local, para um ataque pela internet não trancar o administrador do lado de dentro.
- **HTTPS:** quando o acesso é por HTTPS, o cookie de login sai marcado como `Secure` e o navegador recebe `Strict-Transport-Security` (passa a usar só HTTPS por 1 ano). Pela rede local, em `http://`, nada muda.
- **Estabilidade:** nenhuma requisição malformada derruba o servidor. Erros inesperados ficam no log e a pessoa recebe um erro 400 ou 500.
- Sessões vencidas são apagadas do banco junto com a limpeza da lixeira.

## Calendário e relatórios

- **Calendário mensal**: mostra as tarefas no dia do prazo. Arrastar uma tarefa para outro dia muda o prazo, e clicar abre o detalhe sem sair do calendário. Há filtros por quadro e por pessoa, e o calendário também mostra os lançamentos de firmware e as atualizações em campo. No celular, vira uma lista por dia
- **Relatórios**: escolha de período (presets ou datas personalizadas) e de quadro. Mostram indicadores (criadas, concluídas, em aberto, atrasadas, % no prazo), um gráfico semanal de criadas e concluídas (com visão em tabela), desempenho por pessoa e por quadro e o firmware do período
- **Exportar Excel (.xlsx)**: uma aba para cada parte do relatório (Resumo, Tarefas, Por semana, Por pessoa, Por quadro, Firmware e Lançamentos), com datas, porcentagens, filtros e totais por fórmula

## Integração com IA

Na página **Integração com IA**, cada usuário gera os próprios **tokens de API**. O banco guarda só o hash SHA-256 do token, e cada um pode ser revogado a qualquer momento. A IA age em nome do dono do token, com as mesmas permissões, e as ações dela entram no histórico.

**Servidor MCP**: `POST /api/mcp` (HTTP streamable, JSON-RPC, sem estado), com o cabeçalho `Authorization: Bearer ep_...`.

```bash
# Claude Code
claude mcp add --transport http taskfield http://localhost:3000/api/mcp --header "Authorization: Bearer SEU_TOKEN"
```

Para o Claude Desktop, use `npx mcp-remote` (com `--allow-http` quando o endereço é da rede local, sem HTTPS). A página do app mostra a configuração pronta.

**43 ferramentas**, agrupadas por área (a página **Integração com IA** lista todas, com um exemplo de pedido para cada uma):

- **Tarefas**: `list_boards`, `get_board`, `search_tasks`, `get_task`, `my_tasks`, `list_users`, `create_task`, `update_task`, `add_comment`, `add_checklist_item`, `set_checklist_item`
- **Firmware**: `list_firmware_models`, `get_firmware_model`, `create_firmware_model`, `create_firmware_version`, `update_firmware_version`, `register_firmware_update`, `link_firmware_to_task`, `unlink_firmware_from_task`, `report_summary`
- **Agenda de técnicos**: `list_appointments`, `get_appointment`, `find_address`, `suggest_technicians`, `create_appointment`, `update_appointment`, `monthly_closing`, `list_service_types`
- **Técnicos e clientes**: `list_technicians`, `create_technician`, `update_technician`, `list_technician_blocks`, `add_technician_block`, `remove_technician_block`, `list_clients`, `client_overview`, `create_client`, `update_client`
- **Scripts**: `list_scripts`, `read_script_file` (lê o texto em partes; recusa binários), `create_script`, `update_script`
- **Marketing**: `list_brand_assets` (logos, cores e materiais, com os links para baixar)

As ferramentas aceitam nomes em vez de ids (ex.: quadro "engenharia", pessoa "ana" ou "me", modelo "x3", versão "v2.3.1").

A **API REST** também aceita o token: `curl http://localhost:3000/api/my-tasks -H "Authorization: Bearer SEU_TOKEN"`.

O limite de tamanho pode ser alterado com a variável `FIRMWARE_MAX_MB`. Lembre de ajustar também `MAX_MB` em `public/js/views/firmware.js`.

## Estrutura

```
server.js            servidor HTTP + arquivos estáticos
src/db.js            schema SQLite
src/auth.js          senhas e sessões
src/http.js          roteador e utilitários
src/routes/          API REST (auth, users, boards, cards, firmware, schedule, reports...)
src/mcp.js           servidor MCP para assistentes de IA
src/mcp-schedule.js  ferramentas MCP da agenda, clientes, técnicos e scripts
src/google.js        Google Maps opcional (com volta automática ao OpenStreetMap)
src/update.js        atualização do sistema pelo GitHub
src/xlsx.js          gerador de planilhas .xlsx sem dependências
src/geo.js           geocodificação e distâncias (ViaCEP, Nominatim, Photon, OSRM)
public/              frontend (HTML/CSS/JS, sem build)
planner.config.json  caminhos do banco e do backup nesta máquina (não versionar)
```

## Configuração (`planner.config.json`)

O arquivo fica na raiz do projeto e não vai para o Git. Copie `planner.config.example.json` e ajuste os caminhos:

```json
{
  "dataDir": "C:\\TaskField\\data",
  "backupDir": "C:\\Backups\\TaskField",
  "backupKeep": 30,
  "backupEveryHours": 24
}
```

- **`dataDir`**: guarda o banco e os anexos. **Nunca use uma pasta sincronizada** (OneDrive, Dropbox, Google Drive): sincronizar o SQLite enquanto o servidor grava pode corromper o banco.
- **`backupDir`**: onde salvar os backups automáticos. Aqui pode ser uma pasta sincronizada (OneDrive etc.), porque os backups são arquivos prontos e fechados.
- As variáveis de ambiente `DATA_DIR`, `BACKUP_DIR`, `BACKUP_KEEP` e `BACKUP_EVERY_HOURS` têm prioridade sobre o arquivo.

## Backup e restauração

- O **backup automático** roda com o servidor ligado: uma cópia consistente do banco (`planner-AAAA-MM-DD_HHMMSS.db`) mais os anexos novos (`uploads/`). Ele acontece 15 segundos depois de o servidor iniciar, se o último backup for mais antigo que `backupEveryHours`, e é conferido de hora em hora. Ficam as últimas `backupKeep` cópias.
- O admin pode disparar um backup na hora em **Usuários → Backup → Fazer backup agora**, onde também vê o último backup feito.

**Para restaurar:**
1. Desligue o servidor (`Parar Planner.vbs`).
2. Em `dataDir`, renomeie o `planner.db` atual (por segurança) e apague `planner.db-wal` e `planner.db-shm`, se existirem.
3. Copie o backup escolhido para `dataDir` com o nome `planner.db`.
4. Copie o conteúdo de `backupDir/uploads` para `dataDir/uploads`, sem apagar nada que já esteja lá.
5. Ligue o servidor de novo.

## Mudar o servidor de computador e atualizar pelo próprio sistema

- **`migracao/1-exportar.cmd`** (no computador antigo): desliga o servidor, confere a integridade do banco e gera um `.zip` com código e dados. Depois disso o servidor antigo **se recusa a iniciar** (`MIGRADO.txt`), para os dados não se dividirem em dois lugares.
- **`migracao/2-importar.cmd`** (no computador novo): instala em `C:\TaskField` (código em `app`, dados em `data`), libera o firewall só na rede privada, cria uma tarefa do Windows que liga o servidor junto com o computador e o atalho na área de trabalho. O passo a passo está em `migracao/LEIA-ME.txt`.
- **Atualização do sistema** (Usuários, só administradores): verifica se há versão nova no GitHub, faz backup, aplica com *fast-forward* e reinicia. O servidor roda dentro de `ops/rodar-servidor.cmd`, que o liga de novo depois da atualização. O acesso ao GitHub usa uma chave **somente leitura** (*deploy key*).
- **Compartilhar acesso**: mostra os endereços atuais do servidor na rede e avisa no log quando o IP muda.

## API

Todas as rotas ficam em `/api/*` e usam JSON. As principais:

| Método | Rota | Descrição |
|---|---|---|
| POST | `/api/auth/login` | `{ email, password }` |
| GET | `/api/boards` | lista quadros |
| GET | `/api/boards/:id` | quadro completo (colunas, etiquetas, tarefas) |
| POST | `/api/cards` | `{ column_id, title, ... }` |
| PATCH | `/api/cards/:id` | `title, description, priority, start_date, due_date, column_id, position, completed, assignees[], labels[]` |
| GET | `/api/my-tasks` | tarefas abertas do usuário logado |
| GET | `/api/clients/:id/overview` | tudo de um cliente: visitas, placas, firmware, scripts e custos |
| GET | `/api/clients/:id/visits.xlsx` | visitas do cliente em Excel |

## Ideias para o futuro

- Notificações por e-mail
- Deploy com acesso externo (ex.: Cloudflare Tunnel)

## Licença

[MIT](LICENSE)
