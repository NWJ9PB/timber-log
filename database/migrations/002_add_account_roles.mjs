const roleColumn = "role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin'))";

export function up(db) {
  const columns = db.prepare('PRAGMA table_info(users)').all();
  if (!columns.some(column => column.name === 'role')) db.exec(`ALTER TABLE users ADD COLUMN ${roleColumn}`);
}
