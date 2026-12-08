import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { createStarterApp } from '../../bootstrap/app.mjs';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { launch, monitor } from '../Support/browser.mjs';
import { serve } from '../Support/http.mjs';
import { freshDatabase } from '../Support/fresh-database.mjs';

async function openBranding(t) {
  const { filename, cleanup } = await freshDatabase();
  const accounts = openAccounts({ filename });
  const admin = accounts.register({ name: 'Branding fixture', email: 'branding@example.test', hash: 'fixture-not-a-password' });
  accounts.verifyEmail(accounts.issueToken(admin.id, 'verify'), admin.id);
  accounts.grantAdmin(admin.id, admin.email);
  const session = accounts.startSession(admin.id);
  accounts.close();
  const app = createStarterApp({ database: filename });
  const base = await serve(t, app.handler());
  t.after(async () => { app.close(); await cleanup(); });
  const chrome = await launch();
  t.after(() => chrome.close());
  const context = await chrome.newContext({ viewport: { width: 1200, height: 900 } });
  await context.addCookies([{ name: 'wire_auth', value: session.token, url: base, httpOnly: true }]);
  const page = await context.newPage();
  const errors = monitor(page);
  page.setDefaultTimeout(6_000);
  await page.goto(base + '/dashboard');
  await page.getByRole('navigation', { name: 'Administration' }).getByRole('link', { name: 'Branding' }).click();
  await page.getByRole('heading', { name: 'Branding', exact: true }).waitFor();
  return { base, chrome, errors, page };
}

const raster = (width, height) => sharp({ create: { width, height, channels: 3, background: '#b34e17' } });

async function stage(page, label, field, file) {
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-staged-file');
    document.addEventListener('livewire-upload-finish', event => {
      document.documentElement.setAttribute('data-staged-file', event.detail.path);
    }, { once: true });
  });
  await page.getByLabel(label, { exact: true }).setInputFiles(file);
  await page.waitForFunction(value => document.documentElement.getAttribute('data-staged-file') === value, field);
}

test('an administrator can stage and save an icon, refreshing browser favicon links', async t => {
  const { base, errors, page } = await openBranding(t);
  const save = page.getByRole('button', { name: 'Save icon', exact: true });
  assert.equal(await save.isEnabled(), false);
  await stage(page, 'Workspace icon', 'iconUpload', {
    name: 'logo.jpg', mimeType: 'image/jpeg', buffer: await raster(128, 80).jpeg().toBuffer(),
  });
  assert.equal(await save.isEnabled(), true, 'Save icon should unlock after the upload has finished');
  await save.click();
  await page.getByText('Branding image saved.', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('.sidebar .workspace-icon')?.naturalWidth === 256);
  const favicon = await page.locator('link[rel="icon"][type="image/x-icon"]').getAttribute('href');
  assert.match(favicon, /^\/favicon\.ico\?v=[1-9]\d*$/);
  const ico = await page.request.get(new URL(favicon, base).href);
  assert.equal(ico.headers()['content-type'], 'image/x-icon');
  assert.equal((await ico.body()).readUInt16LE(4), 3);
  assert.deepEqual(errors, []);
});

test('clearing a file selection cannot save the previously staged branding image', async t => {
  const { errors, page } = await openBranding(t);
  const save = page.getByRole('button', { name: 'Save icon', exact: true });
  await stage(page, 'Workspace icon', 'iconUpload', {
    name: 'logo.png', mimeType: 'image/png', buffer: await raster(64, 64).png().toBuffer(),
  });
  assert.equal(await save.isEnabled(), true);
  const picker = page.getByLabel('Workspace icon', { exact: true });
  assert.equal(await picker.evaluate(input => input.files[0]?.name), 'logo.png', 'The staged name should remain in the file picker');
  await picker.setInputFiles([]);
  assert.equal(await picker.evaluate(input => input.files.length), 0);
  assert.equal(await save.isEnabled(), false, 'An empty file picker must not leave the previous image ready to save');
  assert.deepEqual(errors, []);
});

test('authentication banners load for guests and the sidebar can switch and fall back', async t => {
  const { base, chrome, errors, page } = await openBranding(t);
  const layout = page.getByRole('combobox', { name: /^Sidebar layout/ });
  const saveLayout = page.getByRole('button', { name: 'Save sidebar layout' });
  await layout.selectOption('banner');
  await saveLayout.click();
  await page.getByText('Sidebar layout saved.').waitFor();
  assert.equal(await page.locator('.sidebar .brand [data-workspace-name]').isVisible(), true);

  await stage(page, 'Sidebar banner', 'sidebarBannerUpload', {
    name: 'sidebar.webp', mimeType: 'image/webp', buffer: await raster(480, 144).webp().toBuffer(),
  });
  await page.getByRole('button', { name: 'Save sidebar banner', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-sidebar-banner]')?.naturalWidth === 480);
  assert.ok(await page.locator('.sidebar-brand-banner').getAttribute('aria-label'));
  await layout.selectOption('icon');
  await saveLayout.click();
  await page.locator('.sidebar .brand [data-workspace-name]').waitFor();
  assert.equal(await page.locator('[data-sidebar-banner]').count(), 0);

  await stage(page, 'Sign-in banner', 'authBannerUpload', {
    name: 'sign-in.png', mimeType: 'image/png', buffer: await raster(600, 200).png().toBuffer(),
  });
  await page.getByRole('button', { name: 'Save sign-in banner', exact: true }).click();
  await page.getByRole('img', { name: 'Current sign-in banner' }).waitFor();
  const guest = await chrome.newPage({ viewport: { width: 390, height: 844 } });
  const guestErrors = monitor(guest);
  for (const path of ['/login', '/register', '/forgot-password']) {
    await guest.goto(base + path);
    await guest.waitForFunction(() => document.querySelector('[data-auth-banner]')?.naturalWidth === 1200);
    assert.equal(await guest.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await layout.selectOption('banner');
  await saveLayout.click();
  await page.locator('[data-sidebar-banner]').waitFor();
  const sidebarCard = page.locator('.admin-card').filter({ has: page.getByRole('heading', { name: 'Sidebar banner', exact: true }) });
  page.once('dialog', dialog => dialog.accept());
  await sidebarCard.getByRole('button', { name: 'Remove image', exact: true }).click();
  await page.locator('.sidebar .brand [data-workspace-name]').waitFor();
  assert.equal(await page.locator('[data-sidebar-banner]').count(), 0);
  assert.deepEqual([...errors, ...guestErrors], []);
});

test('saved base colors switch with system appearance and can be applied as named colorways', async t => {
  const { base, errors, page } = await openBranding(t);
  const colors = () => page.evaluate(() => {
    const css = getComputedStyle(document.body);
    return Object.fromEntries(['base', 'accent', 'complement'].map(key => [key, css.getPropertyValue(key === 'base' ? '--brand-base' : '--' + key).trim()]));
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByLabel('Accent color', { exact: true }).fill('#117766');
  await page.getByRole('button', { name: 'Save accent', exact: true }).click();
  await page.getByText('Accent saved.', { exact: true }).waitFor();
  const light = await colors();
  assert.equal(light.base, '#117766');
  await page.emulateMedia({ colorScheme: 'dark' });
  const dark = await colors();
  assert.equal(dark.base, light.base);
  assert.notEqual(dark.accent, light.accent);
  assert.notEqual(dark.complement, light.complement);

  await page.getByLabel('Colorway name').fill('Amber · Ops');
  await page.getByLabel('New accent color', { exact: true }).fill('#c77712');
  await page.getByRole('button', { name: 'Add colorway', exact: true }).click();
  await page.getByText('Colorway added.', { exact: true }).waitFor();
  assert.equal((await colors()).base, '#117766');
  await page.getByRole('button', { name: 'Apply Amber · Ops colorway', exact: true }).click();
  const active = page.getByRole('row').filter({ hasText: 'Amber · Ops' });
  await active.getByText('Active', { exact: true }).waitFor();
  const markedActive = (await colors()).base;
  await page.getByText('Colorway applied.', { exact: true }).waitFor();
  assert.equal((await colors()).base, '#c77712', 'The published stylesheet must reach the page');
  assert.equal(markedActive, '#c77712', 'A colorway must not be marked active over the old stylesheet');

  await page.goto(base + '/settings/appearance');
  await page.getByRole('button', { name: 'Light', exact: true }).click();
  await page.waitForFunction(() => document.body.dataset.theme === 'light');
  const explicitLight = await colors();
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  await page.waitForFunction(() => document.body.dataset.theme === 'dark');
  const explicitDark = await colors();
  assert.equal(explicitLight.base, '#c77712');
  assert.equal(explicitDark.base, explicitLight.base);
  assert.notEqual(explicitDark.accent, explicitLight.accent);
  await page.getByRole('navigation', { name: 'Administration' }).getByRole('link', { name: 'Branding' }).click();
  await active.getByText('Active', { exact: true }).waitFor();
  assert.deepEqual(await colors(), explicitDark);
  assert.deepEqual(errors, []);
});

test('built-in colorways change real surfaces and respect each account’s appearance', async t => {
  const { base, chrome, errors, page } = await openBranding(t);
  const apply = name => page.getByRole('button', { name: `Apply ${name} colorway`, exact: true });
  assert.equal(await apply('OLED Black').count(), 1);
  await page.emulateMedia({ colorScheme: 'dark' });
  await apply('OLED Black').click();
  await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(0, 0, 0)');
  assert.equal(await page.locator('.sidebar').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(0, 0, 0)');
  const accent = page.getByLabel('Accent color', { exact: true });
  assert.equal(await accent.isVisible(), true, 'Built-in presets must keep the accent picker');
  const linkColor = () => page.locator('.nav-link.current').evaluate(el => getComputedStyle(el).color);
  const stockAccent = await linkColor();
  await accent.fill('#35ee89');
  await page.getByRole('button', { name: 'Save accent', exact: true }).click();
  await page.getByText('Accent saved.', { exact: true }).waitFor();
  assert.equal(await linkColor(), 'rgb(53, 238, 137)');
  assert.notEqual(await linkColor(), stockAccent);
  assert.equal(await page.locator('.sidebar').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(0, 0, 0)');
  await page.getByRole('button', { name: 'Use original accent' }).click();
  await page.waitForFunction(() => document.querySelector('input[aria-label="Accent color hex"]').value === '#5145cf');
  assert.equal(await linkColor(), 'rgb(53, 238, 137)', 'Restoring the picker is a draft until saved');
  await page.getByRole('button', { name: 'Save accent', exact: true }).click();
  await page.waitForFunction(color => getComputedStyle(document.querySelector('.nav-link.current')).color === color, stockAccent);

  await page.goto(base + '/settings/appearance');
  await page.getByRole('button', { name: 'Light', exact: true }).click();
  await page.waitForFunction(() => document.body.dataset.theme === 'light' &&
    getComputedStyle(document.body).backgroundColor === 'rgb(248, 249, 252)');
  await page.getByRole('navigation', { name: 'Administration' }).getByRole('link', { name: 'Branding' }).click();
  await apply('Material 3 Lavender').click();
  await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(253, 247, 255)');
  await apply('Yotsuba').click();
  await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 238)');
  assert.equal(await page.locator('body').getAttribute('data-theme'), 'light');
  assert.equal(await apply('Yotsuba Blue').count(), 1);
  assert.equal(await apply('Material 3 Ocean').count(), 1);
  assert.equal(await apply('Material 3 Sage').count(), 1);

  const guest = await chrome.newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
  const guestErrors = monitor(guest);
  await guest.goto(base + '/login');
  assert.equal(await guest.locator('.auth-card').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(240, 224, 214)');
  assert.equal(await guest.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual([...errors, ...guestErrors], []);
});

test('an administrator can build and edit an OLED colorway without changing the light appearance', async t => {
  const { errors, page } = await openBranding(t);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  const create = page.getByRole('form', { name: 'Create a colorway' });
  assert.equal(await create.isVisible(), true, 'The custom colorway needs its own editor');
  const group = (form, mode) => form.getByRole('group', { name: mode + ' mode', exact: true });
  const field = (scope, name) => scope.getByLabel(name, { exact: true });
  const background = selector => page.locator(selector).first().evaluate(el => getComputedStyle(el).backgroundColor);
  await field(create, 'Colorway name').fill('Ink & Mint');
  await field(create, 'New accent color hex').fill('#26d998');
  assert.equal(await field(create, 'New accent color').inputValue(), '#26d998');
  await create.getByText('Surface colors', { exact: true }).click();
  const dark = group(create, 'Dark');
  await field(dark, 'Canvas hex').fill('#000000');
  await field(dark, 'Sidebar').fill('#000000');
  assert.equal(await field(dark, 'Sidebar hex').inputValue(), '#000000');
  await field(dark, 'Panels hex').fill('#0a1110');
  await field(group(create, 'Light'), 'Canvas hex').fill('#fcf9ed');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await create.getByRole('button', { name: 'Add colorway' }).click();
  await page.getByText('Colorway added.', { exact: true }).waitFor();
  assert.notEqual(await background('body'), 'rgb(0, 0, 0)', 'Creation must not apply the draft');
  const row = page.getByRole('row').filter({ hasText: 'Ink & Mint' });
  assert.deepEqual(await row.locator('svg rect').evaluateAll(rects => rects.map(rect => rect.getAttribute('fill'))), ['#fcf9ed', '#000000']);
  await row.getByRole('button', { name: 'Apply Ink & Mint colorway' }).click();
  await row.getByText('Active', { exact: true }).waitFor();
  await page.reload();
  assert.equal(await background('body'), 'rgb(0, 0, 0)');
  assert.equal(await background('.sidebar'), 'rgb(0, 0, 0)');
  assert.equal(await background('.admin-card'), 'rgb(10, 17, 16)');

  const active = page.getByRole('form', { name: 'Edit active colorway' });
  await active.getByText('Surface colors', { exact: true }).click();
  await field(active, 'Accent color hex').fill('#e9ad55');
  await active.getByRole('button', { name: 'Use OLED dark colors' }).click();
  await page.waitForFunction(() => document.querySelector('input[wire\\:model="surfaces.dark.panel"][type="text"]').value === '#0e0e10');
  const activeDark = group(active, 'Dark');
  assert.equal(await field(activeDark, 'Panels hex').isVisible(), true, 'The shortcut must keep the editor open');
  assert.equal(await field(active, 'Accent color hex').inputValue(), '#e9ad55');
  assert.equal(await field(group(active, 'Light'), 'Canvas hex').inputValue(), '#fcf9ed');
  assert.equal(await background('.admin-card'), 'rgb(10, 17, 16)', 'The shortcut only fills the draft');
  await field(activeDark, 'Panels hex').fill('#000000');
  await active.getByRole('button', { name: 'Save colorway' }).click();
  await page.getByText('Colorway saved.', { exact: true }).waitFor();
  assert.equal(await background('.admin-card'), 'rgb(0, 0, 0)');
  assert.equal(await page.locator('body').evaluate(el => getComputedStyle(el).getPropertyValue('--brand-base').trim()), '#e9ad55');
  await page.emulateMedia({ colorScheme: 'light' });
  assert.equal(await background('body'), 'rgb(252, 249, 237)');
  assert.equal(await page.locator('body').getAttribute('data-theme'), 'system');
  assert.deepEqual(errors, []);
});

test('the OLED starter can fix a draft without changing its name, accent, or light colors', async t => {
  const { errors, page } = await openBranding(t);
  const form = page.getByRole('form', { name: 'Create a colorway' });
  await form.getByLabel('Colorway name').fill('OLED Copper');
  const accent = form.getByLabel('New accent color hex');
  await accent.fill('');
  await accent.pressSequentially('#df9657');
  await form.getByText('Surface colors', { exact: true }).click();
  const light = form.getByRole('group', { name: 'Light mode' }), dark = form.getByRole('group', { name: 'Dark mode' });
  await light.getByLabel('Canvas hex').fill('#fffbea');
  await dark.getByLabel('Text hex', { exact: true }).fill('#000000');
  await form.getByRole('button', { name: 'Add colorway' }).click();
  await page.getByRole('alert').filter({ hasText: 'Text needs more contrast against canvas in dark mode' }).waitFor();
  assert.ok(await form.locator('details').evaluate(el => el.open), 'Keep the rejected surface editor open so its colors can be corrected');
  await form.getByRole('button', { name: 'Use OLED dark colors' }).click();
  await page.waitForFunction(() => document.getElementById('swatch-newSurfaces.dark.panel').value === '#0e0e10');
  assert.equal(await dark.getByLabel('Canvas hex').inputValue(), '#000000');
  assert.equal(await dark.getByLabel('Sidebar hex').inputValue(), '#000000');
  assert.equal(await light.getByLabel('Canvas hex').inputValue(), '#fffbea');
  assert.equal(await accent.inputValue(), '#df9657');
  assert.equal(await form.getByLabel('Colorway name').inputValue(), 'OLED Copper');
  await form.getByRole('button', { name: 'Add colorway' }).click();
  const saved = page.getByRole('row').filter({ hasText: 'OLED Copper' });
  await saved.getByRole('button', { name: 'Apply OLED Copper colorway' }).waitFor();
  assert.equal(await saved.locator('code').innerText(), '#df9657');
  assert.deepEqual(errors, []);
});
