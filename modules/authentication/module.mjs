import { destination } from '../../app/Http/Middleware/Access.mjs';
import { page, redirect } from '../../app/Http/Middleware/WebSecurity.mjs';
import { devMail, registrationClosed, welcome } from '../../resources/views/layouts/app.mjs';
import { maintenanceScreen } from '../../resources/views/auth/Maintenance.mjs';
import { send } from '../../packages/wire-node/src/protocol.mjs';

function form(path, access, methods = ['GET', 'POST']) {
  return { path, access, methods, handle(ctx, { controller }) {
    return ctx.req.method === 'POST' ? controller.submit(path, ctx) : controller.view(path, ctx);
  } };
}

export const authentication = {
  id: 'authentication', title: 'Authentication', area: 'foundation', required: true,
  description: 'Sign-in, registration, email verification, password recovery and local mail preview.',
  native: [
    { path: '/', methods: ['GET'], access: 'public', handle: ctx => ctx.user ? redirect(ctx.res, destination(ctx.user, ctx.maintenance)) : page(ctx.res, 200, welcome(ctx)) },
    form('/login', 'guest'),
    { ...form('/register', 'guest'), handle(ctx, { controller }) {
      if (!ctx.config.registrationOpen) return page(ctx.res, 403, registrationClosed(ctx));
      return ctx.req.method === 'POST' ? controller.submit('/register', ctx) : controller.view('/register', ctx);
    } },
    form('/logout', 'signed-in', ['POST']),
    { path: '/maintenance', methods: ['GET'], access: 'signed-in', handle: maintenanceScreen },
    form('/forgot-password', 'guest'),
    form('/reset-password', 'public'),
    form('/verify-email', 'unverified'),
    form('/verify-email/resend', 'unverified', ['POST']),
    { path: '/dev/mail', methods: ['GET'], access: 'public', handle(ctx, { auth, web, mail }) {
      if (!ctx.preview) return send(ctx.res, 404, 'Not found', 'text/plain; charset=utf-8');
      const live = mail.list(web.nonce(ctx.req)).filter(message => auth.tokenAvailable(new URL(message.url).searchParams.get('token'), message.kind === 'invite' ? 'reset' : message.kind));
      return page(ctx.res, 200, devMail(ctx, live));
    } },
  ],
};
