import assert from 'node:assert/strict';
import test from 'node:test';
import * as shell from '../../../../resources/views/layouts/app.mjs';

test('the authentication module owns the branded landing page and the guest login form', async () => {
  assert.equal('welcome' in shell, false, 'The shared shell must not supply the authentication landing page');
  const { authScreen, welcome } = await import('../../views/screens.mjs');
  const ctx = { config: { name: 'Members & Staff', registrationOpen: false },
    url: new URL('http://localhost/login'), formToken: () => 'form-fixture' };
  const home = String(welcome(ctx));
  assert.match(home, /<h1 data-workspace-name>Members &amp; Staff<\/h1>/);
  assert.ok(!home.includes('href="/register"'));

  const login = String(authScreen('login', ctx));
  assert.match(login, /<form method="post" action="\/login"/);
  assert.match(login, /name="_csrf" value="form-fixture"/);
  assert.match(login, /New accounts require an invitation/);
});