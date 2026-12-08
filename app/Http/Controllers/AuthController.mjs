import { HttpError } from '../../../packages/wire-node/src/index.mjs';
import { AuthError } from '../../Services/AccountAuth.mjs';
import { normalizeEmail, validEmail, validToken } from '../../Services/Credentials.mjs';
import { authScreen, emailScreen, passwordScreen } from '../../../resources/views/layouts/app.mjs';
import { send } from '../../../packages/wire-node/src/protocol.mjs';
import { destination } from '../Middleware/Access.mjs';
import { page, redirect } from '../Middleware/WebSecurity.mjs';

const confirmPassword = form => {
  if (form.password !== form.confirmation) throw new AuthError({ confirmation: 'The passwords do not match.' });
};

export function createAuthController({ auth, web, rate, sendMail }) {
  function badLink() { return new AuthError({ token: 'This link is invalid or has expired.' }); }

  async function processForm(path, ctx, form) {
    const { req, res, user, authToken } = ctx;
    const source = req.socket.remoteAddress ?? '';
    const address = normalizeEmail(form.email);
    const emailKey = address.slice(0, 254);
    const useRate = (key, limit, identity, perIdentity) => rate.consume(req, res, [
      [`${key}:ip:${source}`, limit], ...(identity ? [[`${key}:subject:${identity}`, perIdentity]] : []),
    ]);
    switch (path) {
      case '/login': {
        useRate('login', 35, `${source}:${emailKey}`, 5);
        const login = await auth.authenticate(address, form.password, { remember: form.remember === 'yes' });
        if (!login) throw new AuthError({ login: 'Email or password was incorrect.' });
        rate.clear(`login:subject:${source}:${emailKey}`);
        web.commit(res, login);
        return redirect(res, destination(login.user, ctx.maintenance));
      }
      case '/register': {
        useRate('register', 10);
        confirmPassword(form);
        const registered = await auth.register(form);
        web.commit(res, auth.startSession(registered.id));
        sendMail('verify', auth.createVerification(registered.id), ctx);
        return redirect(res, destination(registered, ctx.maintenance));
      }
      case '/logout':
        auth.endSession(authToken); web.clear(res); return redirect(res, '/login');
      case '/forgot-password':
        useRate('forgot', 15, emailKey, 4);
        if (!validEmail(address)) throw new AuthError({ email: 'Enter a valid email address.' });
        sendMail('reset', auth.createPasswordReset(address), ctx);
        return redirect(res, '/forgot-password?sent=1');
      case '/reset-password': {
        useRate('reset', 12);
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
        useRate('verify', 20, user.id, 4);
        sendMail('verify', auth.createVerification(user.id), ctx);
        return redirect(res, '/verify-email?sent=1');
      case '/settings/email': {
        useRate('email', 15, user.id, 5);
        const changed = await auth.changeEmail(user.id, form.email, form.current, authToken);
        if (changed.emailVerifiedAt != null) return redirect(res, '/settings/profile');
        sendMail('verify', auth.createVerification(changed.id), ctx);
        return redirect(res, '/verify-email');
      }
      case '/settings/password': {
        useRate('password', 20, user.id, 6);
        confirmPassword(form);
        web.commit(res, await auth.changePassword(authToken, form.current, form.password));
        return redirect(res, '/settings/password?updated=1');
      }
      case '/settings/sessions/revoke':
        auth.revokeOtherSessions(authToken); return redirect(res, '/settings/password?revoked=1');
      case '/settings/account/delete':
        useRate('delete', 15, user.id, 5);
        if (form.confirm !== 'yes') throw new AuthError({ confirmation: 'Confirm that you want to delete this account.' });
        await auth.deleteAccount(authToken, form.current);
        web.clear(res); return redirect(res, '/login?deleted=1');
      default: throw new HttpError(404, 'Not found');
    }
  }

  function formView(path, ctx, { form = {}, fields, status = 200 } = {}) {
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
    } else if (path === '/settings/email') markup = emailScreen(ctx, fields, form.email);
    else if (path === '/settings/password' || path === '/settings/account/delete') markup = passwordScreen(ctx, fields, path.endsWith('/delete') ? 'delete' : 'password');
    else return send(ctx.res, 404, 'Not found', 'text/plain; charset=utf-8');
    return page(ctx.res, status, markup);
  }

  return {
    view: formView,
    async submit(path, ctx) {
      const form = await web.readForm(ctx.req, ctx.session);
      try { return await processForm(path, ctx, form); }
      catch (error) {
        if (!(error instanceof AuthError)) throw error;
        return formView(path, ctx, { form, fields: error.fields, status: 422 });
      }
    },
  };
}
