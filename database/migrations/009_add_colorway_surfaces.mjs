export function up(db) {
  // NULL keeps legacy base-only colorways and published revisions unchanged.
  for (const table of ['app_colorways', 'app_brand_publications']) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some(column => column.name === 'surfaces')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN surfaces TEXT CHECK(surfaces IS NULL OR json_valid(surfaces))`);
    }
  }
}
