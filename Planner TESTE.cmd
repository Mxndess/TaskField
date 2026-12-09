@echo off
rem TaskField - TESTE neste computador (desenvolvimento).
rem Roda na porta 3001 com uma COPIA dos dados em C:\TaskField\teste-dados.
rem Nao mexe no servidor da empresa. Para parar, feche a janela "Planner TESTE".
setlocal
set "TESTE=C:\TaskField\teste-dados"
set "ORIGEM=C:\TaskField\data"
set "PORT=3001"
cd /d "%~dp0"
if /i "%~dp0"=="C:\TaskFieldpp\" (echo Este computador e o SERVIDOR: o teste so roda no computador de desenvolvimento. & pause & exit /b 1)

where node >nul 2>nul || (echo Node.js nao encontrado. Instale em https://nodejs.org & pause & exit /b 1)

if /i "%~1"=="--recriar" if exist "%TESTE%" (
  echo Apagando a copia de teste antiga...
  rmdir /s /q "%TESTE%"
)

if not exist "%TESTE%\planner.db" (
  if exist "%ORIGEM%\planner.db" (
    echo Criando a copia de teste a partir de %ORIGEM% ...
    robocopy "%ORIGEM%" "%TESTE%" /E /NFL /NDL /NJH /NJS /NP /XF MIGRADO.txt planner.db-shm planner.db-wal >nul
  ) else (
    echo Sem dados para copiar: o teste vai comecar com um banco vazio.
  )
)

set "DATA_DIR=%TESTE%"
set "BACKUP_DIR=%TESTE%\backups"
set "BACKUP_EVERY_HOURS=8760"
set "PLANNER_SUPERVISED="

rem Ja esta rodando? So abre o navegador.
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:%PORT%/api/auth/status; exit 0 } catch { exit 1 }" >nul 2>nul
if not errorlevel 1 goto abrir

start "Planner TESTE (feche esta janela para parar)" /min cmd /c "node server.js"
echo Iniciando o Planner de teste...
for /l %%i in (1,1,20) do (
  powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:%PORT%/api/auth/status; exit 0 } catch { exit 1 }" >nul 2>nul && goto abrir
  ping -n 2 127.0.0.1 >nul
)
echo Nao subiu. Veja a janela "Planner TESTE" para o erro.
pause
exit /b 1

:abrir
start "" http://localhost:%PORT%
exit /b 0
