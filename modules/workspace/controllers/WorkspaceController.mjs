import { HttpError, send } from '../../../packages/wire-node/src/protocol.mjs';
import { AuthError } from '../../../app/Services/AccountAuth.mjs';
import { confirmPassword, formController, limitForm } from '../../../app/Http/NativeForms.mjs';
import { page, redirect } from '../../../app/Http/Middleware/WebSecurity.mjs';
import { emailScreen, passwordScreen } from '../views/settings.mjs';

export function createWorkspaceController({ auth, web, rate, sendMail }) {
  async function processForm(path, ctx, form) {
    const { res, user, authToken } = ctx;
    switch (path) {
      case '/settings/email': {
        limitForm(rate, ctx, 'email', 15, user.id, 5);
        const changed = await auth.changeEmail(user.id, form.email, form.current, authToken);
        if (changed.emailVerifiedAt != null) return redirect(res, '/settings/profile');
        sendMail('verify', auth.createVerification(changed.id), ctx);
        return redirect(res, '/verify-email');
      }
      case '/settings/password': {
        limitForm(rate, ctx, 'password', 20, user.id, 6);
        confirmPassword(form);
        web.commit(res, await auth.changePassword(authToken, form.current, form.password));
        return redirect(res, '/settings/password?updated=1');
      }
      case '/settings/sessions/revoke':
        auth.revokeOtherSessions(authToken); return redirect(res, '/settings/password?revoked=1');
      case '/settings/account/delete':
        limitForm(rate, ctx, 'delete', 15, user.id, 5);
        if (form.confirm !== 'yes') throw new AuthError({ confirmation: 'Confirm that you want to delete this account.' });
        await auth.deleteAccount(authToken, form.current);
        web.clear(res); return redirect(res, '/login?deleted=1');
      default: throw new HttpError(404, 'Not found');
    }
  }

  function view(path, ctx, { form = {}, fields, status = 200 } = {}) {
    let markup;
    if (path === '/settings/email') markup = emailScreen(ctx, fields, form.email);
    else if (path === '/settings/password' || path === '/settings/account/delete') markup = passwordScreen(ctx, fields, path.endsWith('/delete') ? 'delete' : 'password');
    else return send(ctx.res, 404, 'Not found', 'text/plain; charset=utf-8');
    return page(ctx.res, status, markup);
  }

  return formController(web, view, processForm);
}