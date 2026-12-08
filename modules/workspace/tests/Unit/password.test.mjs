import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createWeb, makeLimiter } from '../../../../app/Http/Middleware/WebSecurity.mjs';
import { createAuth } from '../../../../app/Services/AccountAuth.mjs';

test('password settings reject a missing CSRF token before throttling, then rotate only the submitting browser into a new session', async t => {
  const { createWorkspaceController } = await import('../../controllers/WorkspaceController.mjs');
  const auth = createAuth({ database: ':memory:' });
  t.after(() => auth.close());
  const password = randomBytes(24).toString('base64url'), next = randomBytes(24).toString('base64url');
  const user = await auth.register({ name: 'Member', email: 'member@example.test', password });
  const current = auth.startSession(user.id), other = auth.startSession(user.id);
  const session = auth.session(current.token);
  const web = createWeb({ secret: randomBytes(32) });
  const rate = makeLimiter();
  const consume = t.mock.method(rate, 'consume');
  const controller = createWorkspaceController({ auth, web, rate, sendMail: () => assert.fail('A password change must not send mail') });
  const first = new ServerResponse({ method: 'GET' });
  const csrf = web.form({ headers: {} }, first, session);
  async function submit(token) {
    const fields = new URLSearchParams({ current: password, password: next, confirmation: next });
    if (token) fields.set('_csrf', token);
    const req = Readable.from([Buffer.from(fields.toString())]);
    req.method = 'POST'; req.socket = { remoteAddress: '127.0.0.1' };
    req.headers = { 'content-type': 'application/x-www-form-urlencoded', cookie: first.getHeader('Set-Cookie').split(';')[0] };
    const res = new ServerResponse(req);
    await controller.submit('/settings/password', { req, res, user, session, authToken: current.token });
    return res;
  }

  await assert.rejects(submit(), { status: 403 });
  assert.equal(consume.mock.callCount(), 0);
  assert.equal(auth.countSessions(user.id), 2);
  const res = await submit(csrf);
  assert.deepEqual(consume.mock.calls[0].arguments[2], [['password:ip:127.0.0.1', 20], [`password:subject:${user.id}`, 6]]);
  assert.equal(res.statusCode, 303);
  assert.equal(res.getHeader('Location'), '/settings/password?updated=1');
  assert.equal(auth.session(current.token), null);
  assert.equal(auth.session(other.token), null);
  assert.equal(auth.session(web.token({ headers: { cookie: res.getHeader('Set-Cookie') } }))?.user.id, user.id);
});