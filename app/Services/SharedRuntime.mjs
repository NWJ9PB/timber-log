import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { HttpError, data, id } from '../../packages/wire-node/src/protocol.mjs';

const minute = 60_000;
const fileBudget = 32 * 1024 * 1024;
const mac = (key, value) => createHmac('sha256', key).update(value).digest();

export function createSharedRuntime({ database, secret, clock = Date.now }) {
  if (database === ':memory:') throw new Error('Shard mode requires a shared on-disk database');
  const db = new DatabaseSync(database);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'wal') {
    db.close();
    throw new Error('Shard mode requires SQLite WAL mode on a local filesystem');
  }
  const prepare = sql => db.prepare(sql);
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const scopeKey = mac(secret, 'wire/component-settings');
  const rateKey = mac(secret, 'wire/rate-windows');
  const inboxKey = mac(secret, 'wire/preview-inboxes');
  const encryptionKey = mac(secret, 'wire/preview-mail-encryption');
  const hash = (key, value) => mac(key, value).toString('hex');

  const settingsRead = prepare('SELECT payload FROM wire_component_settings WHERE scope = ? AND setting = ? AND expires_at > ?');
  const settingsWrite = prepare(`INSERT INTO wire_component_settings(scope, setting, payload, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(scope, setting) DO UPDATE SET payload=excluded.payload, expires_at=excluded.expires_at`);
  const settingsPurge = prepare('DELETE FROM wire_component_settings WHERE expires_at <= ?');
  const settingsTrim = prepare(`DELETE FROM wire_component_settings WHERE rowid IN (
    SELECT rowid FROM wire_component_settings ORDER BY expires_at DESC, rowid DESC LIMIT -1 OFFSET 2048)`);
  const settingsDelete = prepare('DELETE FROM wire_component_settings WHERE scope = ?');
  const sessionStore = {
    get(scope, key) {
      const row = settingsRead.get(hash(scopeKey, scope), key, clock());
      return row ? data(JSON.parse(row.payload)) : undefined;
    },
    set(scope, key, value) {
      const payload = JSON.stringify(data(value));
      if (Buffer.byteLength(payload) > 128 * 1024) throw new HttpError(413, 'Component setting too large');
      tx(() => {
        const now = clock(); settingsPurge.run(now);
        settingsWrite.run(hash(scopeKey, scope), key, payload, now + 24 * 60 * minute);
        settingsTrim.run();
      });
    },
    delete(scope) { settingsDelete.run(hash(scopeKey, scope)); },
  };

  const filePurge = prepare('DELETE FROM wire_temporary_files WHERE expires_at <= ?');
  const fileBudgetQuery = prepare('SELECT count(*) AS files, coalesce(sum(length(content)), 0) AS bytes FROM wire_temporary_files');
  const fileInsert = prepare('INSERT INTO wire_temporary_files(id, meta, content, expires_at) VALUES (?, ?, ?, ?)');
  const fileRead = prepare('SELECT meta, content, expires_at AS expires FROM wire_temporary_files WHERE id = ? AND expires_at > ?');
  const fileDelete = prepare('DELETE FROM wire_temporary_files WHERE id = ?');
  function getFile(key) {
    const row = fileRead.get(key, clock());
    if (row) return { ...JSON.parse(row.meta), bytes: Buffer.from(row.content), expires: row.expires };
  }
  const fileStore = {
    put({ bytes, ...meta }) {
      if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected temporary file bytes');
      return tx(() => {
        const now = clock(); filePurge.run(now);
        const current = fileBudgetQuery.get();
        if (current.files >= 256 || current.bytes + bytes.length > fileBudget) throw new HttpError(507, 'Temporary file capacity reached');
        const key = id(); fileInsert.run(key, JSON.stringify(data(meta)), bytes, now + 20 * minute);
        return key;
      });
    },
    get: getFile,
    take(key, accepts) {
      return tx(() => {
        const entry = getFile(key);
        if (!entry || !accepts(entry)) return;
        fileDelete.run(key); return entry;
      });
    },
    delete(key) { fileDelete.run(key); },
  };

  const ratePurge = prepare('DELETE FROM wire_rate_windows WHERE expires_at <= ?');
  const rateCount = prepare('SELECT count(*) AS count FROM wire_rate_windows');
  const rateRead = prepare('SELECT attempts, expires_at AS expires FROM wire_rate_windows WHERE bucket = ?');
  const rateWrite = prepare(`INSERT INTO wire_rate_windows(bucket, attempts, expires_at) VALUES (?, 1, ?)
    ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1`);
  const rateDelete = prepare('DELETE FROM wire_rate_windows WHERE bucket = ?');
  const rate = {
    consume(_req, response, buckets) {
      const retry = tx(() => {
        const now = clock(); ratePurge.run(now);
        const fresh = [];
        for (const [value, limit] of buckets) {
          const key = hash(rateKey, value);
          const entry = rateRead.get(key);
          if (entry && entry.attempts >= limit) return Math.max(1, Math.ceil((entry.expires - now) / 1000));
          if (!entry) fresh.push(key);
        }
        if (fresh.length && rateCount.get().count + fresh.length > 4096) return 60;
        for (const [value] of buckets) rateWrite.run(hash(rateKey, value), now + 15 * minute);
        return 0;
      });
      if (retry) {
        response.setHeader('Retry-After', String(retry));
        throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
      }
    },
    clear(key) { rateDelete.run(hash(rateKey, key)); },
  };

  const mailPurge = prepare('DELETE FROM wire_preview_mail WHERE expires_at <= ?');
  const mailInsert = prepare('INSERT INTO wire_preview_mail(inbox, encrypted, expires_at) VALUES (?, ?, ?)');
  const mailRead = prepare('SELECT encrypted FROM wire_preview_mail WHERE inbox = ? AND expires_at > ? ORDER BY id DESC LIMIT 8');
  const mailTrimInbox = prepare(`DELETE FROM wire_preview_mail WHERE id IN (
    SELECT id FROM wire_preview_mail WHERE inbox = ? ORDER BY id DESC LIMIT -1 OFFSET 8)`);
  const mailTrim = prepare('DELETE FROM wire_preview_mail WHERE id IN (SELECT id FROM wire_preview_mail ORDER BY id DESC LIMIT -1 OFFSET 1024)');
  const inbox = {
    add(nonce, message) {
      const scope = hash(inboxKey, nonce);
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
      cipher.setAAD(Buffer.from(scope));
      const encrypted = Buffer.concat([iv, cipher.update(JSON.stringify(message)), cipher.final(), cipher.getAuthTag()]);
      tx(() => { mailPurge.run(clock()); mailInsert.run(scope, encrypted, message.expiresAt); mailTrimInbox.run(scope); mailTrim.run(); });
    },
    list(nonce) {
      if (!nonce) return [];
      const scope = hash(inboxKey, nonce);
      return mailRead.all(scope, clock()).flatMap(({ encrypted }) => {
        try {
          const bytes = Buffer.from(encrypted);
          const decipher = createDecipheriv('aes-256-gcm', encryptionKey, bytes.subarray(0, 12));
          decipher.setAAD(Buffer.from(scope)); decipher.setAuthTag(bytes.subarray(-16));
          return [JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString())];
        } catch { return []; }
      });
    },
  };
  let closed = false;
  return { sessionStore, fileStore, rate, inbox, close() { if (!closed) { closed = true; db.close(); } } };
}
