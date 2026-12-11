import { STATUS_CODES } from 'node:http';
import { isIP, SocketAddress } from 'node:net';
import { HttpError, same, send } from '../../packages/wire-node/src/protocol.mjs';
import { isLocal } from './Middleware/WebSecurity.mjs';
import { maintenanceBlocks } from './Middleware/Access.mjs';

const realm = 'Bearer realm="Baseplate API"';
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);

function singleHeader(req, name) {
  const values = req.headersDistinct?.[name];
  return values?.length === 1 ? values[0] : null;
}

function ipAddress(value) {
  const family = isIP(value);
  if (family === 4) return value;
  if (family === 6 && !value.includes('%')) {
    return new SocketAddress({ address: value, family: 'ipv6' }).address.replace(/^::ffff:(?=\d+\.)/, '');
  }
  return '';
}

export function createApiIngress(proxySecret = '') {
  if (proxySecret !== '' && (typeof proxySecret !== 'string' || proxySecret.length !== 64 || !/^[a-f0-9]+$/i.test(proxySecret))) {
    throw new Error('WIRE_API_PROXY_SECRET must be 64 hexadecimal characters');
  }
  return (req, url) => {
    const local = isLocal(req), peer = ipAddress(req.socket.remoteAddress);
    if (proxySecret) {
      // Only the configured local proxy may assert the original scheme and client IP.
      const client = local && same(singleHeader(req, 'x-wire-api-proxy'), proxySecret) &&
        singleHeader(req, 'x-forwarded-proto') === 'https' && ipAddress(singleHeader(req, 'x-forwarded-for'));
      return { allowed: url.protocol === 'https:' && Boolean(client), clientAddress: client || peer };
    }
    const allowed = url.protocol === 'https:' ? req.socket.encrypted === true :
      url.protocol === 'http:' && local && loopbackHosts.has(url.hostname);
    return { allowed, clientAddress: peer };
  };
}

export function apiProblem(res, status, detail) {
  return send(res, status, JSON.stringify({ type: 'about:blank', title: STATUS_CODES[status], status, detail }),
    'application/problem+json; charset=utf-8');
}

export async function dispatchApi(ctx, { rate, report }) {
  const { req, res, url, modules, moduleRegistry } = ctx;
  res.setHeader('Vary', 'Authorization');
  try {
    const route = moduleRegistry.matchRequest(url.pathname, 'GET');
    if (route?.access !== 'api' || !modules.isEnabled(route.moduleId)) {
      return apiProblem(res, 404, 'API endpoint not found.');
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.setHeader('Allow', 'GET, HEAD');
      return apiProblem(res, 405, 'Use GET or HEAD for this endpoint.');
    }
    if (['access_token', 'api_key', 'token'].some(key => url.searchParams.has(key))) {
      return apiProblem(res, 400, 'Do not send credentials in the URL.');
    }
    if (!ctx.apiIngress.allowed) return apiProblem(res, 403, 'API requests require HTTPS.');
    let principal = null;
    const address = ctx.apiIngress.clientAddress;
    if (route.apiScope === null) rate.consume(req, res, [[`api-public:${address}`, 600]]);
    else {
      const header = req.headers.authorization;
      const token = req.headersDistinct.authorization?.length === 1 && /^Bearer +([^ ]+)$/i.exec(header)?.[1];
      principal = token && ctx.auth.apiTokens.authenticate(token);
      if (!principal) {
        rate.consume(req, res, [[`api-invalid:${address}`, 120]]);
        res.setHeader('WWW-Authenticate', header ? `${realm}, error="invalid_token"` : realm);
        return apiProblem(res, 401, 'A valid bearer token is required.');
      }
      rate.consume(req, res, [[`api-token:${principal.tokenId}`, 300]]);
      if (!principal.scopes.includes(route.apiScope)) {
        res.setHeader('WWW-Authenticate', `${realm}, error="insufficient_scope", scope="${route.apiScope}"`);
        return apiProblem(res, 403, 'The token does not have the required scope.');
      }
      if (maintenanceBlocks(principal.user, ctx.maintenance)) return apiProblem(res, 503, 'The workspace is in maintenance mode.');
    }
    return send(res, 200, await route.handle(ctx, principal));
  } catch (error) {
    if (error instanceof HttpError) return apiProblem(res, error.status, error.message);
    report(error);
    return apiProblem(res, 500, 'The API could not complete this request.');
  }
}
