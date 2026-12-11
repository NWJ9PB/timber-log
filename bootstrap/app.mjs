import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import { createLivewire, HttpError } from '../packages/wire-node/src/index.mjs';
import { send } from '../packages/wire-node/src/protocol.mjs';
import { createAuth } from '../app/Services/AccountAuth.mjs';
import { createServerHealth } from '../app/Services/ServerHealth.mjs';
import { createSharedRuntime } from '../app/Services/SharedRuntime.mjs';
import { createWeb, isLocal, makeLimiter, screenHeaders } from '../app/Http/Middleware/WebSecurity.mjs';
import { dispatchWebRequest, dispatchWebSocket, registerWebRoutes } from '../routes/web.mjs';
import { appModuleCatalog } from '../modules/index.mjs';
import { addModuleFields } from '../app/Services/ModuleCatalog.mjs';
import { isApiPath } from '../app/Services/ModuleRegistry.mjs';
import { apiProblem, createApiIngress } from '../app/Http/Api.mjs';

const javascript = 'text/javascript; charset=utf-8';

function canonicalOrigin(value) {
  if (!value) return null;
  let url; try { url = new URL(value); } catch { throw new Error('PUBLIC_ORIGIN must be an HTTP(S) origin'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('PUBLIC_ORIGIN must be an HTTP(S) origin without a path or credentials');
  }
  return url;
}

export function createStarterApp(options = {}) {
  const { database = ':memory:', origin, secret, apiProxySecret, production = false, deliver, topology, requestUsage,
    sharedRuntime = false, linkedWorker = false, moduleCatalog = appModuleCatalog, moduleRegistry = moduleCatalog.registry,
    preview = !production && !deliver, clock = Date.now, onError = error => console.error('Starter request failed:', error?.code ?? error?.name ?? 'Error') } = options;
  const publicUrl = canonicalOrigin(origin);
  const apiIngress = createApiIngress(apiProxySecret);
  if (apiProxySecret && publicUrl?.protocol !== 'https:') throw new Error('WIRE_API_PROXY_SECRET requires an HTTPS PUBLIC_ORIGIN');
  if (production && (preview || publicUrl?.protocol !== 'https:' || !secret || typeof deliver !== 'function')) {
    throw new Error('Production requires HTTPS PUBLIC_ORIGIN, WIRE_SECRET and an email sender; the development inbox must be off');
  }
  if (preview && publicUrl && !['127.0.0.1', 'localhost', '[::1]'].includes(publicUrl.hostname)) throw new Error('The development inbox requires a loopback origin');
  const key = secret ?? randomBytes(32);
  if ((typeof key !== 'string' && !(key instanceof Uint8Array)) || Buffer.byteLength(key) < 32) throw new Error('WIRE_SECRET must be at least 32 bytes');
  const settings = { ...options, production, linkedWorker };
  const integrations = moduleCatalog.build('integrations', settings);
  const providers = moduleCatalog.build('providers');
  if (typeof providers.mailer !== 'function') throw new Error('The Authentication mail provider is required');
  const starterUiFiles = [new URL('../resources/js/app.mjs', import.meta.url),
    ...moduleCatalog.resources.filter(resource => resource.bundle).map(resource => new URL(resource.file))];
  const secure = production || publicUrl?.protocol === 'https:';
  const web = createWeb({ secret: key, origin: publicUrl?.origin, secure });
  const report = error => { try { onError(error); } catch { /* A logger cannot escape a request. */ } };
  const auth = createAuth({ database, clock, moduleCatalog, migrateSchema: !linkedWorker });
  const requests = new WeakMap();
  let shared, health, mail, runtime, closed = false;
  function close() {
    if (closed) return;
    closed = true;
    for (const resource of [runtime, health, shared, auth]) {
      try { resource?.close(); } catch (error) { report(error); }
    }
  }
  function context(req, res) {
    const previous = requests.get(req);
    if (previous) return previous;
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) throw new HttpError(400, 'Invalid request URL');
    const base = web.address(req);
    const url = new URL(req.url, base);
    const authToken = isApiPath(url.pathname) ? null : web.token(req);
    const session = auth.session(authToken);
    const result = { req, res, auth, authToken, session, user: session?.user ?? null, identity: session?.id ?? null,
      origin: base, url, apiIngress: apiIngress(req, url), preview: preview && isLocal(req), config: auth.settings(), serverStatus: health.snapshot,
      moduleRegistry, modules: moduleRegistry.view(auth.moduleFlags()), maintenance: auth.maintenance(), branding: auth.branding(),
      mailMode: deliver ? 'Configured SMTP' : preview && isLocal(req) ? 'Browser-local preview' : 'Not configured' };
    result.sendAccountMail = (kind, link) => sendMail(kind, link, result);
    let formToken;
    result.formToken = () => formToken ??= web.form(req, res, session);
    const augmented = addModuleFields(result, runtime.context, 'request context');
    requests.set(req, augmented);
    return augmented;
  }
  const sendMail = (kind, issue, ctx) => {
    const nonce = ctx.preview ? web.nonce(ctx.req) : null;
    void mail.send(kind, issue, { origin: ctx.origin, nonce, name: ctx.config.name }).catch(() => report(new Error('Email delivery failed')));
  };
  try {
    shared = sharedRuntime ? createSharedRuntime({ database, secret: key, clock }) : null;
    health = createServerHealth({ database, topology, requestUsage });
    mail = providers.mailer({ deliver, preview, clock, sharedInbox: shared?.inbox });
    const rate = shared?.rate ?? makeLimiter(clock);
    const wire = createLivewire({ secret: key, secure, origin: publicUrl?.origin, release: 'starter-2', getContext: context, onError,
      sessionStore: shared?.sessionStore, fileStore: shared?.fileStore })
      .resource('/wire-mark.svg', new URL('../public/images/wire-mark.svg', import.meta.url), 'image/svg+xml')
      .resource('/starter.css', new URL('../resources/css/app.css', import.meta.url), 'text/css; charset=utf-8')
      .resource('/shell.css', new URL('../resources/css/shell.css', import.meta.url), 'text/css; charset=utf-8');
    const baseServices = { auth, wire, web, mail, rate, report };
    for (const { path, file, type } of moduleCatalog.resources) wire.resource(path, new URL(file), type);
    registerWebRoutes(wire, moduleRegistry);
    runtime = moduleCatalog.start({ ...baseServices, sendMail, clock, settings, integrations, moduleRegistry, sharedRuntime }, baseServices);
  } catch (error) { close(); throw error; }
  const { services } = runtime;

  let starterUi;
  async function handle(req, res) {
    screenHeaders(res, secure);
    try {
      const ctx = context(req, res);
      if (ctx.url.pathname === '/starter-ui.mjs' && (req.method === 'GET' || req.method === 'HEAD')) {
        // Ship both sets of document listeners in the original shell request, without a browser import or build step.
        starterUi ??= (await Promise.all(starterUiFiles.map(file => readFile(file, 'utf8')))).join('\n;\n');
        return send(res, 200, starterUi, javascript);
      }
      return await dispatchWebRequest(req, res, { ...services, ctx });
    } catch (error) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) { res.end(); return; }
      if (isApiPath((req.url ?? '').split('?')[0])) {
        if (error instanceof HttpError) return apiProblem(res, error.status, error.message);
        report(error);
        return apiProblem(res, 500, 'The API could not complete this request.');
      }
      if (error instanceof HttpError) return send(res, error.status, error.message, 'text/plain; charset=utf-8');
      report(error);
      return send(res, 500, 'The starter could not complete this request.', 'text/plain; charset=utf-8');
    }
  }
  return {
    handler: () => (req, res) => { void handle(req, res); },
    upgrade(req, socket, head) {
      socket.once('error', () => socket.destroy());
      try { dispatchWebSocket(context(req, null), socket, head, services); }
      catch (error) {
        const status = error instanceof HttpError ? error.status : 500;
        if (!(error instanceof HttpError)) report(error);
        if (!socket.destroyed) socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? 'Error'}\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n`);
      }
    },
    closeSockets: runtime.closeSockets,
    workspaceName: () => auth.settings().name,
    close,
  };
}
