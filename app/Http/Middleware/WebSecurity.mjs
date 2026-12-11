import { createHmac } from 'node:crypto';
import { HttpError, readBody, same, send } from '../../../packages/wire-node/src/protocol.mjs';
import { opaqueToken, validToken } from '../../Services/Credentials.mjs';

const formType = 'application/x-www-form-urlencoded';
const loopbackHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/i;
const csp = "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

export function screenHeaders(res, secure) {
  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

export function redirect(res, path) {
  res.setHeader('Location', path);
  return send(res, 303, '', 'text/plain; charset=utf-8');
}
export function page(res, status, markup) {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin' });
  res.end(String(markup));
}

function cookie(req, name) {
  const match = (req.headers.cookie ?? '').split(';').map(value => value.trim()).find(value => value.startsWith(name + '='));
  return match?.slice(name.length + 1) ?? '';
}
function appendCookie(res, value) {
  const current = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', current == null ? value : [...[current].flat(), value]);
}

export function createWeb({ secret, origin = null, secure = false }) {
  const authCookie = secure ? '__Host-wire_auth' : 'wire_auth';
  const formCookie = secure ? '__Host-wire_form' : 'wire_form';
  const attrs = `; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  const csrf = (nonce, session) => createHmac('sha256', secret).update(JSON.stringify(['starter-form', nonce, session?.id ?? null])).digest('base64url');
  function address(req) {
    if (origin) return origin;
    const host = req.headers.host ?? '';
    if (!loopbackHost.test(host)) throw new HttpError(400, 'Set PUBLIC_ORIGIN for non-loopback requests');
    try { return new URL(`http://${host}`).origin; }
    catch { throw new HttpError(400, 'Invalid host'); }
  }
  return {
    address,
    token: req => cookie(req, authCookie),
    nonce: req => { const raw = cookie(req, formCookie); return validToken(raw) ? raw : null; },
    form(req, res, session) {
      let nonce = cookie(req, formCookie);
      if (!validToken(nonce)) { nonce = opaqueToken(); appendCookie(res, `${formCookie}=${nonce}${attrs}`); }
      return csrf(nonce, session);
    },
    commit(res, login) {
      if (!login?.token) throw new Error('Authentication did not create a session');
      appendCookie(res, `${authCookie}=${login.token}${attrs}${login.remember ? `; Max-Age=${login.maxAge}` : ''}`);
    },
    clear(res) { appendCookie(res, `${authCookie}=${attrs}; Max-Age=0`); },
    async readForm(req, session, { maxBytes = 4096 } = {}) {
      if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== address(req))) {
        throw new HttpError(403, 'The form origin was not allowed');
      }
      const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (type !== formType) throw new HttpError(415, 'Expected a web form');
      const values = new URLSearchParams((await readBody(req, maxBytes)).toString('utf8'));
      const nonce = cookie(req, formCookie);
      if (values.getAll('_csrf').length !== 1 || !validToken(nonce) || !same(values.get('_csrf'), csrf(nonce, session))) {
        throw new HttpError(403, 'The form expired. Reload the page and try again.');
      }
      const fields = Object.create(null);
      for (const [name, value] of values) {
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,32}$/.test(name) || Object.hasOwn(fields, name)) throw new HttpError(400, 'Invalid form fields');
        fields[name] = value;
      }
      return fields;
    },
  };
}

export function makeLimiter(clock = Date.now) {
  const attempts = new Map();
  const window = 15 * 60 * 1000;
  return {
    consume(req, res, buckets) {
      const at = clock();
      if (attempts.size >= 4096) {
        for (const [key, entry] of attempts) if (entry.expiry <= at) attempts.delete(key);
        if (attempts.size >= 4096) throw new HttpError(429, 'Try again in a few minutes.');
      }
      for (const [key, limit] of buckets) {
        const entry = attempts.get(key);
        if (entry && entry.expiry > at && entry.count >= limit) {
          res.setHeader('Retry-After', String(Math.max(1, Math.ceil((entry.expiry - at) / 1000))));
          throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
        }
      }
      for (const [key] of buckets) {
        const entry = attempts.get(key);
        attempts.set(key, entry && entry.expiry > at ? { ...entry, count: entry.count + 1 } : { count: 1, expiry: at + window });
      }
    },
    clear(key) { attempts.delete(key); },
  };
}

export const isLocal = req => req.socket.remoteAddress === '::1' || /^(?:::ffff:)?127\.[0-9]+\.[0-9]+\.[0-9]+$/i.test(req.socket.remoteAddress ?? '');
