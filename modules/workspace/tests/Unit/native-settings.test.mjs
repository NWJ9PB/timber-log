import assert from 'node:assert/strict';
import test from 'node:test';
import { workspace } from '../../module.mjs';

test('native settings forms keep their access policies and delegate to the workspace controller', () => {
  const settings = workspace.find(module => module.id === 'account-settings');
  const services = {
    controller: { view: () => 'authentication', submit: () => 'authentication' },
    workspaceController: { view: (path, ctx) => ['view', path, ctx], submit: (path, ctx) => ['submit', path, ctx] },
  };
  for (const [path, access, methods] of [
    ['/settings/password', 'verified', ['GET', 'POST']],
    ['/settings/email', 'signed-in', ['GET', 'POST']],
    ['/settings/sessions/revoke', 'verified', ['POST']],
    ['/settings/account/delete', 'verified', ['POST']],
  ]) {
    const route = settings.native.find(route => route.path === path);
    assert.equal(route?.access, access, path);
    assert.deepEqual(route.methods, methods, path);
    for (const method of methods) {
      const ctx = { req: { method } };
      assert.deepEqual(route.handle(ctx, services), [method === 'POST' ? 'submit' : 'view', route.path, ctx]);
    }
  }
});