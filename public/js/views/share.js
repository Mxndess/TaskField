// "Compartilhar acesso": mostra os endereços atuais do servidor (o IP da rede muda), com botão de copiar.
import { api } from '../api.js';
import { h, icon, openModal, toastError, copyWithFeedback } from '../dom.js';

const HINTS = {
  lan: 'Para quem está na mesma rede (Wi-Fi ou cabo) do escritório.',
  tailscale: 'Para quem está fora do escritório e tem o Tailscale instalado e conectado.',
};

function addressRow(u) {
  const code = h('code', { class: 'share-url' }, u.url);
  return h('div', { class: 'share-row' },
    h('div', { class: 'grow' },
      h('div', { class: 'small muted' }, u.label),
      code,
      h('div', { class: 'faint small' }, HINTS[u.kind] || '')),
    h('button', { class: 'btn sm', onclick: () => copyWithFeedback(u.url, code, 'Endereço copiado.') }, 'Copiar'));
}

export async function openShareDialog() {
  let data;
  try { data = await api.get('/api/server/addresses'); } catch (e) { toastError(e); return; }
  const lan = data.urls.filter((u) => u.kind === 'lan');
  const ts = data.urls.filter((u) => u.kind === 'tailscale');
  const m = openModal({
    title: 'Compartilhar acesso',
    autofocus: false,
    body: h('div', { class: 'stack' },
      h('p', { class: 'muted small' }, 'Envie um destes endereços para as pessoas abrirem o planner no navegador. O IP da rede pode mudar de um dia para o outro: se o link parar de funcionar, volte aqui e copie de novo.'),
      data.urls.length ? [...lan, ...ts].map(addressRow)
        : h('div', { class: 'empty' }, 'O servidor não está conectado a nenhuma rede no momento.'),
      h('p', { class: 'faint small' }, `Você está acessando por: ${location.origin}`),
      h('div', { class: 'share-tip small muted' },
        icon('download'),
        h('span', null, 'Quem já abriu o planner pode criar um atalho na área de trabalho em ',
          h('a', { href: '#/profile', onclick: () => m.close() }, 'Meu perfil'), '.'))),
  });
}
