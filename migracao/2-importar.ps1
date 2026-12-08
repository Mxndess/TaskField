# TaskField - PASSO 2 (no computador NOVO)
# Rode a partir da pasta extraída do .zip gerado pelo 1-exportar.
# Instala em C:\TaskField (código em \app, dados em \data), libera o firewall na rede privada,
# configura o Planner para ligar junto com o Windows e cria o atalho na área de trabalho.
param([string]$Desktop, [string]$OneDriveDir)
$ErrorActionPreference = 'Stop'

# Pastas da conta que abriu o instalador (ex.: a conta compartilhada). Precisam ser lidas ANTES de pedir
# administrador: se outra pessoa digitar a senha de admin, o script elevado enxerga o perfil dela.
if (-not $Desktop) { $Desktop = [Environment]::GetFolderPath('Desktop') }
if (-not $OneDriveDir) { $OneDriveDir = @($env:OneDriveCommercial, $env:OneDrive) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1 }

# Precisa de administrador (firewall e tarefa de inicialização)
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Desktop `"$Desktop`" -OneDriveDir `"$OneDriveDir`""
  exit
}
$Host.UI.RawUI.WindowTitle = 'TaskField - Instalar neste computador'

function Pausa($msg = 'Pressione Enter para fechar') { Read-Host $msg | Out-Null }
function Falha($msg) { Write-Host ""; Write-Host "ERRO: $msg" -ForegroundColor Red; Pausa; exit 1 }

$srcApp  = Split-Path -Parent $PSScriptRoot          # ...\taskfield (extraído)
$srcRoot = Split-Path -Parent $srcApp                # pasta do .zip extraído
$srcData = Join-Path $srcRoot 'data'

$base    = 'C:\TaskField'
$appDst  = Join-Path $base 'app'
$dataDst = Join-Path $base 'data'
$keyDst  = Join-Path $base 'deploy-key'
$taskName = 'TaskField'
$repoSsh = 'git@github.com:Mxndess/taskfield.git'

Write-Host ""
Write-Host "=== TaskField: instalar neste computador ===" -ForegroundColor Cyan
Write-Host ""

if (-not (Test-Path (Join-Path $srcData 'planner.db'))) {
  Falha "Não encontrei os dados em $srcData. Extraia o .zip INTEIRO (botão direito > Extrair tudo) e rode este arquivo de dentro da pasta extraída."
}
if ($srcApp -ieq $appDst) { Falha 'Rode este arquivo a partir da pasta extraída do .zip, não da instalação.' }

# Node.js
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
  Write-Host 'O Node.js não está instalado. Vou abrir o site: instale a versão LTS e rode este arquivo de novo.' -ForegroundColor Yellow
  Start-Process 'https://nodejs.org/pt'
  Pausa; exit 1
}
$ver = [version]((& $node -v).TrimStart('v'))
if ($ver -lt [version]'22.13.0') { Falha "Node.js $ver é antigo demais. Instale a versão LTS em https://nodejs.org e rode de novo." }
Write-Host "Node.js $ver encontrado em $node"

# Já existe um Planner aqui?
if (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue) {
  Falha 'Já existe um programa usando a porta 3000 neste computador (outro Planner rodando?). Desligue-o e tente de novo.'
}
if (Test-Path (Join-Path $dataDst 'planner.db')) {
  Write-Host "Já existem dados do Planner em $dataDst." -ForegroundColor Yellow
  if ((Read-Host 'Substituir pelos dados do pacote? Os atuais serão guardados em uma pasta de reserva. Digite SIM') -ne 'SIM') { exit 0 }
  $reserva = "$dataDst-anterior-$(Get-Date -Format 'yyyyMMdd-HHmm')"
  Move-Item $dataDst $reserva
  Write-Host "Dados anteriores guardados em $reserva"
}

Write-Host ""
Write-Host "Vai instalar em:"
Write-Host "  Código: $appDst"
Write-Host "  Dados:  $dataDst"
if ((Read-Host 'Continuar? (S/N)') -notmatch '^[sS]') { exit 0 }

# 1) Copia código e dados
Write-Host ""
Write-Host "[1/6] Copiando arquivos..."
Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
robocopy $srcApp $appDst /E /NFL /NDL /NJH /NJS /NP /XF servidor.log planner.config.json | Out-Null
if ($LASTEXITCODE -ge 8) { Falha 'Falha ao copiar o código.' }
robocopy $srcData $dataDst /E /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { Falha 'Falha ao copiar os dados.' }
Remove-Item (Join-Path $dataDst 'MIGRADO.txt') -Force -ErrorAction SilentlyContinue
$srcKey = Join-Path $srcRoot 'deploy-key'
if (Test-Path (Join-Path $srcKey 'id_ed25519')) {
  robocopy $srcKey $keyDst /E /NFL /NDL /NJH /NJS /NP | Out-Null
  # Só o Windows (SYSTEM) e administradores leem a chave; a conta compartilhada não.
  icacls $keyDst /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /T /Q | Out-Null
}

# 2) Confere o banco (compare com o resumo mostrado no computador antigo)
Write-Host "[2/6] Conferindo o banco de dados..."
& $node (Join-Path $appDst 'migracao\verificar-banco.mjs') $dataDst
if ($LASTEXITCODE -ne 0) { Falha 'O banco de dados copiado apresentou problema. Não use; chame o suporte.' }

# 3) Configuração (dados + backups no OneDrive deste computador, se houver)
Write-Host "[3/6] Gravando a configuração..."
$od = if ($OneDriveDir -and (Test-Path $OneDriveDir)) { $OneDriveDir } else { $null }
$backupDir = if ($od) { Join-Path $od 'Backups\TaskField' } else { Join-Path $base 'backups' }
$old = @{}
$oldFile = Join-Path $srcRoot 'config-do-computador-antigo.json'
if (Test-Path $oldFile) { try { $old = Get-Content $oldFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch {} }
$cfg = [ordered]@{
  dataDir = $dataDst
  backupDir = $backupDir
  backupKeep = if ($old.backupKeep) { $old.backupKeep } else { 30 }
  backupEveryHours = if ($old.backupEveryHours) { $old.backupEveryHours } else { 24 }
}
[IO.File]::WriteAllText((Join-Path $appDst 'planner.config.json'), ($cfg | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
Write-Host "      Backups automáticos em: $backupDir"
if (-not $od) {
  Write-Host '      ATENÇÃO: esta conta não tem OneDrive. Os backups ficam no MESMO disco do Planner:' -ForegroundColor Yellow
  Write-Host '      se o computador estragar, perde tudo. Depois aponte "backupDir" em planner.config.json' -ForegroundColor Yellow
  Write-Host '      para uma pasta do OneDrive/SharePoint da empresa ou de rede.' -ForegroundColor Yellow
}

# Git do servidor:
#  - remove a identidade de quem desenvolvia no computador antigo (nenhum commit desta conta compartilhada
#    pode sair no nome daquela pessoa);
#  - o GitHub passa a ser acessado pela chave somente leitura (SSH), não pela conta de ninguém.
$gitCfg = Join-Path $appDst '.git\config'
if (Test-Path $gitCfg) {
  $txt = [IO.File]::ReadAllText($gitCfg)
  $txt = [regex]::Replace($txt, '(?ms)^\[user\]\r?\n(?:[ \t]+[^\r\n]*\r?\n?)*', '')
  $txt = [regex]::Replace($txt, '(?m)^(\s*url\s*=\s*).*github\.com[:/]Mxndess/taskfield(\.git)?\s*$', "`${1}$repoSsh")
  [IO.File]::WriteAllText($gitCfg, $txt, (New-Object Text.UTF8Encoding($false)))
}
# A atualização pelo Planner precisa do Git instalado.
$gitExe = @('C:\Program Files\Git\cmd\git.exe', 'C:\Program Files (x86)\Git\cmd\git.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $gitExe) {
  Write-Host '      Instalando o Git (necessário para atualizar o Planner pelo navegador)...'
  try { winget install --id Git.Git -e --silent --scope machine --accept-package-agreements --accept-source-agreements | Out-Null } catch {}
  $gitExe = @('C:\Program Files\Git\cmd\git.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($gitExe) { Write-Host '      Git instalado.' }
  else { Write-Host '      Não consegui instalar o Git. Instale em https://git-scm.com para usar "Atualizar agora" no Planner.' -ForegroundColor Yellow }
}

# 4) Firewall: libera o Node só em rede privada/domínio (nunca em rede pública)
Write-Host "[4/6] Liberando o firewall na rede do escritório..."
Get-NetFirewallRule -DisplayName $taskName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $taskName -Direction Inbound -Program $node -Action Allow -Profile Private, Domain | Out-Null
$publicas = Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq 'Public' -and $_.InterfaceAlias -notmatch 'Tailscale' }
foreach ($n in $publicas) {
  Write-Host "      A rede '$($n.Name)' ($($n.InterfaceAlias)) está como PÚBLICA: as pessoas não conseguirão acessar por ela." -ForegroundColor Yellow
  if ((Read-Host '      Esta é a rede do escritório? Marcar como Privada? (S/N)') -match '^[sS]') {
    Set-NetConnectionProfile -InterfaceIndex $n.InterfaceIndex -NetworkCategory Private
    Write-Host '      Marcada como Privada.'
  }
}

# 5) Liga junto com o Windows (mesmo sem ninguém fazer login)
Write-Host "[5/6] Configurando para ligar junto com o Windows..."
# ops\rodar-servidor.cmd mantém o servidor ligado e o liga de novo depois de cada atualização pelo Planner.
$runner = Join-Path $appDst 'ops\rodar-servidor.cmd'
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"`"$runner`" `"$node`"`"" -WorkingDirectory $appDst
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Description 'Servidor do TaskField (porta 3000). Criado pelo 2-importar.' -Force | Out-Null
Start-ScheduledTask -TaskName $taskName

$up = $false
foreach ($i in 1..40) {
  Start-Sleep -Milliseconds 500
  try { if ((Invoke-WebRequest -UseBasicParsing 'http://localhost:3000/api/auth/status' -TimeoutSec 2).StatusCode -eq 200) { $up = $true; break } } catch {}
}
if (-not $up) { Falha "O servidor não respondeu. Veja os detalhes em $appDst\servidor.log" }

# 6) Atalho na área de trabalho
Write-Host "[6/6] Criando o atalho na área de trabalho..."
$desktop = $Desktop
$sh = New-Object -ComObject WScript.Shell
$lnk = $sh.CreateShortcut((Join-Path $desktop 'TaskField.lnk'))
$lnk.TargetPath = 'wscript.exe'
$lnk.Arguments = "`"$appDst\Iniciar Planner.vbs`""
$lnk.WorkingDirectory = $appDst
$ico = Join-Path $appDst 'public\img\taskfield.ico'
if (Test-Path $ico) { $lnk.IconLocation = $ico }
$lnk.Save()

Write-Host ""
Write-Host "Pronto! O TaskField está rodando neste computador." -ForegroundColor Green
Write-Host ""
Write-Host "Endereços para as pessoas acessarem:"
Get-Content (Join-Path $appDst 'servidor.log') -Tail 12 | Where-Object { $_ -match 'http://' -and $_ -notmatch 'localhost' } | Select-Object -Last 3 | ForEach-Object { Write-Host "  $($_.Trim())" }
Write-Host ""
Write-Host "Falta fazer à mão:"
Write-Host "  - Tailscale: entre na conta, ligue 'Run unattended' (ícone > Preferences)."
Write-Host "  - Envie o endereço novo para as pessoas (no Planner: menu > Compartilhar acesso)."
Write-Host "  - Quem usa a integração com IA precisa trocar o endereço do MCP."
Write-Host "  - Depois de alguns dias funcionando, a pasta extraída e o .zip podem ser apagados."
Write-Host ""
Start-Process 'http://localhost:3000'
Pausa
