import { randomBytes } from 'node:crypto';
import { createLivewire, HttpError } from '../packages/wire-node/src/index.mjs';
import { send } from '../packages/wire-node/src/protocol.mjs';
import { createAuth } from '../app/Services/AccountAuth.mjs';
import { createServerHealth } from '../app/Services/ServerHealth.mjs';
import { createSharedRuntime } from '../app/Services/SharedRuntime.mjs';
import { createMailer } from '../app/Mail/AccountMail.mjs';
import { createWeb, isLocal, makeLimiter, screenHeaders } from '../app/Http/Middleware/WebSecurity.mjs';
import { createAuthController } from '../app/Http/Controllers/AuthController.mjs';
import { dispatchWebRequest, registerWebRoutes } from '../routes/web.mjs';
import { appModules } from '../modules/index.mjs';

function canonicalOrigin(value) {
  if (!value) return null;
  let url; try { url = new URL(value); } catch { throw new Error('PUBLIC_ORIGIN must be an HTTP(S) origin'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('PUBLIC_ORIGIN must be an HTTP(S) origin without a path or credentials');
  }
  return url;
}

export function createStarterApp({ database = ':memory:', origin, secret, production = false, deliver, topology, requestUsage, sharedRuntime = false, moduleRegistry = appModules,
  preview = !production && !deliver, clock = Date.now, onError = error => console.error('Starter request failed:', error?.code ?? error?.name ?? 'Error') } = {}) {
  const publicUrl = canonicalOrigin(origin);
  if (production && (preview || publicUrl?.protocol !== 'https:' || !secret || typeof deliver !== 'function')) {
    throw new Error('Production requires HTTPS PUBLIC_ORIGIN, WIRE_SECRET and an email sender; the development inbox must be off');
  }
  if (preview && publicUrl && !['127.0.0.1', 'localhost', '[::1]'].includes(publicUrl.hostname)) throw new Error('The development inbox requires a loopback origin');
  const key = secret ?? randomBytes(32);
  if ((typeof key !== 'string' && !(key instanceof Uint8Array)) || Buffer.byteLength(key) < 32) throw new Error('WIRE_SECRET must be at least 32 bytes');
  const auth = createAuth({ database, clock });
  let shared;
  try { shared = sharedRuntime ? createSharedRuntime({ database, secret: key, clock }) : null; }
  catch (error) { auth.close(); throw error; }
  const health = createServerHealth({ database, topology, requestUsage });
  const secure = production || publicUrl?.protocol === 'https:';
  const web = createWeb({ secret: key, origin: publicUrl?.origin, secure });
  const rate = shared?.rate ?? makeLimiter(clock);
  const mail = createMailer({ deliver, preview, clock, sharedInbox: shared?.inbox });
  const requests = new WeakMap();
  function context(req, res) {
    const previous = requests.get(req);
    if (previous) return previous;
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) throw new HttpError(400, 'Invalid request URL');
    const base = web.address(req);
    const authToken = web.token(req);
    const session = auth.session(authToken);
    const result = { req, res, auth, authToken, session, user: session?.user ?? null, identity: session?.id ?? null,
      origin: base, url: new URL(req.url, base), preview: preview && isLocal(req), config: auth.settings(), serverStatus: health.snapshot,
      moduleRegistry, modules: moduleRegistry.view(auth.moduleFlags()), maintenance: auth.maintenance(), branding: auth.branding(),
      mailMode: deliver ? 'Configured SMTP' : preview && isLocal(req) ? 'Browser-local preview' : 'Not configured' };
    result.sendAccountMail = (kind, link) => sendMail(kind, link, result);
    let formToken;
    result.formToken = () => formToken ??= web.form(req, res, session);
    requests.set(req, result);
    return result;
  }
  const wire = createLivewire({ secret: key, secure, origin: publicUrl?.origin, release: 'starter-2', getContext: context, onError,
    sessionStore: shared?.sessionStore, fileStore: shared?.fileStore })
    .resource('/wire-mark.svg', new URL('../public/images/wire-mark.svg', import.meta.url), 'image/svg+xml')
    .resource('/starter.css', new URL('../resources/css/app.css', import.meta.url), 'text/css; charset=utf-8')
    .resource('/admin.css', new URL('../resources/css/admin.css', import.meta.url), 'text/css; charset=utf-8')
    .resource('/shell.css', new URL('../resources/css/shell.css', import.meta.url), 'text/css; charset=utf-8')
    .resource('/starter-ui.mjs', new URL('../resources/js/app.mjs', import.meta.url), 'text/javascript; charset=utf-8');
  registerWebRoutes(wire, moduleRegistry);
  const report = error => { try { onError(error); } catch { /* A logger cannot escape a request. */ } };
  const sendMail = (kind, issue, ctx) => {
    const nonce = ctx.preview ? web.nonce(ctx.req) : null;
    void mail.send(kind, issue, { origin: ctx.origin, nonce, name: ctx.config.name }).catch(() => report(new Error('Email delivery failed')));
  };
  const controller = createAuthController({ auth, web, rate, sendMail });

  async function handle(req, res) {
    screenHeaders(res, secure);
    try {
      const ctx = context(req, res);
      return await dispatchWebRequest(req, res, { ctx, auth, wire, web, mail, controller });
    } catch (error) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) { res.end(); return; }
      if (error instanceof HttpError) return send(res, error.status, error.message, 'text/plain; charset=utf-8');
      report(error);
      return send(res, 500, 'The starter could not complete this request.', 'text/plain; charset=utf-8');
    }
  }
  return {
    handler: () => (req, res) => { void handle(req, res); },
    workspaceName: () => auth.settings().name,
    close() { health.close(); shared?.close(); auth.close(); },
  };
}
