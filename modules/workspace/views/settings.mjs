import { html } from '../../../packages/wire-node/src/index.mjs';
import { guestCard, layout } from '../../../resources/views/layouts/app.mjs';
import { confirmInput, emailInput, errors, flash, passwordInput, post, submit } from '../../../resources/views/forms.mjs';

const tabs = [ ['Profile', '/settings/profile'], ['Password', '/settings/password'], ['Appearance', '/settings/appearance'] ];
export function settings(ctx, section, caption, content) {
  return html`<section class="settings-shell"><div class="page-heading"><div class="eyebrow">ACCOUNT</div><h1>Settings</h1><p>Manage your account and preferences.</p></div>
    <div class="settings-grid"><nav aria-label="Settings navigation">${tabs.map(([label,url]) => html`<a class="tab ${section === label ? 'active' : ''}" href="${url}"${section === label ? html` aria-current="page"` : ''}${label === 'Password' ? '' : html` wire:navigate`}>${label}</a>`)}</nav>
    <div class="settings-content"><h2>${section}</h2><p class="subtle-text">${caption}</p>${content}</div></div></section>`;
}

export function passwordScreen(ctx, fields = {}, panel = 'password') {
  const counts = ctx.auth.countSessions(ctx.user.id);
  const markup = settings(ctx, 'Password', 'Update your password and manage your active sessions.', html`
    ${flash(ctx.url.searchParams.get('updated') === '1' ? 'Password updated. Other sessions were signed out.' : ctx.url.searchParams.get('revoked') === '1' ? 'Other sessions were signed out.' : '')}
    ${panel === 'password' ? errors(fields) : ''}
    ${post('/settings/password', ctx, html`${passwordInput('current-password', 'Current password', 'current')}${passwordInput('new-password', 'New password')}${confirmInput()}<div>${submit('Update password')}</div>`, 'form-grid narrow')}
    <section class="settings-block"><h3>Active sessions</h3><p>${counts} active ${counts === 1 ? 'session' : 'sessions'}, including this browser.</p>
    ${post('/settings/sessions/revoke', ctx, html`<button class="button subtle" type="submit">Log out other sessions</button>`, 'inline-action')}</section>
    <section class="settings-block"><h3>Delete account</h3><p>Deleting your account removes its settings and signs out all sessions. It cannot be undone.</p>
    ${panel === 'delete' ? errors(fields) : ''}${post('/settings/account/delete', ctx, html`${passwordInput('current-password', 'Confirm current password', 'current', 'delete-current-password')}
      <label class="checkbox"><input type="checkbox" name="confirm" value="yes" required>I understand this cannot be undone.</label><div><button class="button destructive" type="submit">Delete account</button></div>`, 'form-grid narrow')}</section>`);
  return layout({ title: 'Password settings', context: ctx, content: markup });
}

export function emailScreen(ctx, fields = {}, address) {
  const contents = html`${errors(fields)}${post('/settings/email', ctx, html`${emailInput(address ?? ctx.user.email)}${passwordInput('current-password', 'Current password', 'current')}${submit('Update email address')}`, 'form-grid')}
    <p class="auth-switch"><a href="${ctx.user.emailVerifiedAt != null ? '/settings/profile' : '/verify-email'}">Cancel</a></p>`;
  return guestCard(ctx, 'Change email address', 'You will need to verify a new email address.', contents);
}