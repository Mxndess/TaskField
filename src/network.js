// Endereços pelos quais o planner pode ser acessado de outros computadores.
// O IP da rede muda com frequência (DHCP), então o servidor confere a cada minuto, registra no log
// quando muda e entrega a lista atual para a tela "Compartilhar acesso".
import { networkInterfaces } from 'node:os';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

const isTailscaleIp = (ip) => {
  const [a, b] = ip.split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127; // 100.64.0.0/10 (CGNAT, usado pelo Tailscale)
};

/** IPv4 de cada placa de rede, exceto loopback e endereços automáticos (169.254.x.x). */
function interfaceAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || a.address.startsWith('169.254.')) continue;
      out.push({ name, ip: a.address });
    }
  }
  return out;
}

// Nome MagicDNS do Tailscale (ex.: suporte.xxxx.ts.net), se o Tailscale estiver instalado.
let tailscaleName = null;
const TAILSCALE_EXE = ['C:\\Program Files\\Tailscale\\tailscale.exe', '/usr/bin/tailscale', '/usr/local/bin/tailscale'].find((p) => existsSync(p));
function refreshTailscaleName() {
  if (!TAILSCALE_EXE) return;
  execFile(TAILSCALE_EXE, ['status', '--json'], { timeout: 5000, windowsHide: true }, (err, stdout) => {
    if (err) return;
    try {
      const self = JSON.parse(stdout).Self;
      const dns = String(self?.DNSName || '').replace(/\.$/, '');
      tailscaleName = self?.Online !== false && /^[a-z0-9.-]+$/i.test(dns) ? dns : null;
    } catch { /* saída inesperada: ignora */ }
  });
}

/** Lista para a tela: rede local primeiro, depois Tailscale. */
export function accessUrls(port) {
  const suffix = Number(port) === 80 ? '' : `:${port}`;
  const urls = [];
  const ts = [];
  for (const { name, ip } of interfaceAddresses()) {
    if (isTailscaleIp(ip)) ts.push({ kind: 'tailscale', label: 'Tailscale (IP)', url: `http://${ip}${suffix}` });
    else urls.push({ kind: 'lan', label: `Rede local (${name})`, url: `http://${ip}${suffix}` });
  }
  if (tailscaleName && ts.length) ts.unshift({ kind: 'tailscale', label: 'Tailscale (nome)', url: `http://${tailscaleName}${suffix}` });
  return [...urls, ...ts];
}

/** Escreve os endereços no log ao iniciar e de novo sempre que mudarem. */
export function watchAddresses(port) {
  let last = '';
  const check = () => {
    const list = accessUrls(port);
    const key = list.map((u) => u.url).join(' ');
    if (key === last) return;
    const first = !last;
    last = key;
    const when = new Date().toLocaleString('pt-BR');
    console.log(first ? 'Acesse de outros computadores:' : `[${when}] Endereço de rede mudou. Agora:`);
    if (!list.length) console.log('  (sem rede no momento)');
    for (const u of list) console.log(`  ${u.url}   ${u.label}`);
  };
  refreshTailscaleName();
  setTimeout(check, 3000).unref(); // dá tempo do Tailscale responder
  setInterval(() => { refreshTailscaleName(); check(); }, 60 * 1000).unref();
}
