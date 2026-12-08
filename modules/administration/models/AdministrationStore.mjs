import { randomUUID } from 'node:crypto';
import { HttpError } from '../../../packages/wire-node/src/index.mjs';
import { cleanName, normalizeEmail, validEmail, validName } from '../../../app/Services/Credentials.mjs';
import { maintenanceTools } from './AdminMaintenanceStore.mjs';
import { brandingStore } from './BrandingStore.mjs';

export const pageSize = 20;
export const statuses = Object.freeze(['active', 'suspended', 'archived']);
export const roles = Object.freeze(['member', 'admin']);

export function escapeSearch(value) {
  const source = typeof value === 'string' ? value.trim().slice(0, 80) : '';
  return source ? `%${source.replace(/[\\%_]/g, character => `\\${character}`)}%` : null;
}

export function paginateQuery(db, { from, fields, where = [], params = [], order, page = 1, prefixParams = [] }) {
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { total } = db.prepare(`SELECT count(*) AS total ${from} ${clause}`).get(...params);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.max(1, Math.min(pages, Number.isSafeInteger(page) ? page : 1));
  const rows = db.prepare(`SELECT ${fields} ${from} ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...prefixParams, ...params, pageSize, (current - 1) * pageSize);
  return { rows, total, page: current, pages, size: pageSize };
}

const userFields = `u.id, u.name, u.email, u.role, u.status, u.invited_at IS NOT NULL AS invited,
  u.verified_at AS emailVerifiedAt, u.created_at AS createdAt`;
const sortOrder = { newest: 'u.created_at DESC, u.id DESC', oldest: 'u.created_at, u.id', name: 'u.name COLLATE NOCASE, u.id' };
const normalizedRow = row => row ? { ...row, invited: Boolean(row.invited) } : null;
const fault = (message, field) => Object.assign(new HttpError(422, message), { field });
const missingUser = () => new HttpError(404, 'User not found');

function profile(values) {
  const name = cleanName(values.name), email = normalizeEmail(values.email);
  if (!validName(name)) throw fault('Enter a name of up to 80 characters.', 'name');
  if (!validEmail(email)) throw fault('Enter a valid email address.', 'email');
  return { name, email };
}

export function administrationData(db, clock, transaction) {
  const sql = {
    actor: db.prepare(`SELECT u.id, u.email FROM users u JOIN sessions s ON s.user_id = u.id
      WHERE s.id = ? AND s.expires_at > ? AND u.role = 'admin' AND u.status = 'active'
        AND u.invited_at IS NULL AND u.verified_at IS NOT NULL`),
    user: db.prepare(`SELECT ${userFields}, (SELECT count(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS sessionCount FROM users u WHERE u.id = ?`),
    byEmail: db.prepare('SELECT id FROM users WHERE email = ?'),
    insert: db.prepare(`INSERT INTO users(id,name,email,hash,created_at,invited_at) VALUES (?,?,?,'!invited',?,?) ON CONFLICT(email) DO NOTHING`),
    update: db.prepare(`UPDATE users SET name = ?, email = ?, verified_at = CASE WHEN email = ? THEN verified_at ELSE NULL END WHERE id = ?`),
    role: db.prepare('UPDATE users SET role = ? WHERE id = ?'),
    status: db.prepare('UPDATE users SET status = ? WHERE id = ?'),
    dropSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    dropLinks: db.prepare('DELETE FROM tokens WHERE user_id = ?'),
    activity: db.prepare('INSERT INTO admin_activity(occurred_at,actor_id,actor_label,action,target_id,target_label,detail) VALUES (?,?,?,?,?,?,?)'),
    recentMail: db.prepare("SELECT 1 FROM admin_activity WHERE action = 'user.email_requested' AND target_id = ? AND occurred_at > ? LIMIT 1"),
    settings: db.prepare('SELECT app_name AS name, registration_open AS registrationOpen FROM app_settings WHERE id = 1'),
    maintenance: db.prepare('SELECT enabled, message FROM app_maintenance WHERE id = 1'),
    saveMaintenance: db.prepare('UPDATE app_maintenance SET enabled = ?, message = ? WHERE id = 1'),
    moduleFlags: db.prepare('SELECT id, enabled FROM app_modules ORDER BY id'),
    saveModule: db.prepare(`INSERT INTO app_modules(id,enabled,updated_at,updated_by) VALUES (?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at, updated_by=excluded.updated_by`),
    overview: db.prepare(`SELECT count(*) AS accounts,
      count(*) FILTER (WHERE status = 'active' AND verified_at IS NOT NULL) AS verified,
      count(*) FILTER (WHERE role = 'admin' AND status = 'active' AND verified_at IS NOT NULL) AS admins,
      count(*) FILTER (WHERE status = 'active' AND invited_at IS NOT NULL) AS invited,
      count(*) FILTER (WHERE status = 'suspended') AS suspended,
      (SELECT count(*) FROM sessions WHERE expires_at > ?) AS sessions FROM users`),
  };
  const userById = (id, at) => normalizedRow(sql.user.get(at, typeof id === 'string' ? id : ''));
  function target(id, at) {
    const user = userById(id, at);
    if (!user) throw missingUser();
    return user;
  }
  function settings() {
    const row = sql.settings.get();
    return { name: row.name, registrationOpen: Boolean(row.registrationOpen) };
  }
  function maintenance() {
    const row = sql.maintenance.get();
    return { enabled: Boolean(row.enabled), message: row.message };
  }
  function record(actor, action, subject, detail, at = clock()) {
    sql.activity.run(at, actor?.id ?? null, actor?.email ?? 'Local operator', action, subject?.id ?? null, subject?.label ?? subject?.email ?? null, detail);
  }
  function guarded(sessionId, writable, fn) {
    return transaction(() => {
      const at = clock();
      const actor = sql.actor.get(sessionId ?? '', at);
      if (!actor) throw new HttpError(403, 'Administrator access required');
      return fn(actor, at);
    }, writable);
  }
  const tools = maintenanceTools(db, { target, settings, record, paginate: options => paginateQuery(db, options), searchLiteral: escapeSearch });
  const branding = brandingStore(db, clock);
  const moduleFlags = () => sql.moduleFlags.all().map(row => ({ id: row.id, enabled: Boolean(row.enabled) }));
  function forSession(sessionId) {
    const read = fn => guarded(sessionId, false, fn);
    const write = fn => guarded(sessionId, true, fn);
    return {
      ...tools({ read, write, sessionId }),
      ...branding.admin({ read, write, record }),
      overview() { return read((_, at) => sql.overview.get(at)); },
      maintenance() { return read(maintenance); },
      saveMaintenance({ enabled, message }) {
        return write((actor, at) => {
          if (typeof enabled !== 'boolean' || typeof message !== 'string' || message.length > 500 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message)) {
            throw new HttpError(422, 'Choose a maintenance state and a plain-text message of at most 500 characters.');
          }
          const next = { enabled, message: message.trim() };
          const prior = maintenance();
          if (prior.enabled === next.enabled && prior.message === next.message) return prior;
          sql.saveMaintenance.run(Number(next.enabled), next.message);
          const event = prior.enabled === next.enabled ? 'updated' : next.enabled ? 'enabled' : 'disabled';
          record(actor, `maintenance.${event}`, null, `Maintenance ${event}.`, at);
          return next;
        });
      },
      modules(registry) { return read(() => registry.view(moduleFlags()).rows); },
      setModule(registry, id, enabled) {
        return write((actor, at) => {
          const result = registry.planChange(moduleFlags(), id, enabled);
          if (result.changed) {
            sql.saveModule.run(id, Number(enabled), at, actor.id);
            record(actor, enabled ? 'module.enabled' : 'module.disabled', { id, label: result.title }, `Module ${enabled ? 'enabled' : 'disabled'}.`, at);
          }
          return result;
        });
      },
      user(id) { return read((_, at) => target(id, at)); },
      users({ search = '', status = 'all', role = 'all', sort = 'newest', page = 1 } = {}) {
        return read(() => {
          const where = [], params = [];
          const query = escapeSearch(search);
          if (query) { where.push("(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')"); params.push(query, query); }
          if (status === 'invited') where.push("u.status = 'active' AND u.invited_at IS NOT NULL");
          else if (status === 'unverified') where.push("u.status = 'active' AND u.invited_at IS NULL AND u.verified_at IS NULL");
          else if (statuses.includes(status)) { where.push('u.status = ?'); params.push(status); if (status === 'active') where.push('u.invited_at IS NULL'); }
          if (roles.includes(role)) { where.push('u.role = ?'); params.push(role); }
          const result = paginateQuery(db, { from: 'FROM users u', fields: userFields, where, params, page,
            order: Object.hasOwn(sortOrder, sort) ? sortOrder[sort] : sortOrder.newest });
          return { ...result, rows: result.rows.map(normalizedRow) };
        });
      },
      invite(values) {
        return write((actor, at) => {
          const { name, email } = profile(values);
          const id = randomUUID();
          if (!sql.insert.run(id, name, email, at, at).changes) throw fault('That email address is already in use.', 'email');
          const user = target(id, at);
          record(actor, 'user.invited', user, 'Created a pending invitation.', at);
          return user;
        });
      },
      updateUser(id, values) {
        return write((actor, at) => {
          const user = target(id, at);
          if (user.role === 'admin') throw fault('Administrators update their own profile in Settings.');
          if (user.status === 'archived') throw fault('Restore this account before editing it.');
          if (values.baseline && (values.baseline.name !== user.name || values.baseline.email !== user.email)) {
            throw new HttpError(409, 'This account changed while you were editing it. Reload before saving.');
          }
          const { name, email } = profile(values);
          const duplicate = sql.byEmail.get(email);
          if (duplicate && duplicate.id !== id) throw fault('That email address is already in use.', 'email');
          if (name === user.name && email === user.email) return user;
          sql.update.run(name, email, email, id);
          if (email !== user.email) { sql.dropSessions.run(id); sql.dropLinks.run(id); }
          const updated = target(id, at);
          record(actor, 'user.updated', updated, email === user.email ? 'Updated the display name.' : 'Updated the email address and invalidated existing sessions and links.', at);
          return updated;
        });
      },
      setRole(id, role) {
        return write((actor, at) => {
          if (!roles.includes(role)) throw fault('Pick a supported role.', 'role');
          const user = target(id, at);
          if (actor.id === id) throw fault('You cannot change your own role.');
          if (role === 'admin' && (user.status !== 'active' || user.invited || user.emailVerifiedAt == null)) {
            throw fault('Only active accounts with a verified email can become administrators.', 'role');
          }
          if (role === user.role) return user;
          sql.role.run(role, id); sql.dropSessions.run(id); sql.dropLinks.run(id);
          const updated = target(id, at);
          record(actor, 'user.role_changed', updated, `Changed from ${user.role} to ${role}; signed out existing sessions.`, at);
          return updated;
        });
      },
      setStatus(id, status) {
        return write((actor, at) => {
          const user = target(id, at);
          if (user.role === 'admin') throw fault('Administrator accounts cannot be suspended or archived.');
          const next = { active: ['suspended', 'archived'], suspended: ['active', 'archived'], archived: ['suspended'] }[user.status];
          if (!next?.includes(status)) throw fault('This account cannot move directly to that status.');
          sql.status.run(status, id);
          if (status !== 'active') { sql.dropSessions.run(id); sql.dropLinks.run(id); }
          const updated = target(id, at);
          record(actor, 'user.status_changed', updated, `Changed from ${user.status} to ${status}.`, at);
          return updated;
        });
      },
      requestUserEmail(id) {
        return write((actor, at) => {
          const user = target(id, at);
          if (user.status !== 'active' || (!user.invited && user.emailVerifiedAt != null)) throw fault('This account does not need a verification or invitation email.');
          if (sql.recentMail.get(id, at - 60_000)) throw fault('Wait a minute before requesting another email.');
          record(actor, 'user.email_requested', user, user.invited ? 'Requested another invitation.' : 'Requested email verification.', at);
          return user;
        });
      },
    };
  }
  return { forSession, record, settings, moduleFlags, maintenance, branding: branding.summary,
    brandPalette: branding.readPalette, brandAsset: branding.readAsset };
}
