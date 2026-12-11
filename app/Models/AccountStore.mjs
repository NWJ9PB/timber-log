import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../database/migrations/index.mjs';
import { normalizeEmail, opaqueToken, validToken } from '../Services/Credentials.mjs';
import { appModuleCatalog } from '../../modules/index.mjs';
import { addModuleFields } from '../Services/ModuleCatalog.mjs';
import { HttpError } from '../../packages/wire-node/src/index.mjs';

const idFor = token => createHash('sha256').update(token).digest('hex');
const hour = 3600 * 1000;
const userFields = 'id, name, email, theme, role, status, invited_at AS invitedAt, verified_at AS verifiedAt, created_at AS createdAt';

export function openAccounts({ filename = ':memory:', now = Date.now, sessionTtl = 12 * hour, rememberTtl = 30 * 24 * hour,
  moduleCatalog = appModuleCatalog, migrateSchema = true } = {}) {
  if (!migrateSchema && (filename === ':memory:' || !existsSync(filename))) throw new Error('A linked worker requires the main instance’s existing database');
  const db = new DatabaseSync(filename);

  const transaction = (work, writable = true) => {
    db.exec(writable ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try { const result = work(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    if (migrateSchema) {
      if (filename !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
      migrate(db, transaction, moduleCatalog);
    }
  }
  catch (error) { db.close(); throw error; }

  let sql;
  try { sql = {
    register: db.prepare('INSERT INTO users(id, name, email, hash, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING'),
    byId: db.prepare(`SELECT ${userFields}, hash FROM users WHERE id = ?`),
    byEmail: db.prepare(`SELECT ${userFields}, hash FROM users WHERE email = ?`),
    start: db.prepare("INSERT INTO sessions(id, public_id, user_id, created_at, expires_at, remember) SELECT ?, lower(hex(randomblob(16))), id, ?, ?, ? FROM users WHERE id = ? AND status = 'active' AND invited_at IS NULL AND (? IS NULL OR hash = ?)"),
    session: db.prepare(`SELECT s.id AS sessionId, s.created_at AS signedInAt, s.expires_at AS expiresAt, s.remember, u.id, u.name, u.email, u.theme, u.role,
      u.status, u.invited_at AS invitedAt, u.verified_at AS verifiedAt, u.created_at AS createdAt FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at > ? AND u.status = 'active' AND u.invited_at IS NULL`),
    end: db.prepare('DELETE FROM sessions WHERE id = ?'),
    sessionsFor: db.prepare('SELECT id, created_at AS createdAt, expires_at AS expiresAt, remember FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 50'),
    sessionCount: db.prepare('SELECT count(*) AS value FROM sessions WHERE user_id = ? AND expires_at > ?'),
    active: db.prepare('SELECT 1 FROM sessions WHERE id = ? AND user_id = ? AND expires_at > ?'),
    revoke: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    revokeOthers: db.prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ? AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND user_id = ? AND expires_at > ?)'),
    expireSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    updateProfile: db.prepare('UPDATE users SET name = coalesce(?, name), theme = coalesce(?, theme) WHERE id = ? AND verified_at IS NOT NULL AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND user_id = users.id AND expires_at > ?)'),
    changeEmail: db.prepare('UPDATE users SET email = ?, verified_at = NULL WHERE id = ? AND hash = ?'),
    clearAllTokens: db.prepare('DELETE FROM tokens WHERE user_id = ?'),
    issue: db.prepare('INSERT INTO tokens(id, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)'),
    token: db.prepare("SELECT t.user_id AS userId FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.id = ? AND t.purpose = ? AND t.expires_at > ? AND u.status = 'active'"),
    expireTokens: db.prepare('DELETE FROM tokens WHERE expires_at <= ?'),
    capTokens: db.prepare('DELETE FROM tokens WHERE user_id = ? AND purpose = ? AND rowid NOT IN (SELECT rowid FROM tokens WHERE user_id = ? AND purpose = ? ORDER BY rowid DESC LIMIT 5)'),
    clearTokens: db.prepare('DELETE FROM tokens WHERE user_id = ? AND purpose = ?'),
    verify: db.prepare('UPDATE users SET verified_at = ? WHERE id = ? AND verified_at IS NULL'),
    reset: db.prepare('UPDATE users SET hash = ?, verified_at = CASE WHEN invited_at IS NOT NULL THEN coalesce(verified_at, ?) ELSE verified_at END, invited_at = NULL WHERE id = ?'),
    change: db.prepare('UPDATE users SET hash = ? WHERE id = ? AND hash = ?'),
    delete: db.prepare('DELETE FROM users WHERE id = ? AND hash = ?'),
    grantAdmin: db.prepare("UPDATE users SET role = 'admin' WHERE id = ? AND email = ? COLLATE BINARY AND status = 'active' AND invited_at IS NULL RETURNING email, role, verified_at IS NOT NULL AS verified"),
    otherAdmin: db.prepare("SELECT 1 FROM users WHERE id <> ? AND role = 'admin' AND status = 'active' AND invited_at IS NULL AND verified_at IS NOT NULL LIMIT 1"),

  }; } catch (error) { db.close(); throw error; }
  let closed = false;
  const publicUser = row => { if (!row) return null; const { hash, ...user } = row; return user; };
  const tokenRow = (token, purpose) => validToken(token) ? sql.token.get(idFor(token), purpose, now()) ?? null : null;

  function startSession(userId, { expectedHash = null, remember = false } = {}) {
    const token = opaqueToken(), time = now();
    const ttl = remember ? rememberTtl : sessionTtl;
    const maxAge = Math.ceil(ttl / 1000);
    sql.expireSessions.run(time);
    const created = sql.start.run(idFor(token), time, time + ttl, remember ? 1 : 0, userId, expectedHash, expectedHash);
    return created.changes ? { token, maxAge, remember } : null;
  }
  function session(token) {
    if (!validToken(token)) return null;
    const row = sql.session.get(idFor(token), now());
    if (!row) return null;
    const { sessionId, signedInAt, expiresAt, remember, ...user } = row;
    return { id: sessionId, signedInAt, expiresAt, remember: Boolean(remember), user };
  }
  function revokeAfterPassword(userId) {
    sql.clearTokens.run(userId, 'reset');
    sql.revoke.run(userId);
  }
  function requireOtherAdmin(user) {
    if (user?.role === 'admin' && user.verifiedAt != null && !sql.otherAdmin.get(user.id)) {
      throw new HttpError(409, 'Assign another verified administrator before changing or deleting this account.');
    }
  }

  let data;
  try {
    data = moduleCatalog.build('models', { db, now, transaction, startSession });
    if (!data.admin) throw new Error('The Administration data provider is required');
    // A password reset must still revoke credentials while their feature is disabled.
    const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
    for (const [key, name] of [['passkeys', 'auth_passkeys'], ['apiTokens', 'api_tokens']]) {
      if (typeof data[key]?.clearUser !== 'function' && table.get(name)) throw new Error(`Keep the ${key} provider installed for this database; disable its feature instead.`);
    }
  } catch (error) { db.close(); throw error; }
  const { admin, passkeys, apiTokens } = data;
  const accounts = {
    close() { if (!closed) { db.close(); closed = true; } },
    setupAdministrator({ name, email, hash }) {
      return transaction(() => {
        if (db.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").get()) throw new HttpError(409, 'An administrator already exists');
        const id = randomUUID();
        if (!sql.register.run(id, name, email, hash, now()).changes) throw new HttpError(409, 'An account already uses that email; use admin:grant instead');
        const created = sql.grantAdmin.get(id, email);
        if (!created) throw new Error('The first administrator could not be assigned');
        admin.record(null, 'user.role_changed', { id, email }, 'First administrator created by the local installer.');
        return publicUser(sql.byId.get(id));
      });
    },
    register({ name, email, hash }) {
      return transaction(() => {
        if (!admin.settings().registrationOpen) throw new HttpError(403, 'Public registration is closed. Ask an administrator for an invitation.');
        const id = randomUUID();
        const result = sql.register.run(id, name, normalizeEmail(email), hash, now());
        return result.changes ? publicUser(sql.byId.get(id)) : null;
      });
    },
    byId(id) { return sql.byId.get(id) ?? null; },
    byEmail(email) { return sql.byEmail.get(normalizeEmail(email)) ?? null; },
    grantAdmin(id, email) {
      return transaction(() => {
        const previous = sql.byId.get(id);
        const row = sql.grantAdmin.get(id, email);
        if (row && previous?.role !== 'admin') admin.record(null, 'user.role_changed', { id, email }, 'Administrator role granted by the local operator.');
        return row ? { email: row.email, role: row.role, verified: Boolean(row.verified) } : null;
      });
    },
    startSession,
    session,
    logout(token) { if (validToken(token)) sql.end.run(idFor(token)); },
    listSessions(userId) { return sql.sessionsFor.all(userId, now()); },
    countSessions(userId) { return sql.sessionCount.get(userId, now()).value; },
    revokeOthers(userId, sessionId) { return sql.revokeOthers.run(userId, sessionId, sessionId, userId, now()).changes; },
    updateProfile(userId, sessionId, { name = null, theme = null }) { return Boolean(sql.updateProfile.run(name, theme, userId, sessionId, now()).changes); },
    changeEmail(userId, sessionId, expectedHash, email) {
      return transaction(() => {
        if (sessionId && !sql.active.get(sessionId, userId, now())) return null;
        const current = sql.byId.get(userId);
        if (!current || current.hash !== expectedHash) return null;
        if (current.email === email) return { user: publicUser(current), changed: false };
        requireOtherAdmin(current);
        if (sql.byEmail.get(email)) return { duplicate: true };
        if (!sql.changeEmail.run(email, userId, expectedHash).changes) return null;
        sql.clearAllTokens.run(userId);
        if (sessionId) sql.revokeOthers.run(userId, sessionId, sessionId, userId, now());
        return { user: publicUser(sql.byId.get(userId)), changed: true };
      });
    },
    issueToken(userId, purpose, ttl = purpose === 'verify' ? 24 * hour : hour, expectedEmail) {
      if (!['verify', 'reset'].includes(purpose) || !Number.isSafeInteger(ttl) || ttl <= 0) throw new TypeError('Invalid token lifetime or purpose');
      const token = opaqueToken();
      return transaction(() => {
        const owner = sql.byId.get(userId);
        if (!owner || owner.status !== 'active' || (expectedEmail != null && owner.email !== expectedEmail)) return null;
        const time = now();
        sql.expireTokens.run(time);
        sql.issue.run(idFor(token), userId, purpose, time + ttl);
        sql.capTokens.run(userId, purpose, userId, purpose);
        return token;
      });
    },
    tokenUser(token, purpose) { return tokenRow(token, purpose)?.userId ?? null; },
    verifyEmail(token, userId, sessionId = null) {
      return transaction(() => {
        if (tokenRow(token, 'verify')?.userId !== userId || (sessionId && !sql.active.get(sessionId, userId, now()))) return false;
        const result = sql.verify.run(now(), userId);
        sql.clearTokens.run(userId, 'verify');
        return Boolean(result.changes);
      });
    },
    resetPassword(token, newHash) {
      return transaction(() => {
        const row = tokenRow(token, 'reset');
        if (!row) return false;
        sql.reset.run(newHash, now(), row.userId);
        passkeys?.clearUser(row.userId);
        apiTokens?.clearUser(row.userId);
        revokeAfterPassword(row.userId);
        return true;
      });
    },
    changePassword(userId, sessionId, expected, newHash, remember) {
      return transaction(() => {
        if (!sql.active.get(sessionId, userId, now()) || !sql.change.run(newHash, userId, expected).changes) return null;
        revokeAfterPassword(userId);
        return startSession(userId, { expectedHash: newHash, remember });
      });
    },
    deleteAccount(userId, sessionId, expectedHash) {
      return transaction(() => {
        if (!sql.active.get(sessionId, userId, now())) return false;
        requireOtherAdmin(sql.byId.get(userId));
        return Boolean(sql.delete.run(userId, expectedHash).changes);
      });
    },
  };
  try { return addModuleFields(accounts, data, 'models'); }
  catch (error) { accounts.close(); throw error; }
}
