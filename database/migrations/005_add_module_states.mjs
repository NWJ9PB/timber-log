export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_modules (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      updated_at INTEGER NOT NULL,
      updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
    ) STRICT;
  `);
}
