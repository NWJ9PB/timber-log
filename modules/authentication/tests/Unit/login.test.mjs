import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createWeb, makeLimiter } from '../../../../app/Http/Middleware/WebSecurity.mjs';
import { createAuth } from '../../../../app/Services/AccountAuth.mjs';
import { authentication } from '../../module.mjs';

test('login uses the normalized subject limit and commits a remembered session before the maintenance redirect', async t => {
  const { createAuthController } = await import('../../controllers/AuthController.mjs');
  const auth = createAuth({ database: ':memory:' });
  t.after(() => auth.close());
  const password = randomBytes(24).toString('base64url');
  const user = await auth.register({ name: 'Member', email: 'member@example.test', password });
  const web = createWeb({ secret: randomBytes(32) });
  const rate = makeLimiter();
  const consume = t.mock.method(rate, 'consume'), clear = t.mock.method(rate, 'clear');
  const controller = createAuthController({ auth, web, rate, sendMail: () => assert.fail('Login must not send mail') });

  const first = new ServerResponse({ method: 'GET' });
  const csrf = web.form({ headers: {} }, first, null);
  const form = new URLSearchParams({ _csrf: csrf, email: ' Member@EXAMPLE.test ', password, remember: 'yes' });
  const req = Readable.from([Buffer.from(form.toString())]);
  req.method = 'POST'; req.socket = { remoteAddress: '127.0.0.1' };
  req.headers = { 'content-type': 'application/x-www-form-urlencoded', cookie: first.getHeader('Set-Cookie').split(';')[0] };
  const res = new ServerResponse(req);
  const route = authentication.native.find(route => route.path === '/login');
  await route.handle({ req, res, session: null, maintenance: { enabled: true } }, { controller });

  assert.deepEqual(consume.mock.calls[0].arguments[2], [['login:ip:127.0.0.1', 35], ['login:subject:127.0.0.1:member@example.test', 5]]);
  assert.deepEqual(clear.mock.calls[0].arguments, ['login:subject:127.0.0.1:member@example.test']);
  assert.equal(res.statusCode, 303);
  assert.equal(res.getHeader('Location'), '/maintenance');
  const cookie = res.getHeader('Set-Cookie');
  assert.ok(cookie.includes('Max-Age='));
  assert.equal(auth.session(web.token({ headers: { cookie } }))?.user.id, user.id);
});