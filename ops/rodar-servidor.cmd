@echo off
rem TaskField - mantem o servidor ligado (usado pela tarefa "TaskField" do Windows).
rem Se o servidor parar (atualizacao pelo Planner ou erro), liga de novo em alguns segundos.
rem Uso: rodar-servidor.cmd "C:\Program Files\nodejs\node.exe"
cd /d "%~dp0.."
set "NODE_EXE=%~1"
if "%NODE_EXE%"=="" set "NODE_EXE=node"
set PLANNER_SUPERVISED=1
:loop
"%NODE_EXE%" server.js >> servidor.log 2>&1
rem codigo 1 logo na partida = travado por migracao (MIGRADO.txt) ou configuracao invalida: espera mais
if errorlevel 1 (ping -n 31 127.0.0.1 >nul) else (ping -n 4 127.0.0.1 >nul)
goto loop
