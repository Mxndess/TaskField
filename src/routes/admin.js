// Administração do sistema: status e execução manual do backup.
import { fail, readJson } from '../http.js';
import { requireAdmin } from '../auth.js';
import { backupStatus, runBackup } from '../backup.js';
import { updateStatus, applyUpdate } from '../update.js';
import { googleStatus, saveGoogle, testGoogle } from '../google.js';
import { httpsStatus, saveHttps, renewHttps, saveCpanelDns, testCpanelDns } from '../https.js';

export default function register(r) {
  // ---------- Google Maps (a chave nunca volta para o navegador, só um trecho mascarado) ----------
  r.get('/api/admin/google', ({ user }) => {
    requireAdmin(user);
    return googleStatus();
  });

  r.patch('/api/admin/google', async ({ req, user }) => {
    requireAdmin(user);
    const b = await readJson(req);
    try { return saveGoogle({ key: b.key, features: b.features }, user.id); } catch (e) { fail(400, e.message); }
  });

  r.post('/api/admin/google/test', async ({ user }) => {
    requireAdmin(user);
    if (!googleStatus().configured) fail(400, 'Salve a chave antes de testar.');
    return testGoogle();
  });

  // ---------- Acesso pela internet (HTTPS com certificado automático) ----------
  r.get('/api/admin/https', async ({ user }) => {
    requireAdmin(user);
    return httpsStatus();
  });

  r.patch('/api/admin/https', async ({ req, user }) => {
    requireAdmin(user);
    const b = await readJson(req);
    try { return await saveHttps({ domain: b.domain, enabled: b.enabled, publicPort: b.publicPort }, user.id); } catch (e) { fail(400, e.message); }
  });

  // Conferência do certificado pelo DNS, com um token de API do cPanel (para quando a operadora bloqueia 80/443).
  r.patch('/api/admin/https/cpanel', async ({ req, user }) => {
    requireAdmin(user);
    const b = await readJson(req);
    try { return await saveCpanelDns({ url: b.url, user: b.user, token: b.token, remove: b.remove === true }, user.id); } catch (e) { fail(400, e.message); }
  });

  r.post('/api/admin/https/cpanel/test', async ({ user }) => {
    requireAdmin(user);
    try { return await testCpanelDns(); } catch (e) { fail(400, e.message); }
  });

  r.post('/api/admin/https/renew', async ({ user }) => {
    requireAdmin(user);
    try { return await renewHttps(); } catch (e) { fail(400, e.message); }
  });

  // ---------- Atualização do sistema (git pull + reinício) ----------
  r.get('/api/admin/update', async ({ user, query }) => {
    requireAdmin(user);
    return updateStatus(query.get('check') === '1');
  });

  r.post('/api/admin/update', async ({ user }) => {
    requireAdmin(user);
    try {
      return await applyUpdate(runBackup);
    } catch (e) {
      fail(400, e.message);
    }
  });

  r.get('/api/admin/backup', ({ user }) => {
    requireAdmin(user);
    return backupStatus();
  });

  r.post('/api/admin/backup', ({ user }) => {
    requireAdmin(user);
    try {
      return { ...runBackup(), status: backupStatus() };
    } catch (e) {
      fail(400, e.message);
    }
  });
}
