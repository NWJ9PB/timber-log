import { html } from '../../../packages/wire-node/src/index.mjs';
import { guestCard, icon, layout, registrationOpen, workspaceName } from '../../../resources/views/layouts/app.mjs';
import { confirmInput, emailInput, errors, flash, input, passwordInput, post, submit } from '../../../resources/views/forms.mjs';

export function welcome(ctx) {
  return layout({ title: 'Home', context: ctx, content: html`<section class="hero">
    <div class="eyebrow"><span></span> NODE.JS APPLICATION BOILERPLATE</div><h1 data-workspace-name>${workspaceName(ctx)}</h1>
    <p>Start with accounts, settings, and an admin console. Give the workspace your own name and add the modules your app needs.</p>
    <div class="hero-actions">${registrationOpen(ctx) ? html`<a class="button primary" href="/register">Create an account ${icon('arrow')}</a>` : ''}<a class="button ${registrationOpen(ctx) ? 'subtle' : 'primary'}" href="/login">Log in</a></div>
    <div class="hero-grid"><article>${icon('user')}<h2>Accounts</h2><p>Registration and email verification.</p></article>
      <article>${icon('lock')}<h2>Security</h2><p>Password recovery and session controls.</p></article>
      <article>${icon('sliders')}<h2>Settings</h2><p>Live profile updates and appearance.</p></article></div>
  </section>` });
}

const mailbox = context => context.preview ? html`<a class="dev-link" href="/dev/mail">Open local email inbox ${icon('arrow')}</a>` : '';

export function registrationClosed(ctx) {
  return guestCard(ctx, 'Registration is closed', 'Ask an administrator for an invitation, or sign in to an existing account.', html`<p class="auth-switch"><a href="/login">Back to login</a></p>`);
}

export function authScreen(kind, ctx, { fields = {}, values = {}, token = '', available = false, invitation = false } = {}) {
  const issues = errors(fields);
  if (kind === 'login') return guestCard(ctx, 'Log in', 'Enter your email and password.', html`${flash(ctx.url.searchParams.get('reset') === '1' ? 'Password reset. Log in with your new password.' : ctx.url.searchParams.get('deleted') === '1' ? 'Your account has been deleted.' : ctx.url.searchParams.get('invited') === '1' ? 'Account activated. Log in to continue.' : '')}${issues}
    ${post('/login', ctx, html`${emailInput(values.email, 'username')}${passwordInput()}<div class="form-line"><label class="checkbox"><input type="checkbox" name="remember" value="yes"${values.remember ? html` checked` : ''}>Remember me</label><a href="/forgot-password">Forgot password?</a></div>${submit('Log in')}`, 'form-grid')}
    ${registrationOpen(ctx) ? html`<p class="auth-switch">No account? <a href="/register">Create an account</a></p>` : html`<p class="auth-switch">New accounts require an invitation.</p>`}`);
  if (kind === 'register') return guestCard(ctx, 'Create an account', 'Sign up to access your dashboard.', html`${issues}${post('/register', ctx, html`
    ${input('Name', 'name', { value: values.name, autocomplete:'name', max:80 })}${emailInput(values.email)}${passwordInput('new-password')}${confirmInput()}
    <small>Use at least 12 characters.</small>${submit('Create account')}`, 'form-grid')}<p class="auth-switch">Already registered? <a href="/login">Log in</a></p>`);
  if (kind === 'forgot') return guestCard(ctx, 'Forgot password?', 'We’ll send a password reset link if the address is registered.', html`
    ${flash(ctx.url.searchParams.get('sent') === '1' ? 'If an account exists for that email, you’ll receive a reset link.' : '')}${issues}
    ${post('/forgot-password', ctx, html`${emailInput(values.email)}${submit('Send reset link')}`, 'form-grid')}${mailbox(ctx)}<p class="auth-switch"><a href="/login">Back to login</a></p>`);
  if (kind === 'reset') return guestCard(ctx, invitation ? 'Accept invitation' : 'Reset password', invitation ? 'Set a password to activate your verified account.' : 'Choose a new password for your account.', html`${issues}
    ${available ? post('/reset-password', ctx, html`<input type="hidden" name="token" value="${token}">${passwordInput('new-password')}${confirmInput()}${submit(invitation ? 'Activate account' : 'Reset password')}`, 'form-grid') : html`<p>This link is invalid or has expired. <a href="/forgot-password">Request a new link</a>.</p>`}`);
  if (kind === 'verify') return guestCard(ctx, 'Verify email address', html`Confirm the email address <strong>${ctx.user?.email}</strong> to open your dashboard.`, html`${issues}
    ${flash(ctx.url.searchParams.get('sent') === '1' ? 'Another verification link was requested.' : '')}
    ${available ? post('/verify-email', ctx, html`<input type="hidden" name="token" value="${token}">${submit('Verify email address')}`, 'form-grid') : html`
      <p class="callout">Open the verification link from your email, then confirm on this page.</p>${post('/verify-email/resend', ctx, html`${submit('Resend verification email')}`, 'form-grid')}`}
    ${mailbox(ctx)}<p class="auth-switch">Wrong address? <a href="/settings/email">Change email address</a></p>`);
  throw new TypeError('Unknown auth screen');
}

export function devMail(ctx, list) {
  return guestCard(ctx, 'Local email inbox', 'Development only. These messages are scoped to this browser and this server process.', html`
    ${list.length ? html`<ul class="inbox">${list.map(message => html`<li><strong>${message.subject}</strong><small>${message.to}</small>
    <a href="${message.path}">${message.kind === 'verify' ? 'Verify email address' : message.kind === 'invite' ? 'Accept invitation' : 'Reset password'} ${icon('arrow')}</a></li>`)}</ul>` : html`<p class="callout">No local messages for this browser.</p>`}
    <p class="auth-switch"><a href="/">Back to starter</a></p>`);
}