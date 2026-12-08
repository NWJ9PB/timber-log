export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_maintenance (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      message TEXT NOT NULL CHECK(length(message) <= 500)
    ) STRICT;
    INSERT OR IGNORE INTO app_maintenance(id, enabled, message) VALUES (1, 0, '');
  `);
}
