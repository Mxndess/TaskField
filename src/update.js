// Atualização do sistema pelo próprio Planner (botão em Usuários > Atualização do sistema).
// Só funciona no servidor instalado pelo migracao/2-importar: ali o Node roda dentro de ops/rodar-servidor.cmd,
// que liga o servidor de novo sempre que ele para. A atualização é: backup -> git pull -> encerrar -> o
// supervisor liga de novo já com o código novo (as migrações do banco rodam sozinhas na inicialização).
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './config.js';

export const SUPERVISED = process.env.PLANNER_SUPERVISED === '1';
const BRANCH = 'main';

const GIT = ['C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Program Files (x86)\\Git\\cmd\\git.exe', '/usr/bin/git']
  .find((p) => existsSync(p)) || 'git';

// Chave só de leitura do repositório (deploy key), ao lado da pasta do código: C:\TaskField\deploy-key
const KEY_DIR = join(ROOT, '..', 'deploy-key');
const KEY = join(KEY_DIR, 'id_ed25519');

function sshCommand() {
  if (!existsSync(KEY)) return null;
  const q = (p) => `"${p.replace(/\\/g, '/')}"`;
  return `ssh -i ${q(KEY)} -o IdentitiesOnly=yes -o UserKnownHostsFile=${q(join(KEY_DIR, 'known_hosts'))} -o StrictHostKeyChecking=yes -o BatchMode=yes`;
}

function git(args, timeout = 60000) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const ssh = sshCommand();
  if (ssh) env.GIT_SSH_COMMAND = ssh;
  // safe.directory: a pasta foi copiada por outro usuário e o serviço roda como SYSTEM.
  return new Promise((resolve, reject) => {
    execFile(GIT, ['-c', `safe.directory=${ROOT.replace(/\\/g, '/')}`, '-C', ROOT, ...args], { env, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout.trim())));
  });
}

const LOG_FORMAT = '--format=%h%x1f%cI%x1f%an%x1f%s';
const parseLog = (out) => out.split('\n').filter(Boolean).map((l) => {
  const [hash, date, author, subject] = l.split('\x1f');
  return { hash, date, author, subject };
});

let busy = false;

/** Versão atual e, se check=true, o que existe de novo no GitHub. */
export async function updateStatus(check = false) {
  const out = { supervised: SUPERVISED, hasKey: existsSync(KEY), current: null, pending: [], dirty: [], error: null };
  try {
    out.current = parseLog(await git(['log', '-1', LOG_FORMAT]))[0] || null;
    out.dirty = (await git(['status', '--porcelain', '--untracked-files=no'])).split('\n').filter(Boolean);
    if (check) {
      await git(['fetch', '--quiet', 'origin', BRANCH], 120000);
      out.pending = parseLog(await git(['log', `HEAD..origin/${BRANCH}`, LOG_FORMAT]));
    }
  } catch (e) {
    out.error = /not found|ENOENT|não é reconhecido/i.test(e.message)
      ? 'O Git não está instalado neste servidor.'
      : e.message.split('\n').slice(-3).join(' ');
  }
  return out;
}

/** Baixa a versão nova e reinicia. backup() é chamado antes (para poder voltar atrás). */
export async function applyUpdate(backup) {
  if (!SUPERVISED) throw new Error('A atualização pelo Planner só funciona no servidor instalado pelo 2-importar (que liga o servidor de novo sozinho).');
  if (busy) throw new Error('Já existe uma atualização em andamento.');
  busy = true;
  try {
    const st = await updateStatus(true);
    if (st.error) throw new Error(st.error);
    if (st.dirty.length) throw new Error(`O código deste servidor foi alterado à mão (${st.dirty.length} arquivo(s)). Resolva no servidor antes de atualizar.`);
    if (!st.pending.length) return { updated: false, current: st.current };
    try { backup?.(); } catch (e) { if (!/desligado/i.test(e.message)) throw new Error(`Backup antes da atualização falhou: ${e.message}`); }
    await git(['merge', '--ff-only', `origin/${BRANCH}`]);
    const now = parseLog(await git(['log', '-1', LOG_FORMAT]))[0];
    console.log(`[${new Date().toLocaleString('pt-BR')}] Atualizado para ${now.hash} (${now.subject}). Reiniciando...`);
    // Responde primeiro; depois encerra e o supervisor liga de novo com o código novo.
    setTimeout(() => process.exit(0), 800);
    return { updated: true, from: st.current, to: now, applied: st.pending.length };
  } finally {
    busy = false;
  }
}
