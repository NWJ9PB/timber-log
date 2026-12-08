export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wire_component_settings (
      scope TEXT NOT NULL, setting TEXT NOT NULL, payload TEXT NOT NULL, expires_at INTEGER NOT NULL,
      PRIMARY KEY(scope, setting)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS wire_settings_expiry ON wire_component_settings(expires_at);
    CREATE TABLE IF NOT EXISTS wire_temporary_files (
      id TEXT PRIMARY KEY, meta TEXT NOT NULL, content BLOB NOT NULL, expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS wire_files_expiry ON wire_temporary_files(expires_at);
    CREATE TABLE IF NOT EXISTS wire_rate_windows (
      bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS wire_rate_expiry ON wire_rate_windows(expires_at);
    CREATE TABLE IF NOT EXISTS wire_preview_mail (
      id INTEGER PRIMARY KEY, inbox TEXT NOT NULL, encrypted BLOB NOT NULL, expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS wire_mail_inbox ON wire_preview_mail(inbox, id DESC);
    CREATE INDEX IF NOT EXISTS wire_mail_expiry ON wire_preview_mail(expires_at);
  `);
}
