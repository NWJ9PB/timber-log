import { colorwayPresets } from '../../app/Services/BrandingColors.mjs';

export function up(db) {
  const columns = db.prepare('PRAGMA table_info(app_brand_publications)').all();
  if (!columns.some(column => column.name === 'colorway_id')) {
    // Earlier publications used the standard surfaces even if their base color was custom.
    db.exec("ALTER TABLE app_brand_publications ADD COLUMN colorway_id TEXT NOT NULL DEFAULT 'default'");
  }
  const byId = db.prepare('SELECT 1 FROM app_colorways WHERE id = ?');
  const byName = db.prepare('SELECT 1 FROM app_colorways WHERE name = ?');
  const insert = db.prepare('INSERT INTO app_colorways(id,name,base_color) VALUES (?,?,?)');
  for (const [id, preset] of Object.entries(colorwayPresets)) {
    if (byId.get(id)) continue;
    let name = preset.name;
    for (let suffix = 1; byName.get(name); suffix++) {
      name = `${preset.name} (built-in${suffix === 1 ? '' : ` ${suffix}`})`;
    }
    insert.run(id, name, preset.base);
  }
}
