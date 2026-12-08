import { defaultBaseColor } from '../../app/Services/BrandingColors.mjs';

export function up(db) {
  const assetColumns = db.prepare('PRAGMA table_info(app_brand_assets)').all();
  const legacyAssets = assetColumns.length > 0 && !assetColumns.some(column => column.name === 'first_revision');
  if (legacyAssets) db.exec('ALTER TABLE app_brand_assets RENAME TO app_brand_assets_legacy');
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_colorways (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(name) BETWEEN 1 AND 60),
      base_color TEXT NOT NULL CHECK(length(base_color) = 7)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS app_branding (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      sidebar_style TEXT NOT NULL CHECK(sidebar_style IN ('icon','banner')),
      colorway_id TEXT NOT NULL REFERENCES app_colorways(id) ON DELETE RESTRICT,
      revision INTEGER NOT NULL CHECK(revision BETWEEN 0 AND 9007199254740991)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS app_brand_publications (
      revision INTEGER PRIMARY KEY CHECK(revision BETWEEN 0 AND 9007199254740991),
      base_color TEXT NOT NULL CHECK(length(base_color) = 7),
      retired_at INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS app_brand_assets (
      slot TEXT NOT NULL CHECK(slot IN ('icon','favicon','favicon32','touch','auth-banner','sidebar-banner')),
      first_revision INTEGER NOT NULL CHECK(first_revision >= 0),
      until_revision INTEGER CHECK(until_revision > first_revision),
      mime TEXT NOT NULL CHECK(mime IN ('image/png','image/webp','image/x-icon')),
      content BLOB NOT NULL CHECK(length(content) BETWEEN 1 AND 2097152),
      PRIMARY KEY(slot, first_revision)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS app_brand_assets_current_slot ON app_brand_assets(slot) WHERE until_revision IS NULL;
  `);
  db.prepare('INSERT OR IGNORE INTO app_colorways(id,name,base_color) VALUES (?,?,?)').run('default', 'Default', defaultBaseColor);
  db.exec(`
    INSERT OR IGNORE INTO app_branding(id,sidebar_style,colorway_id,revision) VALUES (1,'icon','default',0);
    INSERT INTO app_brand_publications(revision,base_color)
      SELECT b.revision,c.base_color FROM app_branding b JOIN app_colorways c ON c.id = b.colorway_id WHERE b.id = 1
      ON CONFLICT(revision) DO NOTHING;
  `);
  if (legacyAssets) db.exec(`
    INSERT INTO app_brand_assets(slot,first_revision,mime,content)
      SELECT a.slot,b.revision,a.mime,a.content FROM app_brand_assets_legacy a CROSS JOIN app_branding b WHERE b.id = 1;
    DROP TABLE app_brand_assets_legacy;
  `);
}
