import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import sharp from 'sharp';
import { createStarterApp } from '../../bootstrap/app.mjs';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { serve, attr } from '../Support/http.mjs';
import { freshDatabase } from '../Support/fresh-database.mjs';
import { up as previousBrandingSchema } from '../../modules/administration/migrations/007_add_workspace_branding.mjs';

function session(accounts, name, admin) {
  const user = accounts.register({ name, email: `${name.toLowerCase()}@example.test`, hash: 'test-not-a-password' });
  accounts.verifyEmail(accounts.issueToken(user.id, 'verify'), user.id);
  if (admin) accounts.grantAdmin(user.id, user.email);
  return `wire_auth=${accounts.startSession(user.id).token}`;
}

test('branding is admin-controlled and converted assets and palettes are shared by app instances', async t => {
  const { filename, cleanup } = await freshDatabase();
  const accounts = openAccounts({ filename });
  const operator = session(accounts, 'Operator', true), member = session(accounts, 'Member', false);
  accounts.close();
  const config = { database: filename, secret: randomBytes(32), sharedRuntime: true };
  const a = createStarterApp(config), b = createStarterApp(config);
  const first = await serve(t, a.handler()), second = await serve(t, b.handler());
  t.after(async () => { a.close(); b.close(); await cleanup(); });
  const get = (base, path, cookie = '') => fetch(base + path, { headers: { cookie }, redirect: 'manual' });
  assert.equal((await get(first, '/admin/branding', member)).status, 403);
  const initial = await get(first, '/admin/branding', operator);
  assert.equal(initial.status, 200);
  const cookie = [operator, ...initial.headers.getSetCookie().map(header => header.split(';')[0])].join('; ');
  const opening = await initial.text();
  const upload = (field, bytes) => fetch(first + '/_wire/upload?field=' + field, { method: 'POST', headers: {
    cookie, 'content-type': 'application/octet-stream', 'x-wire-snapshot': attr(opening, 'wire:snapshot'),
    'x-wire-csrf': attr(opening, 'wire:csrf'), 'x-wire-filename': 'image.png',
  }, body: bytes });
  const call = async (method, args = [], updates = []) => {
    const response = await fetch(second + '/_wire/update', { method: 'POST', headers: {
      cookie, 'content-type': 'application/json', 'x-wire-csrf': attr(opening, 'wire:csrf'),
    }, body: JSON.stringify({ components: [{ snapshot: attr(opening, 'wire:snapshot'), updates, calls: [{ method, args }] }] }) });
    assert.equal(response.status, 200);
    return (await response.json()).components[0];
  };
  const image = await sharp({ create: { width: 320, height: 96, channels: 4, background: '#e1a736' } }).png().toBuffer();
  for (const [kind, field] of [['icon','iconUpload'],['auth-banner','authBannerUpload'],['sidebar-banner','sidebarBannerUpload']]) {
    const result = await upload(field, image);
    assert.equal(result.status, 201);
    assert.ok((await call('saveImage', [kind], [[field, (await result.json()).id]])).effects?.redirect);
  }
  const fav = await get(second, '/favicon.ico');
  assert.equal(fav.status, 200);
  assert.equal(fav.headers.get('content-type'), 'image/x-icon');
  assert.equal(Buffer.from(await fav.arrayBuffer()).readUInt16LE(4), 3);
  const rejected = await upload('iconUpload', Buffer.from('<svg></svg>'));
  assert.equal(rejected.status, 201);
  const rejectedAction = await call('saveImage', ['icon'], [['iconUpload', (await rejected.json()).id]]);
  assert.match(rejectedAction.html, /Choose a PNG, JPEG, or WebP image/);
  assert.equal((await get(second, '/favicon.ico')).status, 200);
  const auth = await (await get(second, '/login')).text();
  assert.ok(auth.includes('data-auth-banner') && auth.includes('/favicon.ico?v=') && auth.includes('/branding/icon.png?v='));
  assert.ok((await call('saveSidebar', [], [['sidebarStyle', 'banner']])).effects?.redirect);
  const bannerLayout = await (await get(first, '/dashboard', member)).text();
  assert.ok(bannerLayout.includes('data-sidebar-banner') && bannerLayout.includes('/branding/sidebar-banner.webp?v='));
  const bannerUrl = bannerLayout.match(/src="(\/branding\/sidebar-banner\.webp\?v=\d+)"/)?.[1];
  const paletteUrl = bannerLayout.match(/href="(\/branding\/palette\.css\?v=\d+)"/)?.[1];
  assert.ok(bannerUrl && paletteUrl);
  assert.ok((await call('removeImage', ['sidebar-banner'])).effects?.redirect);
  const fallbackLayout = await (await get(first, '/dashboard', member)).text();
  assert.ok(!fallbackLayout.includes('data-sidebar-banner') && fallbackLayout.includes('data-workspace-name'));
  assert.ok((await call('saveSidebar', [], [['sidebarStyle', 'icon']])).effects?.redirect);
  assert.ok(!(await (await get(second, '/dashboard', member)).text()).includes('data-sidebar-banner'));
  assert.ok((await call('saveBaseColor', [], [['baseColor', '#118773']])).effects?.redirect);
  const alternate = await call('addColorway', [], [['newName', 'Amber'], ['newColor', '#cc6212']]);
  assert.ok(alternate.effects?.redirect);
  const editor = await (await get(first, '/admin/branding', operator)).text();
  const id = editor.match(/data-colorway-id="([^"]+)"[^>]*>\s*<td>\s*Amber/)?.[1];
  assert.ok(id);
  const activation = await call('activateColorway', [id]);
  assert.ok(activation.effects?.redirect);
  assert.equal(activation.html === null, true, 'Activation should navigate to the published revision without morphing the old page');
  const theme = await (await get(second, '/branding/palette.css')).text();
  assert.ok(theme.includes('--brand-base:#cc6212') && theme.includes('prefers-color-scheme: dark'));
  const [advertisedBanner, advertisedPalette] = await Promise.all([get(second, bannerUrl), get(second, paletteUrl)]);
  const paletteBody = await advertisedPalette.text();
  assert.deepEqual({ banner: advertisedBanner.status, palette: advertisedPalette.status,
    base: paletteBody.match(/--brand-base:(#[0-9a-f]{6})/)?.[1] }, { banner: 200, palette: 200, base: '#5145cf' },
  'A page must be able to load the branding revision it advertised, even after another instance updates it');
  assert.equal((await sharp(Buffer.from(await advertisedBanner.arrayBuffer())).metadata()).width, 480);
  const invalid = await call('addColorway', [], [['newName', 'Invalid'], ['newColor', '#fff;display:none']]);
  assert.match(invalid.html, /six-digit hex/);
});

test('superseded public branding expires by age or revision count', async t => {
  const { filename, cleanup } = await freshDatabase();
  let now = Date.now();
  const clock = () => now;
  const writer = openAccounts({ filename, now: clock });
  const app = createStarterApp({ database: filename, clock });
  const origin = await serve(t, app.handler());
  t.after(async () => { app.close(); writer.close(); await cleanup(); });
  const token = session(writer, 'Operator', true).slice('wire_auth='.length);
  const edit = writer.admin.forSession(writer.session(token).id);
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#e1a736' } }).webp().toBuffer();
  const original = edit.saveBrandImage('auth-banner', [{ slot: 'auth-banner', type: 'image/webp', bytes }]).revision;
  const statuses = revision => Promise.all(['/branding/palette.css', '/branding/auth-banner.webp'].map(async path =>
    (await fetch(`${origin}${path}?v=${revision}`)).status));

  now += 120_000;
  assert.deepEqual(await statuses(original), [200, 200], 'Current revisions do not expire');
  const next = edit.saveBaseColor('default', '#118773').revision;
  now += 119_999;
  assert.deepEqual(await statuses(original), [200, 200], 'Grace starts on supersession');
  now++;
  assert.deepEqual(await statuses(original), [404, 404], 'Expired URLs cannot resolve to current content');
  assert.deepEqual(await statuses(next), [200, 200]);
  openAccounts({ filename, now: clock }).close();
  assert.deepEqual(await statuses(original), [404, 404], 'Opening another connection does not renew grace');

  for (let i = 0; i < 16; i++) edit.saveSidebarStyle(i % 2 ? 'icon' : 'banner');
  assert.deepEqual(await statuses(next), [200, 200], 'The sixteenth prior revision is still retained');
  const latest = edit.saveSidebarStyle('banner').revision;
  assert.deepEqual(await statuses(next), [404, 404], 'The seventeenth prior revision is pruned');
  assert.deepEqual(await statuses(latest), [200, 200], 'Pruning does not remove unchanged assets');
});

test('public branding rejects invalid and unknown explicit revisions', async t => {
  const app = createStarterApp();
  const origin = await serve(t, app.handler());
  t.after(() => app.close());
  const get = path => fetch(origin + path, { redirect: 'manual' });
  const statuses = query => Promise.all(['/branding/palette.css', '/favicon.ico'].map(async path =>
    (await get(path + query)).status));

  for (const query of ['?v', '?v=00', '?v=+0', '?v=-0', '?v=0.0', '?v=0e1', '?v=%30', '?%76=0',
    '?v=0%0A', '?v=0&v=0', '?v=0&%76=0', '?v=9007199254740992']) {
    assert.deepEqual(await statuses(query), [400, 400], query);
  }
  assert.deepEqual(await statuses('?v=0'), [200, 404], 'Explicit URLs do not redirect to another asset');
  assert.deepEqual(await statuses('?v=1'), [404, 404], 'An unpublished revision is not current');
  const fallback = await get('/favicon.ico');
  assert.equal(fallback.status, 302);
  assert.equal(fallback.headers.get('location'), '/wire-mark.svg');
  assert.equal(fallback.headers.get('cache-control'), 'no-store');
  assert.equal(fallback.headers.get('x-content-type-options'), 'nosniff');
});

test('built-ins preserve existing colorways and publish a full palette by revision', async t => {
  const { filename, cleanup } = await freshDatabase();
  const previous = new DatabaseSync(filename);
  previousBrandingSchema(previous);
  const insert = previous.prepare('INSERT INTO app_colorways (id, name, base_color) VALUES (?, ?, ?)');
  insert.run('saved-yotsuba', 'Yotsuba', '#225588');
  insert.run('saved-label', 'Yotsuba (built-in)', '#660033');
  previous.exec("UPDATE app_branding SET colorway_id = 'saved-yotsuba' WHERE id = 1; UPDATE app_brand_publications SET base_color = '#225588' WHERE revision = 0");
  previous.close();

  const writer = openAccounts({ filename });
  const token = session(writer, 'Operator', true).slice('wire_auth='.length);
  const edit = writer.admin.forSession(writer.session(token).id);
  const app = createStarterApp({ database: filename });
  const origin = await serve(t, app.handler());
  t.after(async () => { app.close(); writer.close(); await cleanup(); });
  const activeBefore = edit.brandingPanel();
  const rows = new Map(activeBefore.colorways.map(row => [row.id, row]));
  assert.equal(activeBefore.colorwayId, 'saved-yotsuba');
  assert.equal(rows.get('oled-black')?.name, 'OLED Black');
  assert.equal(rows.get('yotsuba')?.name, 'Yotsuba (built-in 2)');
  assert.deepEqual([rows.get('saved-yotsuba').name, rows.get('saved-yotsuba').base, rows.get('saved-label').name],
    ['Yotsuba', '#225588', 'Yotsuba (built-in)']);
  assert.equal(rows.size, 9, 'Opening a second connection seeds each built-in only once');

  async function published(revision) {
    const result = await fetch(`${origin}/branding/palette.css?v=${revision}`);
    assert.equal(result.status, 200);
    return result.text();
  }
  const original = await published(0);
  assert.match(original, /--brand-base:#225588/);
  assert.doesNotMatch(original, /--bg:/);
  const oled = edit.activateColorway('oled-black');
  const accented = edit.saveBaseColor('oled-black', '#c04367');
  assert.throws(() => edit.deleteColorway('material-3-lavender'), { status: 422 });
  const lavender = edit.activateColorway('material-3-lavender');
  const [oldCustom, oldOled, current] = await Promise.all([published(0), published(oled.revision), published(lavender.revision)]);
  assert.equal(oldCustom, original);
  assert.match(oldOled, /body\[data-theme="dark"\]\{[^}]*--bg:#000000/);
  assert.match(current, /body\[data-theme="light"\][^{]*\{[^}]*--bg:#fdf7ff/);
  assert.doesNotMatch(current, /--bg:#000000/);
  const customAccent = await published(accented.revision);
  assert.match(customAccent, /--brand-base:#c04367/);
  assert.match(customAccent, /body\[data-theme="dark"\]\{[^}]*--bg:#000000/);
  assert.notDeepEqual(customAccent.match(/--accent:#[0-9a-f]{6}/g), oldOled.match(/--accent:#[0-9a-f]{6}/g));
  assert.equal(await published(edit.activateColorway('oled-black').revision), customAccent);
});

test('custom surfaces are saved per colorway and published by revision across workers', async t => {
  const { filename, cleanup } = await freshDatabase();
  const writer = openAccounts({ filename });
  const token = session(writer, 'Designer', true).slice('wire_auth='.length);
  const edit = writer.admin.forSession(writer.session(token).id);
  const app = createStarterApp({ database: filename });
  const origin = await serve(t, app.handler());
  t.after(async () => { app.close(); writer.close(); await cleanup(); });
  async function css(revision) {
    const response = await fetch(`${origin}/branding/palette.css?v=${revision}`);
    assert.equal(response.status, 200);
    return response.text();
  }
  const surfaces = { light: { bg: '#F8F2DE' }, dark: { bg: '#000000', rail: '#000000', panel: '#09090B' } };
  const added = edit.addColorway('Midnight mint', '#39e998', surfaces);
  assert.equal(added.colorwayId, 'default', 'Saving a draft must not apply it');
  const row = edit.brandingPanel().colorways.find(item => item.name === 'Midnight mint');
  assert.equal(row?.surfaces?.dark.panel, '#09090b', 'The saved preview needs its own normalized surfaces');
  const first = edit.activateColorway(row.id);
  const original = await css(first.revision);
  assert.match(original, /body\[data-theme="dark"\]\{[^}]*--bg:#000000;--panel:#09090b;--rail:#000000/);
  assert.match(original, /--bg:#f8f2de/);
  assert.match(original, /@media\(prefers-color-scheme: dark\)\{body\[data-theme="system"\]\{[^}]*--bg:#000000/);
  assert.match(await css(edit.saveBaseColor(row.id, '#ff9966').revision), /--panel:#09090b/);
  const changed = edit.saveColorway(row.id, '#ff9966', { ...surfaces, dark: { ...surfaces.dark, panel: '#171713' } });
  assert.match(await css(changed.revision), /--panel:#171713/);
  assert.throws(() => edit.saveColorway(row.id, '#123456', { dark: { bg: '#fff;--x:1' } }), { status: 422 });
  assert.equal(edit.brandingPanel().revision, changed.revision, 'Invalid edits must not publish');
  edit.activateColorway('oled-black');
  assert.throws(() => edit.saveColorway(row.id, '#123456', surfaces), { status: 409 });
  assert.throws(() => edit.saveColorway('oled-black', '#123456', surfaces), { status: 422 });
  edit.deleteColorway(row.id);
  assert.equal(await css(first.revision), original, 'CSS must not depend on the current or even an existing editable row');
});
