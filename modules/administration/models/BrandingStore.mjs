import { randomUUID } from 'node:crypto';
import { HttpError } from '../../../packages/wire-node/src/index.mjs';
import { brandAssets, brandVariants } from '../../../app/Services/BrandingAssets.mjs';
import { brandPalette, colorwayPresets, colorwaySurfaces, getColorwayPreset, normalizeBaseColor } from '../services/BrandingColors.mjs';

const maxAssetBytes = 2 * 1024 * 1024;
const graceMs = 2 * 60 * 1000;
const maxPriorRevisions = 16;
const maxColorways = 32 + Object.keys(colorwayPresets).length;
const standardSurfaces = JSON.stringify(colorwaySurfaces());
const unpack = row => ({ ...row, surfaces: JSON.parse(row.surfaces) });
function packSurfaces(base, surfaces) {
  if (surfaces == null) return null;
  const json = JSON.stringify(colorwaySurfaces(brandPalette(base, null, surfaces)));
  return json === standardSurfaces ? null : json;
}
const imageLabels = { icon: 'Workspace icon and favicons', 'auth-banner': 'Sign-in banner', 'sidebar-banner': 'Sidebar banner' };
function variantsFor(kind) {
  if (!Object.hasOwn(brandVariants, kind)) throw new HttpError(422, 'Unknown branding image');
  return brandVariants[kind];
}

export function brandingStore(db, clock) {
  // Resolve the requested (or current) publication within the asset or palette query.
  const publication = `WITH publication AS (
    SELECT revision, base_color, colorway_id, surfaces FROM app_brand_publications
    WHERE revision = coalesce(?, (SELECT revision FROM app_branding WHERE id = 1))
      AND (retired_at IS NULL OR retired_at > ?)
  )`;
  const sql = {
    summary: db.prepare(`SELECT b.sidebar_style AS sidebarStyle, b.revision, c.id AS colorwayId, c.name AS colorwayName, p.base_color AS baseColor, p.surfaces,
      EXISTS(SELECT 1 FROM app_brand_assets WHERE slot = 'icon' AND until_revision IS NULL) AS hasIcon,
      EXISTS(SELECT 1 FROM app_brand_assets WHERE slot = 'auth-banner' AND until_revision IS NULL) AS hasAuthBanner,
      EXISTS(SELECT 1 FROM app_brand_assets WHERE slot = 'sidebar-banner' AND until_revision IS NULL) AS hasSidebarBanner
      FROM app_branding b JOIN app_colorways c ON c.id = b.colorway_id
      JOIN app_brand_publications p ON p.revision = b.revision WHERE b.id = 1`),
    palette: db.prepare(`${publication} SELECT base_color AS base, colorway_id AS colorwayId, surfaces FROM publication`),
    asset: db.prepare(`${publication}
      SELECT a.mime AS type, a.content AS bytes FROM publication p JOIN app_brand_assets a
      ON a.slot = ? AND a.first_revision <= p.revision AND (a.until_revision IS NULL OR a.until_revision > p.revision)
      ORDER BY a.first_revision DESC LIMIT 1`),
    insertAsset: db.prepare('INSERT INTO app_brand_assets(slot,first_revision,mime,content) VALUES (?,?,?,?)'),
    retireAsset: db.prepare('UPDATE app_brand_assets SET until_revision = ? WHERE slot = ? AND until_revision IS NULL'),
    sidebar: db.prepare('UPDATE app_branding SET sidebar_style = ? WHERE id = 1'),
    bump: db.prepare('UPDATE app_branding SET revision=revision+1 WHERE id = 1 RETURNING revision'),
    retirePublication: db.prepare('UPDATE app_brand_publications SET retired_at = ? WHERE revision = ?'),
    publish: db.prepare(`INSERT INTO app_brand_publications(revision,base_color,colorway_id,surfaces)
      SELECT b.revision,c.base_color,c.id,c.surfaces FROM app_branding b JOIN app_colorways c ON c.id = b.colorway_id WHERE b.id = 1`),
    prunePublications: db.prepare('DELETE FROM app_brand_publications WHERE retired_at IS NOT NULL AND (revision < ? OR retired_at <= ?)'),
    pruneAssets: db.prepare('DELETE FROM app_brand_assets WHERE until_revision <= (SELECT min(revision) FROM app_brand_publications)'),
    colorways: db.prepare("SELECT id,name,base_color AS base,surfaces FROM app_colorways ORDER BY (id = 'default') DESC,name COLLATE NOCASE,id"),
    colorway: db.prepare('SELECT id,name,base_color AS base FROM app_colorways WHERE id = ?'),
    byName: db.prepare('SELECT id FROM app_colorways WHERE name COLLATE NOCASE = ?'),
    count: db.prepare('SELECT count(*) AS total FROM app_colorways'),
    insertColorway: db.prepare('INSERT INTO app_colorways(id,name,base_color,surfaces) VALUES (?,?,?,?)'),
    updateColorway: db.prepare('UPDATE app_colorways SET base_color = ?, surfaces = ? WHERE id = ?'),
    activate: db.prepare('UPDATE app_branding SET colorway_id = ? WHERE id = 1'),
    removeColorway: db.prepare('DELETE FROM app_colorways WHERE id = ?'),
  };
  function summary() {
    const state = unpack(sql.summary.get());
    return { ...state, hasIcon: Boolean(state.hasIcon), hasAuthBanner: Boolean(state.hasAuthBanner), hasSidebarBanner: Boolean(state.hasSidebarBanner) };
  }
  function readPalette(revision = null) {
    const row = sql.palette.get(revision, clock() - graceMs);
    return row ? unpack(row) : null;
  }
  function readAsset(slot, revision = null) {
    if (!Object.hasOwn(brandAssets, slot)) return null;
    const item = sql.asset.get(revision, clock() - graceMs, slot);
    return item ? { type: item.type, bytes: Buffer.from(item.bytes) } : null;
  }
  function colorway(id) {
    const item = typeof id === 'string' ? sql.colorway.get(id) : undefined;
    if (!item) throw new HttpError(404, 'Colorway not found');
    return item;
  }
  function admin({ read, write, record }) {
    function finish(actor, at, action, label, detail, writeAssets) {
      const { revision } = sql.bump.get();
      writeAssets?.(revision);
      sql.retirePublication.run(at, revision - 1);
      sql.publish.run();
      sql.prunePublications.run(revision - maxPriorRevisions, at - graceMs);
      sql.pruneAssets.run();
      record(actor, action, { label }, detail, at);
      return summary();
    }
    function saveColorway(id, value, surfaces) {
      return write((actor, at) => {
        const current = summary();
        if (id !== current.colorwayId) throw new HttpError(409, 'The active colorway changed. Refresh this page and try again.');
        if (surfaces !== undefined && (id === 'default' || getColorwayPreset(id))) {
          throw new HttpError(422, 'To change preset surfaces, create a custom colorway.');
        }
        const base = normalizeBaseColor(value);
        sql.updateColorway.run(base, packSurfaces(base, surfaces === undefined ? current.surfaces : surfaces), id);
        return finish(actor, at, 'branding.colorway_updated', current.colorwayName,
          surfaces === undefined ? 'Updated the accent color.' : 'Updated the accent and surface colors.');
      });
    }
    return {
      brandingPanel() { return read(() => ({ ...summary(), colorways: sql.colorways.all().map(unpack) })); },
      saveSidebarStyle(style) {
        return write((actor, at) => {
          if (!['icon', 'banner'].includes(style)) throw new HttpError(422, 'Choose a sidebar layout.');
          sql.sidebar.run(style);
          return finish(actor, at, 'branding.sidebar_updated', 'Sidebar', 'Updated the sidebar layout.');
        });
      },
      saveBrandImage(kind, assets) {
        return write((actor, at) => {
          const expected = variantsFor(kind);
          if (!Array.isArray(assets) || assets.length !== expected.length || !expected.every(slot => assets.some(asset => asset.slot === slot))) {
            throw new HttpError(422, 'The converted image is incomplete.');
          }
          for (const { slot, type, bytes } of assets) {
            if (brandAssets[slot]?.type !== type || !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maxAssetBytes) {
              throw new HttpError(422, 'The converted image is too large or invalid.');
            }
          }
          return finish(actor, at, 'branding.image_updated', imageLabels[kind], 'Saved converted branding assets.', revision => {
            for (const { slot, type, bytes } of assets) {
              sql.retireAsset.run(revision, slot);
              sql.insertAsset.run(slot, revision, type, bytes);
            }
          });
        });
      },
      removeBrandImage(kind) {
        return write((actor, at) => {
          const slots = variantsFor(kind);
          return finish(actor, at, 'branding.image_removed', imageLabels[kind], 'Restored the default image behavior.', revision => {
            for (const slot of slots) sql.retireAsset.run(revision, slot);
          });
        });
      },
      saveColorway,
      saveBaseColor(id, value) { return saveColorway(id, value); },
      addColorway(name, value, surfaces) {
        return write((actor, at) => {
          if (typeof name !== 'string' || !name.trim() || name.trim().length > 60 || /[\u0000-\u001f\u007f]/.test(name)) {
            throw new HttpError(422, 'Enter a colorway name of at most 60 characters.');
          }
          name = name.trim();
          const base = normalizeBaseColor(value);
          if (sql.byName.get(name)) throw new HttpError(409, 'A colorway already uses that name.');
          if (sql.count.get().total >= maxColorways) throw new HttpError(422, 'Remove a colorway before adding another.');
          sql.insertColorway.run(randomUUID(), name, base, packSurfaces(base, surfaces));
          return finish(actor, at, 'branding.colorway_created', name, 'Added a workspace colorway.');
        });
      },
      activateColorway(id) {
        return write((actor, at) => {
          const preset = colorway(id);
          sql.activate.run(preset.id);
          return finish(actor, at, 'branding.colorway_activated', preset.name, 'Applied a workspace colorway.');
        });
      },
      deleteColorway(id) {
        return write((actor, at) => {
          const preset = colorway(id);
          if (getColorwayPreset(preset.id)) throw new HttpError(422, 'Built-in colorways cannot be removed.');
          if (preset.id === 'default' || summary().colorwayId === preset.id) throw new HttpError(422, 'The default and active colorways cannot be removed.');
          sql.removeColorway.run(preset.id);
          return finish(actor, at, 'branding.colorway_removed', preset.name, 'Removed an unused workspace colorway.');
        });
      },
    };
  }
  return { summary, readPalette, readAsset, admin };
}
