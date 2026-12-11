// Endereços pelos quais o planner pode ser acessado de outros computadores.
// O IP da rede muda com frequência (DHCP), então o servidor confere a cada minuto, registra no log
// quando muda e entrega a lista atual para a tela "Compartilhar acesso".
import { networkInterfaces } from 'node:os';

const isVpnIp = (ip) => {
  const [a, b] = ip.split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127; // 100.64.0.0/10 (CGNAT, usado por VPNs como o Tailscale)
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

/** Endereços da rede local (o acesso pela internet vem do HTTPS, em src/https.js). */
export function accessUrls(port) {
  const suffix = Number(port) === 80 ? '' : `:${port}`;
  // Endereços de VPN (100.64.0.0/10, ex.: Tailscale) não entram: o acesso de fora é pelo endereço da internet.
  return interfaceAddresses().filter(({ ip }) => !isVpnIp(ip))
    .map(({ name, ip }) => ({ kind: 'lan', label: `Rede local (${name})`, url: `http://${ip}${suffix}` }));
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
  setTimeout(check, 3000).unref();
  setInterval(check, 60 * 1000).unref();
}
