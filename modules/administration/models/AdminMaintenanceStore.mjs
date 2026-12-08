import { HttpError } from '../../../packages/wire-node/src/index.mjs';
import { cleanName, validName } from '../../../app/Services/Credentials.mjs';

export const activityLabels = Object.freeze({
  'user.invited': 'User invited', 'user.updated': 'User updated', 'user.role_changed': 'Role changed',
  'user.status_changed': 'Status changed', 'user.email_requested': 'Account email requested',
  'session.revoked': 'Session revoked', 'session.group_revoked': 'User sessions revoked',
  'settings.updated': 'Workspace settings changed', 'system.pruned': 'Expired credentials removed',
  'module.enabled': 'Module enabled', 'module.disabled': 'Module disabled',
  'maintenance.enabled': 'Maintenance enabled', 'maintenance.disabled': 'Maintenance disabled', 'maintenance.updated': 'Maintenance message updated',
  'branding.image_updated': 'Brand image updated', 'branding.image_removed': 'Brand image removed', 'branding.sidebar_updated': 'Sidebar branding changed',
  'branding.colorway_created': 'Colorway added', 'branding.colorway_updated': 'Colorway updated',
  'branding.colorway_activated': 'Colorway applied', 'branding.colorway_removed': 'Colorway removed',
});

export function maintenanceTools(db, { target, settings, record, paginate, searchLiteral }) {
  const sql = {
    save: db.prepare('UPDATE app_settings SET app_name = ?, registration_open = ? WHERE id = 1'),
    byRef: db.prepare(`SELECT s.id, u.id AS userId, u.email FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.public_id = ? AND s.expires_at > ?`),
    revoke: db.prepare('DELETE FROM sessions WHERE id = ?'),
    revokeUser: db.prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ? AND expires_at > ?'),
    pruneSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    pruneTokens: db.prepare('DELETE FROM tokens WHERE expires_at <= ?'),
    system: db.prepare(`SELECT sqlite_version() AS sqlite,
      (SELECT count(*) FROM sessions WHERE expires_at <= ?) AS expiredSessions,
      (SELECT count(*) FROM tokens WHERE expires_at <= ?) AS expiredTokens`),
    check: db.prepare('PRAGMA quick_check(1)'),
  };
  return ({ read, write, sessionId }) => ({
    settings() { return read(settings); },
    saveSettings(values) {
      return write((actor, at) => {
        const name = cleanName(values.name);
        if (!validName(name) || name.length > 60) throw Object.assign(new HttpError(422, 'Enter a workspace name of up to 60 characters.'), { field: 'name' });
        if (typeof values.registrationOpen !== 'boolean') throw new HttpError(422, 'Choose whether registration is open.');
        const previous = settings(), changes = [];
        if (previous.name !== name) changes.push('Updated the workspace name.');
        if (previous.registrationOpen !== values.registrationOpen) changes.push(`${values.registrationOpen ? 'Opened' : 'Closed'} public registration.`);
        if (changes.length) {
          sql.save.run(name, Number(values.registrationOpen));
          record(actor, 'settings.updated', null, changes.join(' '), at);
        }
        return settings();
      });
    },
    sessions({ search = '', page = 1 } = {}) {
      return read((_, at) => {
        const where = ['s.expires_at > ?', "u.status = 'active'", 'u.invited_at IS NULL'], params = [at];
        const query = searchLiteral(search);
        if (query) { where.push("(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')"); params.push(query, query); }
        const result = paginate({ from: 'FROM sessions s JOIN users u ON s.user_id = u.id', where, params, page,
          fields: 's.public_id AS ref, s.id = ? AS current, s.remember, s.created_at AS createdAt, s.expires_at AS expiresAt, u.id AS userId, u.name, u.email',
          prefixParams: [sessionId], order: 's.created_at DESC, s.public_id DESC' });
        return { ...result, rows: result.rows.map(row => ({ ...row, current: Boolean(row.current), remember: Boolean(row.remember) })) };
      });
    },
    revokeSession(ref) {
      return write((actor, at) => {
        const row = typeof ref === 'string' && /^[a-f0-9]{32}$/.test(ref) ? sql.byRef.get(ref, at) : null;
        if (!row) throw new HttpError(404, 'Session not found or already expired');
        if (row.id === sessionId) throw new HttpError(422, 'Use Log out to end your current session.');
        sql.revoke.run(row.id);
        record(actor, 'session.revoked', { id: row.userId, email: row.email }, 'Signed out one session.', at);
      });
    },
    revokeUserSessions(id) {
      return write((actor, at) => {
        const user = target(id, at);
        const { changes } = sql.revokeUser.run(id, sessionId, at);
        if (changes) record(actor, 'session.group_revoked', user, `Signed out ${changes} active session${changes === 1 ? '' : 's'}.`, at);
        return changes;
      });
    },
    activity({ search = '', action = '', page = 1 } = {}) {
      return read(() => {
        const where = [], params = [];
        const query = searchLiteral(search);
        if (query) { where.push("(e.actor_label LIKE ? ESCAPE '\\' OR e.target_label LIKE ? ESCAPE '\\')"); params.push(query, query); }
        if (Object.hasOwn(activityLabels, action)) { where.push('e.action = ?'); params.push(action); }
        return paginate({ from: 'FROM admin_activity e', where, params, page,
          fields: 'e.id, occurred_at AS occurredAt, actor_label AS actor, action, target_label AS target, detail', order: 'e.id DESC' });
      });
    },
    system() { return read((_, at) => ({ ...sql.system.get(at, at), node: process.version })); },
    checkDatabase() { return read(() => ({ ok: sql.check.get()?.quick_check === 'ok' })); },
    prune() {
      return write((actor, at) => {
        const sessions = sql.pruneSessions.run(at).changes, tokens = sql.pruneTokens.run(at).changes;
        record(actor, 'system.pruned', null, `Removed ${sessions} expired sessions and ${tokens} expired links.`, at);
        return { sessions, tokens };
      });
    },
  });
}
