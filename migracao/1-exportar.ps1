# TaskField - PASSO 1 (no computador ANTIGO)
# Desliga o servidor, confere o banco e gera um .zip com o sistema completo (código + dados + configuração).
# Depois disso, o Planner deste computador fica travado para não ser usado por engano.
$ErrorActionPreference = 'Stop'
$Host.UI.RawUI.WindowTitle = 'TaskField - Exportar para outro computador'

function Pausa($msg = 'Pressione Enter para fechar') { Read-Host $msg | Out-Null }
function Falha($msg) { Write-Host ""; Write-Host "ERRO: $msg" -ForegroundColor Red; Pausa; exit 1 }

$app = Split-Path -Parent $PSScriptRoot
$port = if ($env:PLANNER_PORT) { [int]$env:PLANNER_PORT } else { 3000 }   # só para testes
Set-Location $app

Write-Host ""
Write-Host "=== TaskField: exportar para outro computador ===" -ForegroundColor Cyan
Write-Host ""

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Falha 'Node.js não encontrado neste computador.' }

$dataDir = (& $node --input-type=module -e "const { config } = await import('./src/config.js'); console.log(config.dataDir)").Trim()
if (-not (Test-Path (Join-Path $dataDir 'planner.db'))) { Falha "Banco de dados não encontrado em $dataDir" }
if (Test-Path (Join-Path $dataDir 'MIGRADO.txt')) {
  Write-Host "Atenção: este Planner já foi exportado antes." -ForegroundColor Yellow
  Write-Host (Get-Content (Join-Path $dataDir 'MIGRADO.txt') -Raw)
  if ((Read-Host 'Exportar de novo mesmo assim? Digite SIM para continuar') -ne 'SIM') { exit 0 }
}

Write-Host "Dados:  $dataDir"
Write-Host "Código: $app"
Write-Host ""
Write-Host "Isto vai DESLIGAR o Planner neste computador. Ninguém conseguirá usar até ele" -ForegroundColor Yellow
Write-Host "ser ligado no computador novo. Avise as pessoas antes." -ForegroundColor Yellow
if ((Read-Host 'Continuar? (S/N)') -notmatch '^[sS]') { exit 0 }

# 1) Desliga o servidor (processo do Node escutando na porta 3000)
Write-Host ""
Write-Host "[1/5] Desligando o servidor..."
# Se este já for um servidor instalado pelo 2-importar, para a tarefa que o mantém ligado (precisa de administrador).
$tarefa = Get-ScheduledTask -TaskName 'TaskField' -ErrorAction SilentlyContinue
if ($tarefa) {
  try { Stop-ScheduledTask -TaskName 'TaskField'; Disable-ScheduledTask -TaskName 'TaskField' | Out-Null; Write-Host '      Tarefa de inicialização automática parada.' }
  catch { Falha 'Este servidor liga sozinho pela tarefa "TaskField". Rode o 1-exportar como administrador (botão direito > Executar como administrador).' }
}
$pids = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique
foreach ($p in $pids) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$p"
  if ($proc.CommandLine -match 'server\.js') { Stop-Process -Id $p -Force -Confirm:$false; Write-Host "      Servidor (processo $p) desligado." }
  else { Falha "A porta $port está em uso por outro programa: $($proc.CommandLine)" }
}
Start-Sleep -Seconds 2

# 2) Confere o banco e grava o .wal no arquivo principal
Write-Host "[2/5] Conferindo o banco de dados..."
& $node (Join-Path $PSScriptRoot 'verificar-banco.mjs') $dataDir
if ($LASTEXITCODE -ne 0) { Falha 'O banco de dados apresentou problema. Nada foi exportado; chame o suporte.' }

# 3) Copia tudo para uma pasta temporária (sem log e sem a configuração local)
Write-Host "[3/5] Preparando os arquivos..."
$stage = Join-Path $env:TEMP ("taskfield-migracao-" + (Get-Date -Format 'yyyyMMddHHmmss'))
New-Item -ItemType Directory -Force $stage | Out-Null
robocopy $app (Join-Path $stage 'taskfield') /E /NFL /NDL /NJH /NJS /NP /XF servidor.log planner.config.json /XD node_modules data data-ANTIGO-nao-usar | Out-Null
if ($LASTEXITCODE -ge 8) { Falha 'Falha ao copiar o código.' }
robocopy $dataDir (Join-Path $stage 'data') /E /NFL /NDL /NJH /NJS /NP /XF MIGRADO.txt planner.db-shm | Out-Null
if ($LASTEXITCODE -ge 8) { Falha 'Falha ao copiar os dados.' }
$keyDir = Join-Path (Split-Path -Parent $dataDir) 'deploy-key'
if (Test-Path (Join-Path $keyDir 'id_ed25519')) {
  robocopy $keyDir (Join-Path $stage 'deploy-key') /E /NFL /NDL /NJH /NJS /NP | Out-Null
  Write-Host "      Chave de atualização (somente leitura do GitHub) incluída."
} else {
  Write-Host "      Aviso: chave de atualização não encontrada em $keyDir. A atualização pelo Planner ficará indisponível no computador novo." -ForegroundColor Yellow
}
$cfg = Join-Path $app 'planner.config.json'
if (Test-Path $cfg) { Copy-Item $cfg (Join-Path $stage 'config-do-computador-antigo.json') }

# 4) Gera o .zip na área de trabalho
Write-Host "[4/5] Compactando (pode levar alguns minutos)..."
$desktop = if ($env:MIGRACAO_DESTINO) { $env:MIGRACAO_DESTINO } else { [Environment]::GetFolderPath('Desktop') }
$zip = Join-Path $desktop ("TaskField-migracao-" + (Get-Date -Format 'yyyy-MM-dd_HHmm') + ".zip")
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (Test-Path $tar) { & $tar -a -c -f $zip -C $stage (Get-ChildItem $stage | ForEach-Object Name) }
else { Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip }
if (-not (Test-Path $zip) -or (Get-Item $zip).Length -lt 1000) { Falha 'Falha ao gerar o .zip.' }
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue

# 5) Trava este computador
Write-Host "[5/5] Travando o Planner deste computador..."
$mark = "Exportado em $(Get-Date -Format 'dd/MM/yyyy HH:mm') por $env:USERNAME no computador $env:COMPUTERNAME.`r`n" +
        "Arquivo: $zip`r`n" +
        "Para cancelar a migração e voltar a usar este computador, apague este arquivo (MIGRADO.txt)."
[IO.File]::WriteAllText((Join-Path $dataDir 'MIGRADO.txt'), $mark, (New-Object Text.UTF8Encoding($false)))

$mb = [math]::Round((Get-Item $zip).Length / 1MB, 1)
Write-Host ""
Write-Host "Pronto! Pacote gerado ($mb MB):" -ForegroundColor Green
Write-Host "  $zip"
Write-Host ""
Write-Host "Próximos passos no computador NOVO:"
Write-Host "  1. Instale o Node.js LTS (https://nodejs.org) e o Tailscale."
Write-Host "  2. Copie o .zip para lá (pendrive, rede ou OneDrive) e extraia (botão direito > Extrair tudo)."
Write-Host "  3. Abra a pasta extraída > taskfield > migracao e dê dois cliques em 2-importar.cmd"
Write-Host ""
Write-Host "O Planner deste computador não vai mais ligar. Os dados originais continuam em"
Write-Host "$dataDir (não apague até confirmar que o novo está funcionando)."
Pausa
