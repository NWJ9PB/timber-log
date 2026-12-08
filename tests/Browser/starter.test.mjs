import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { launch, monitor } from '../Support/browser.mjs';
import { serve } from '../Support/http.mjs';

test('starter: registration, Livewire profile settings, appearance, sign-out and sign-in', async t => {
  const { createStarterApp } = await import('../../bootstrap/app.mjs');
  const starter = createStarterApp();
  const url = await serve(t, starter.handler());
  t.after(() => starter.close());
  const chrome = await launch();
  t.after(() => chrome.close());
  const page = await chrome.newPage({ viewport: { width: 1200, height: 900 } });
  const errors = monitor(page);
  const navigation = [];
  page.on('response', async response => {
    const request = response.request();
    if (!request.isNavigationRequest()) return;
    const headers = request.method() === 'POST' ? await request.allHeaders() : {};
    navigation.push([request.method(), new URL(response.url()).pathname, response.status(), headers.origin, headers['sec-fetch-site']]);
  });
  page.setDefaultTimeout(9_000);
  const password = randomBytes(18).toString('base64url');
  await page.goto(url);
  await page.getByRole('link', { name: 'Create an account', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Test Member');
  await page.getByLabel('Email address', { exact: true }).fill('browser@example.test');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  try { await page.getByRole('heading', { name: 'Verify email address', exact: true }).waitFor(); }
  catch (error) {
    const diagnostic = await page.evaluate(() => ({ pathname: location.pathname, text: document.body.innerText.slice(0, 600),
      invalidFields: [...document.querySelectorAll('input:invalid')].map(el => [el.name, el.validationMessage]) }));
    throw new Error(JSON.stringify({ diagnostic, navigation, errors }), { cause: error });
  }
  await page.getByRole('link', { name: 'Open local email inbox' }).click();
  await page.getByRole('link', { name: 'Verify email address' }).click();
  await page.getByRole('button', { name: 'Verify email address' }).click();
  await page.getByRole('heading', { name: 'Welcome, Test Member' }).waitFor();
  await page.waitForFunction(() => !!window.Livewire?.first());
  await page.evaluate(() => { window.__wireStarterNavigation = true; });
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('heading', { name: 'Profile', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__wireStarterNavigation), true);
  await page.getByLabel('Display name').fill('Updated Member');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Profile saved.').waitFor();
  await page.getByRole('link', { name: 'Appearance' }).click();
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  await page.waitForFunction(() => document.body.dataset.theme === 'dark');
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await page.getByRole('heading', { name: 'Welcome, Updated Member' }).waitFor();
  assert.equal(await page.locator('body').getAttribute('data-theme'), 'dark');
  await page.locator('.sidebar summary').filter({ hasText: 'Updated Member' }).click();
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await page.getByRole('heading', { name: 'Log in' }).waitFor();
  await page.getByLabel('Email address', { exact: true }).fill('browser@example.test');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await page.getByRole('heading', { name: 'Welcome, Updated Member' }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
});
