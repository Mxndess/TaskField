// Instalador de atalho para Windows: um .cmd que baixa o ícone deste servidor para o PC da pessoa
// e cria "TaskField.url" na área de trabalho apontando para cá. Funciona em qualquer computador da rede.
import { fail, isHttps } from '../http.js';
import { accessUrls } from '../network.js';
import { internetUrl } from '../https.js';

const LAN_PORT = Number(process.env.PORT) || 3000;

/** Endereço que a pessoa usou para chegar aqui (ex.: 192.168.0.10:3000). Só caracteres seguros entram no script. */
function safeHost(req) {
  const host = String(req.headers.host || '');
  if (!/^[A-Za-z0-9.\-]+(:\d{1,5})?$/.test(host)) fail(400, 'Endereço do servidor inválido.');
  return host;
}

function buildCmd(url) {
  // Somente ASCII (o cmd.exe não lida bem com acentos). O PowerShell grava o .url em UTF-16,
  // para funcionar mesmo se o nome do usuário do Windows tiver acento.
  const ps = [
    "$ErrorActionPreference='Stop'",
    `$url='${url}'`,
    "$dir=Join-Path $env:LOCALAPPDATA 'TaskField'",
    'New-Item -ItemType Directory -Force -Path $dir | Out-Null',
    "$ico=Join-Path $dir 'taskfield.ico'",
    "Invoke-WebRequest -UseBasicParsing ($url+'img/taskfield.ico') -OutFile $ico",
    "$desk=[Environment]::GetFolderPath('Desktop')",
    "$lnk=Join-Path $desk 'TaskField.url'",
    "$nl=[char]13+[char]10",
    "$txt='[InternetShortcut]'+$nl+'URL='+$url+$nl+'IconIndex=0'+$nl+'IconFile='+$ico+$nl",
    '[IO.File]::WriteAllText($lnk,$txt,[Text.Encoding]::Unicode)',
    "Write-Host ('Atalho criado: '+$lnk)",
  ].join('; ');
  return [
    '@echo off',
    'title TaskField - criar atalho',
    'echo Criando o atalho do TaskField na area de trabalho...',
    'echo.',
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "& { ${ps} }"`,
    'if errorlevel 1 (',
    '  echo.',
    '  echo Nao foi possivel criar o atalho. Verifique se o servidor esta ligado e se voce esta na mesma rede.',
    '  pause',
    '  exit /b 1',
    ')',
    'echo.',
    'echo Pronto! Use o atalho "TaskField" na sua area de trabalho.',
    `echo Endereco: ${url}`,
    'timeout /t 8 >nul',
    '',
  ].join('\r\n');
}

export default function register(r) {
  // Endereços atuais deste servidor (IP da rede, Tailscale), para a tela "Compartilhar acesso".
  r.get('/api/server/addresses', ({ req }) => {
    const internet = internetUrl();
    return {
      current: `${isHttps(req) ? 'https' : 'http'}://${req.headers.host || ''}`,
      // A rede local é sempre a porta normal do servidor (a do HTTPS é só para a internet).
      urls: [...accessUrls(LAN_PORT), ...(internet ? [{ kind: 'internet', label: 'Internet', url: internet }] : [])],
    };
  });

  r.get('/api/shortcut/windows', ({ req, res }) => {
    const url = `${isHttps(req) ? 'https' : 'http'}://${safeHost(req)}/`;
    const body = buildCmd(url);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="Instalar atalho TaskField.cmd"',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }, { public: true });
}
