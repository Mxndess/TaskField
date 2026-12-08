// Administração do sistema: status e execução manual do backup.
import { fail } from '../http.js';
import { requireAdmin } from '../auth.js';
import { backupStatus, runBackup } from '../backup.js';
import { updateStatus, applyUpdate } from '../update.js';

export default function register(r) {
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
