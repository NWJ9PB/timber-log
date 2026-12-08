import assert from 'node:assert/strict';
import test from 'node:test';
import { Component } from '../../packages/wire-node/src/index.mjs';

const registry = async () => (await import('../../app/Services/ModuleRegistry.mjs')).createModuleRegistry;
const define = (id, options = {}) => ({ id, title: id, version: '1.0.0', area: 'admin', ...options });
class Page extends Component {}

const code = status => error => error.status === status;

test('module switches cannot lock out core modules or break enabled dependencies', async () => {
  const make = await registry();
  const modules = make([define('core', { required: true }), define('users', { dependsOn: ['core'] }),
    define('sessions', { dependsOn: ['users'] }), define('report', { defaultEnabled: false, dependsOn: ['sessions'] })]);
  assert.equal(modules.view().isEnabled('sessions'), true);
  assert.equal(modules.view().isEnabled('report'), false);
  assert.throws(() => modules.planChange([], 'core', false), code(422));
  assert.throws(() => modules.planChange([], 'users', false), code(409));
  const paused = [{ id: 'sessions', enabled: false }];
  assert.equal(modules.planChange(paused, 'users', false).changed, true);
  assert.throws(() => modules.planChange([...paused, { id: 'users', enabled: false }], 'sessions', true), code(409));
  assert.throws(() => modules.planChange([], 'not-installed', true), code(404));
  assert.equal(modules.view([{ id: 'users', enabled: false }]).row('sessions').status, 'blocked');
});

test('the registry uses specific paths first and removes links owned by a disabled module', async () => {
  const make = await registry();
  const modules = make([define('records', { pages: [{ path: '/admin/records/:id', name: 'record', component: Page, title: 'Record', access: 'admin' }] }),
    define('new-record', { pages: [{ path: '/admin/records/new', name: 'new-record', component: Page, title: 'New record', access: 'admin' }],
      navigation: [{ path: '/admin/records/new', label: 'New record', icon: 'user' }] })]);
  assert.equal(modules.matchPage('/admin/records/new').moduleId, 'new-record');
  assert.equal(modules.matchPage('/admin/records/8').moduleId, 'records');
  assert.equal(modules.view().navigation('admin').length, 1);
  assert.equal(modules.view([{ id: 'new-record', enabled: false }]).navigation('admin').length, 0);
});

test('invalid module graphs and unsupported route declarations fail at startup', async () => {
  const make = await registry();
  assert.throws(() => make([define('a', { dependsOn: ['b'] }), define('b', { dependsOn: ['a'] })]), /cycle/i);
  assert.throws(() => make([define('a', { dependsOn: ['unknown'] })]), /unknown dependency/i);
  assert.throws(() => make([define('a', { required: true, dependsOn: ['b'] }), define('b')]), /required module/i);
  const native = { path: '/admin/test', methods: ['GET'], access: 'admin', handle() {} };
  assert.throws(() => make([define('a', { native: [native] }), define('b', { native: [native] })]), /duplicate route/i);
  assert.throws(() => make([define('a', { native: [{ ...native, access: 'public' }] })]), /administrator access/i);
});
