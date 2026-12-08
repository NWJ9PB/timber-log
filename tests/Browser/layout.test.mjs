import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createStarterApp } from '../../bootstrap/app.mjs';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { hashPassword } from '../../app/Services/Credentials.mjs';
import { freshDatabase } from '../Support/fresh-database.mjs';
import { launch, monitor } from '../Support/browser.mjs';
import { serve } from '../Support/http.mjs';

async function fixture(t) {
  const credentials = randomBytes(20).toString('base64url');
  const { filename, cleanup } = await freshDatabase();
  const accounts = openAccounts({ filename });
  const user = accounts.register({ name: 'Sidebar Member', email: 'layout@example.test', hash: await hashPassword(credentials) });
  accounts.verifyEmail(accounts.issueToken(user.id, 'verify'), user.id);
  accounts.close();
  const app = createStarterApp({ database: filename });
  const base = await serve(t, app.handler());
  t.after(async () => { app.close(); await cleanup(); });
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(8000);
  const errors = monitor(page);
  await page.goto(base + '/login');
  await page.getByLabel('Email address', { exact: true }).fill(user.email);
  await page.getByLabel('Password', { exact: true }).fill(credentials);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.getByRole('heading', { name: `Welcome, ${user.name}` }).waitFor();
  return { page, errors, user };
}

test('signed-in main content fills the remaining viewport beside the sidebar', async t => {
  const { page, errors } = await fixture(t);
  const desktop = await page.evaluate(() => {
    const main = document.querySelector('main#main').getBoundingClientRect();
    const sidebar = document.querySelector('.sidebar').getBoundingClientRect();
    return { right: Math.round(main.right), bottom: Math.round(main.bottom), left: Math.round(main.left),
      sidebarRight: Math.round(sidebar.right), width: innerWidth, height: innerHeight };
  });
  assert.equal(desktop.left, desktop.sidebarRight);
  assert.equal(desktop.right, desktop.width);
  assert.ok(desktop.bottom >= desktop.height);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
});

test('the sidebar username opens account actions, including logout, on desktop and mobile', async t => {
  const { page, errors, user } = await fixture(t);
  const summary = page.locator('.sidebar summary').filter({ hasText: user.name });
  const logout = page.getByRole('button', { name: 'Log out', exact: true });
  await logout.waitFor({ state: 'hidden' });
  await summary.press('Enter');
  const links = page.getByRole('navigation', { name: 'Account actions' });
  await links.getByRole('link', { name: 'Profile settings' }).waitFor();
  await links.getByRole('link', { name: 'Password and sessions' }).waitFor();
  await links.getByRole('link', { name: 'Appearance' }).waitFor();
  await logout.waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await summary.evaluate(el => el === document.activeElement), true);
  await logout.waitFor({ state: 'hidden' });
  await summary.click();
  await links.getByRole('link', { name: 'Profile settings' }).click();
  await page.getByRole('heading', { name: 'Profile', exact: true }).waitFor();
  await logout.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 390, height: 844 });
  await summary.getByText(user.name, { exact: true }).click();
  await logout.waitFor();
  await page.getByRole('heading', { name: 'Settings', exact: true }).click();
  await logout.waitFor({ state: 'hidden' });
  await summary.click();
  await logout.click();
  await page.getByRole('heading', { name: 'Log in', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
