// Administração do sistema: status e execução manual do backup.
import { fail } from '../http.js';
import { requireAdmin } from '../auth.js';
import { backupStatus, runBackup } from '../backup.js';

export default function register(r) {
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
