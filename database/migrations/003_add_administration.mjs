import { defaultWorkspaceName } from '../../config/workspace.mjs';

export function up(db) {
  const users = db.prepare('PRAGMA table_info(users)').all().map(row => row.name);
  if (!users.includes('status')) db.exec("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','archived'))");
  if (!users.includes('invited_at')) db.exec('ALTER TABLE users ADD COLUMN invited_at INTEGER');
  const sessions = db.prepare('PRAGMA table_info(sessions)').all().map(row => row.name);
  if (!sessions.includes('public_id')) db.exec('ALTER TABLE sessions ADD COLUMN public_id TEXT');
  db.exec('UPDATE sessions SET public_id = lower(hex(randomblob(16))) WHERE public_id IS NULL');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS session_public_id ON sessions(public_id);
    CREATE TABLE IF NOT EXISTS app_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1), app_name TEXT NOT NULL,
      registration_open INTEGER NOT NULL CHECK(registration_open IN (0,1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS admin_activity (
      id INTEGER PRIMARY KEY, occurred_at INTEGER NOT NULL, actor_id TEXT,
      actor_label TEXT NOT NULL, action TEXT NOT NULL, target_id TEXT, target_label TEXT, detail TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS admin_activity_action ON admin_activity(action, id DESC);`);
  db.prepare('INSERT OR IGNORE INTO app_settings(id, app_name, registration_open) VALUES (1, ?, 1)').run(defaultWorkspaceName);
}
