import { HttpError } from '../packages/wire-node/src/index.mjs';
import { accessGranted, destination, maintenanceBlocks, ready } from '../app/Http/Middleware/Access.mjs';
import { redirect } from '../app/Http/Middleware/WebSecurity.mjs';
import { isBrandingPath } from '../app/Services/BrandingAssets.mjs';
import { isApiPath, isPlatformPath } from '../app/Services/ModuleRegistry.mjs';
import { dispatchApi } from '../app/Http/Api.mjs';
import { layout } from '../resources/views/layouts/app.mjs';

function requireEnabled(ctx, route) {
  if (!ctx.modules.isEnabled(route.moduleId)) throw new HttpError(404, 'Module unavailable');
}

export function registerWebRoutes(wire, registry) {
  for (const route of registry.pages) wire.component(route.name, route.component).page(route.path, route.name, {
    title: route.title, layout, props: route.props,
    middleware(ctx) {
      if (!accessGranted(route.access, ctx)) return false;
      if (maintenanceBlocks(ctx.user, ctx.maintenance)) throw new HttpError(503, 'The workspace is in maintenance mode');
      if (isPlatformPath(ctx.url.pathname) || registry.matchRequest(ctx.url.pathname, 'GET') !== route) throw new HttpError(404, 'Module route unavailable');
      requireEnabled(ctx, route);
      return true;
    },
  });
  return wire;
}

function rejectBrowserAccess(access, ctx) {
  if (access === 'guest') return redirect(ctx.res, destination(ctx.user, ctx.maintenance));
  if (!ctx.user) return redirect(ctx.res, '/login');
  if (access === 'unverified') return redirect(ctx.res, '/dashboard');
  if (!ready(ctx)) return redirect(ctx.res, '/verify-email');
  throw new HttpError(403, 'Administrator access required');
}

export function dispatchWebSocket(ctx, socket, head, services) {
  const route = ctx.moduleRegistry.matchRequest(ctx.url.pathname, 'GET');
  if (ctx.req.method !== 'GET' || ctx.url.search || !route?.upgrade) throw new HttpError(404, 'WebSocket route not found');
  if (ctx.req.headers.origin !== ctx.origin) throw new HttpError(403, 'WebSocket origin was not allowed');
  if (!accessGranted(route.access, ctx)) throw new HttpError(ctx.user ? 403 : 401, 'WebSocket access required');
  if (maintenanceBlocks(ctx.user, ctx.maintenance)) throw new HttpError(503, 'The workspace is in maintenance mode');
  requireEnabled(ctx, route);
  route.upgrade(ctx, socket, head, services);
}

export async function dispatchWebRequest(req, res, services) {
  const { ctx, wire } = services;
  const path = ctx.url.pathname;
  if (isApiPath(path)) return dispatchApi(ctx, services);
  if (isBrandingPath(path)) {
    if (!services.brandingAsset) throw new HttpError(404, 'Branding asset not found');
    return services.brandingAsset(ctx);
  }
  const blocked = maintenanceBlocks(ctx.user, ctx.maintenance);
  if (isPlatformPath(path)) {
    if (blocked && /^\/_wire\/(?:upload|preview|download)(?:\/|$)/.test(path)) throw new HttpError(503, 'The workspace is in maintenance mode');
    return await wire.handle(req, res);
  }
  const safeRead = req.method === 'GET' || req.method === 'HEAD';
  const exempt = (path === '/maintenance' && safeRead) || (path === '/logout' && req.method === 'POST');
  if (blocked && !exempt) {
    if (safeRead) return redirect(res, '/maintenance');
    throw new HttpError(503, 'The workspace is in maintenance mode');
  }
  const route = ctx.moduleRegistry.matchRequest(path, req.method);
  if (route) {
    if (!accessGranted(route.access, ctx)) return rejectBrowserAccess(route.access, ctx);
    requireEnabled(ctx, route);
    if (route.handle) return await route.handle(ctx, services);
  } else if ((path === '/admin' || path.startsWith('/admin/')) && !accessGranted('admin', ctx)) {
    return rejectBrowserAccess('admin', ctx);
  }
  return await wire.handle(req, res);
}
