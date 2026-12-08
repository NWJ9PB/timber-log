import { HttpError, send } from '../../../packages/wire-node/src/protocol.mjs';
import { AuthError } from '../../../app/Services/AccountAuth.mjs';
import { normalizeEmail, validEmail, validToken } from '../../../app/Services/Credentials.mjs';
import { confirmPassword, formController, limitForm } from '../../../app/Http/NativeForms.mjs';
import { destination } from '../../../app/Http/Middleware/Access.mjs';
import { page, redirect } from '../../../app/Http/Middleware/WebSecurity.mjs';
import { authScreen } from '../views/screens.mjs';

export function createAuthController({ auth, web, rate, sendMail }) {
  function badLink() { return new AuthError({ token: 'This link is invalid or has expired.' }); }

  async function processForm(path, ctx, form) {
    const { req, res, user, authToken } = ctx;
    const address = normalizeEmail(form.email);
    const emailKey = address.slice(0, 254);
    switch (path) {
      case '/login': {
        const subject = `${req.socket.remoteAddress ?? ''}:${emailKey}`;
        limitForm(rate, ctx, 'login', 35, subject, 5);
        const login = await auth.authenticate(address, form.password, { remember: form.remember === 'yes' });
        if (!login) throw new AuthError({ login: 'Email or password was incorrect.' });
        rate.clear(`login:subject:${subject}`);
        web.commit(res, login);
        return redirect(res, destination(login.user, ctx.maintenance));
      }
      case '/register': {
        limitForm(rate, ctx, 'register', 10);
        confirmPassword(form);
        const registered = await auth.register(form);
        web.commit(res, auth.startSession(registered.id));
        sendMail('verify', auth.createVerification(registered.id), ctx);
        return redirect(res, destination(registered, ctx.maintenance));
      }
      case '/logout':
        auth.endSession(authToken); web.clear(res); return redirect(res, '/login');
      case '/forgot-password':
        limitForm(rate, ctx, 'forgot', 15, emailKey, 4);
        if (!validEmail(address)) throw new AuthError({ email: 'Enter a valid email address.' });
        sendMail('reset', auth.createPasswordReset(address), ctx);
        return redirect(res, '/forgot-password?sent=1');
      case '/reset-password': {
        limitForm(rate, ctx, 'reset', 12);
        confirmPassword(form);
        const invitation = auth.isInvitation(form.token);
        if (!await auth.resetPassword(form.token, form.password)) throw badLink();
        if (authToken) { auth.endSession(authToken); web.clear(res); }
        return redirect(res, invitation ? '/login?invited=1' : '/login?reset=1');
      }
      case '/verify-email':
        if (!auth.verifyEmail(form.token, user.id, ctx.session.id)) throw badLink();
        return redirect(res, '/dashboard');
      case '/verify-email/resend':
        limitForm(rate, ctx, 'verify', 20, user.id, 4);
        sendMail('verify', auth.createVerification(user.id), ctx);
        return redirect(res, '/verify-email?sent=1');
      default: throw new HttpError(404, 'Not found');
    }
  }

  function view(path, ctx, { form = {}, fields, status = 200 } = {}) {
    const token = fields ? form.token : ctx.url.searchParams.get('token');
    const values = { name: form.name, email: form.email, remember: form.remember === 'yes' };
    const options = { fields, values, token };
    let markup;
    if (path === '/login' || path === '/register') markup = authScreen(path.slice(1), ctx, options);
    else if (path === '/forgot-password') markup = authScreen('forgot', ctx, options);
    else if (path === '/reset-password') markup = authScreen('reset', ctx, { ...options, available: auth.tokenAvailable(token, 'reset'), invitation: auth.isInvitation(token) });
    else if (path === '/verify-email' || path === '/verify-email/resend') {
      const available = auth.tokenAvailable(token, 'verify', ctx.user.id);
      markup = authScreen('verify', ctx, { ...options, fields: fields ?? (token && (!validToken(token) || !available) ? badLink().fields : undefined), available });
    } else return send(ctx.res, 404, 'Not found', 'text/plain; charset=utf-8');
    return page(ctx.res, status, markup);
  }

  return formController(web, view, processForm);
}