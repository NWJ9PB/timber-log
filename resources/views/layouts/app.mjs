import { html, raw } from '../../../packages/wire-node/src/index.mjs';
import { brandImageUrl, palettePath, versionedBranding } from '../../../app/Services/BrandingAssets.mjs';
import { defaultWorkspaceName } from '../../../config/workspace.mjs';

const glyphs = {
  grid: 'M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z',
  sliders: 'M4 7h16M4 17h16M9 4v6m6 4v6',
  signout: 'M10 17l5-5-5-5m5 5H3M13 4h7v16h-7',
  chevron: 'm7 10 5 5 5-5',
  mail: 'M3 5h18v14H3zm0 1 9 7 9-7',
  lock: 'M6 10h12v11H6zm2 0V7a4 4 0 0 1 8 0v3m-4 4v3',
  user: 'M5 21v-3c0-5 14-5 14 0v3M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  arrow: 'M4 12h15m-7-7 7 7-7 7', sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2m-2 5a5 5 0 1 1-10 0 5 5 0 0 1 10 0z',
  moon: 'M20 15A8 8 0 0 1 9 4a8 8 0 1 0 11 11z', monitor: 'M3 4h18v12H3zm9 12v4m-5 0h10',
  activity: 'M3 12h4l3-7 4 14 3-7h4', module: 'M12 3 3 8v8l9 5 9-5V8l-9-5zm0 9 9-4m-9 4L3 8m9 4v9',
};
export const icon = key => html`<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${glyphs[key] ?? ''}"></path></svg>`;
const workspace = ctx => ctx.config?.name ?? defaultWorkspaceName;
const workspaceLabel = ctx => html`<span data-workspace-name>${workspace(ctx)}</span>`;
const registrationOpen = ctx => ctx.config?.registrationOpen !== false;
function brand(ctx, sidebar = false) {
  const settings = ctx.branding;
  if (sidebar && settings?.sidebarStyle === 'banner' && settings.hasSidebarBanner) {
    return html`<a class="brand sidebar-brand-banner" data-workspace-brand-label href="/" aria-label="${workspace(ctx)}"><img data-sidebar-banner
      src="${brandImageUrl('sidebar-banner', settings.revision)}" width="480" height="144" alt=""></a>`;
  }
  const icon = settings?.hasIcon ? brandImageUrl('icon', settings.revision) : '/wire-mark.svg';
  return html`<a class="brand" href="/"><img class="workspace-icon" src="${icon}" width="32" height="32" alt="">${workspaceLabel(ctx)}</a>`;
}

export function authenticationBanner(ctx) {
  return ctx.branding?.hasAuthBanner ? html`<img data-auth-banner class="auth-brand-banner"
    src="${brandImageUrl('auth-banner', ctx.branding.revision)}" width="1200" height="400" alt="">` : '';
}

function faviconLinks(ctx) {
  if (!ctx.branding?.hasIcon) return html`<link rel="icon" href="/wire-mark.svg" type="image/svg+xml">`;
  const rev = ctx.branding.revision;
  return html`<link rel="icon" href="${brandImageUrl('favicon', rev)}" type="image/x-icon">
    <link rel="icon" href="${brandImageUrl('favicon32', rev)}" type="image/png" sizes="32x32">
    <link rel="apple-touch-icon" href="${brandImageUrl('touch', rev)}" sizes="180x180">`;
}
export function post(action, ctx, content, className = '') {
  return html`<form method="post" action="${action}" class="${className}"><input type="hidden" name="_csrf" value="${ctx.formToken()}">${content}</form>`;
}
const logout = ctx => post('/logout', ctx, html`<button class="nav-link" type="submit">${icon('signout')}Log out</button>`, 'signout');

function accountMenu(context) {
  const { user } = context;
  return html`<details class="account-menu"><summary class="account-trigger" aria-label="Account menu for ${user.name}">
    <span class="avatar" data-account-initial aria-hidden="true">${Array.from(user.name.trim())[0]?.toUpperCase()}</span>
    <span class="account-label"><strong data-account-name>${user.name}</strong><small>${user.email}</small></span>
    <span class="account-chevron">${icon('chevron')}</span></summary>
    <nav class="account-actions" aria-label="Account actions">
      <a class="nav-link" href="/settings/profile" wire:navigate>${icon('user')}Profile settings</a>
      <a class="nav-link" href="/settings/password">${icon('lock')}Password and sessions</a>
      <a class="nav-link" href="/settings/appearance" wire:navigate>${icon('sun')}Appearance</a>
      ${logout(context)}
    </nav></details>`;
}

function sidebarGroup(context, area, title, label) {
  const links = context.modules.navigation(area);
  if (!links.length) return '';
  return html`<section class="sidebar-group sidebar-group-${area}"><p class="rail-label">${title}</p>
    <nav aria-label="${label}">${links.map(link => {
      const current = context.url.pathname === link.path || (link.match === 'prefix' && context.url.pathname.startsWith(link.path + '/'));
      return html`<a class="nav-link ${current ? 'current' : ''}" href="${link.path}"${current ? html` aria-current="page"` : ''}
        ${link.match === 'prefix' ? html`wire:current="current"` : html`wire:current.exact="current"`}${link.navigate ? html` wire:navigate` : ''}>${icon(link.icon)}${link.label}</a>`;
    })}</nav></section>`;
}

function sidebar(context) {
  return html`<aside class="sidebar"><div class="sidebar-top">${brand(context, true)}
    <div class="sidebar-sections">${sidebarGroup(context, 'workspace', 'Workspace', 'Workspace navigation')}
    ${context.user.role === 'admin' ? sidebarGroup(context, 'admin', 'Administration', 'Administration') : ''}</div></div>
    <div class="sidebar-foot">${accountMenu(context)}</div></aside>`;
}

export function layout({ title, content, context, assets = '' }) {
  const authed = !!(context.user && context.user.emailVerifiedAt != null && !context.guestLayout);
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title} · ${workspace(context)}</title>${faviconLinks(context)}
    <link rel="stylesheet" href="/starter.css" data-wire-asset><link rel="stylesheet" href="/admin.css" data-wire-asset><link rel="stylesheet" href="/shell.css" data-wire-asset>
    <link rel="stylesheet" href="${versionedBranding(palettePath, context.branding?.revision ?? 0)}" data-wire-asset data-wire-track="reload">${assets}<script type="module" src="/starter-ui.mjs" data-wire-asset></script></head>
    <body data-theme="${context.user?.theme ?? 'system'}" data-page-title="${title}"><a class="skip" href="#main">Skip to content</a>
    ${authed ? html`<div class="app-shell">${sidebar(context)}<div class="app-main"><header class="topline"><span>${title}</span></header>
      <main class="content" id="main">${raw(content)}</main></div></div>` : html`<div class="guest-shell">
      <header class="guest-top"><div>${brand(context)}<nav aria-label="Account navigation">${context.user ? logout(context) : html`<a href="/login">Log in</a>${registrationOpen(context) ? html`<a class="button subtle" href="/register">Register</a>` : ''}`}</nav></div></header>
      <main class="guest-main" id="main">${raw(content)}</main><footer>${workspaceLabel(context)} <span>Built with Node.js</span></footer></div>`}
    <div class="global-error" role="alert" data-wire-errors hidden></div></body></html>`;
}

export function welcome(ctx) {
  return layout({ title: 'Home', context: ctx, content: html`<section class="hero">
    <div class="eyebrow"><span></span> NODE.JS APPLICATION BOILERPLATE</div><h1 data-workspace-name>${workspace(ctx)}</h1>
    <p>Start with accounts, settings, and an admin console. Give the workspace your own name and add the modules your app needs.</p>
    <div class="hero-actions">${registrationOpen(ctx) ? html`<a class="button primary" href="/register">Create an account ${icon('arrow')}</a>` : ''}<a class="button ${registrationOpen(ctx) ? 'subtle' : 'primary'}" href="/login">Log in</a></div>
    <div class="hero-grid"><article>${icon('user')}<h2>Accounts</h2><p>Registration and email verification.</p></article>
      <article>${icon('lock')}<h2>Security</h2><p>Password recovery and session controls.</p></article>
      <article>${icon('sliders')}<h2>Settings</h2><p>Live profile updates and appearance.</p></article></div>
  </section>` });
}

const fieldNames = { currentPassword: 'Current password', login: 'Sign-in', token: 'Link', confirmation: 'Confirmation', email: 'Email address', name: 'Name', password: 'Password' };
function errors(fields = {}) {
  return Object.keys(fields).length ? html`<ul class="feedback danger" role="alert">${Object.entries(fields).map(([key, value]) => html`<li>${key === 'login' || key === 'token' ? '' : `${fieldNames[key] ?? 'Form'}: `}${value}</li>`)}</ul>` : '';
}
function flash(text) { return text ? html`<p class="feedback success" role="status">${text}</p>` : ''; }
function input(label, key, options = {}) {
  const { type = 'text', value = '', autocomplete, max = type === 'password' ? 128 : 254, min, id = key } = options;
  return html`<label class="field" for="${id}"><span>${label}</span><input id="${id}" name="${key}" type="${type}" autocomplete="${autocomplete ?? 'off'}" maxlength="${max}"${min ? html` minlength="${min}"` : ''} required${type === 'password' ? '' : html` value="${String(value ?? '').slice(0, max)}"`}></label>`;
}
const emailInput = (value, autocomplete = 'email') => input('Email address', 'email', { type:'email', value, autocomplete });
const passwordInput = (type = 'current-password', label = 'Password', key = 'password', id = key) => input(label, key, { type:'password', autocomplete:type, min:type === 'new-password' ? 12 : null, id });
const confirmInput = () => passwordInput('new-password', 'Confirm password', 'confirmation');
const submit = label => html`<button class="button primary" type="submit">${label}</button>`;
const mailbox = context => context.preview ? html`<a class="dev-link" href="/dev/mail">Open local email inbox ${icon('arrow')}</a>` : '';

function authCard(ctx, title, caption, content) {
  return layout({ title, context: { ...ctx, guestLayout: true }, content: html`<section class="auth-card" aria-labelledby="screen-title">${authenticationBanner(ctx)}<div class="eyebrow">${workspaceLabel(ctx)}</div>
    <h1 id="screen-title">${title}</h1><p class="subtle-text">${caption}</p>${content}</section>` });
}

export function registrationClosed(ctx) {
  return authCard(ctx, 'Registration is closed', 'Ask an administrator for an invitation, or sign in to an existing account.', html`<p class="auth-switch"><a href="/login">Back to login</a></p>`);
}

export function authScreen(kind, ctx, { fields = {}, values = {}, token = '', available = false, invitation = false } = {}) {
  const issues = errors(fields);
  if (kind === 'login') return authCard(ctx, 'Log in', 'Enter your email and password.', html`${flash(ctx.url.searchParams.get('reset') === '1' ? 'Password reset. Log in with your new password.' : ctx.url.searchParams.get('deleted') === '1' ? 'Your account has been deleted.' : ctx.url.searchParams.get('invited') === '1' ? 'Account activated. Log in to continue.' : '')}${issues}
    ${post('/login', ctx, html`${emailInput(values.email, 'username')}${passwordInput()}<div class="form-line"><label class="checkbox"><input type="checkbox" name="remember" value="yes"${values.remember ? html` checked` : ''}>Remember me</label><a href="/forgot-password">Forgot password?</a></div>${submit('Log in')}`, 'form-grid')}
    ${registrationOpen(ctx) ? html`<p class="auth-switch">No account? <a href="/register">Create an account</a></p>` : html`<p class="auth-switch">New accounts require an invitation.</p>`}`);
  if (kind === 'register') return authCard(ctx, 'Create an account', 'Sign up to access your dashboard.', html`${issues}${post('/register', ctx, html`
    ${input('Name', 'name', { value: values.name, autocomplete:'name', max:80 })}${emailInput(values.email)}${passwordInput('new-password')}${confirmInput()}
    <small>Use at least 12 characters.</small>${submit('Create account')}`, 'form-grid')}<p class="auth-switch">Already registered? <a href="/login">Log in</a></p>`);
  if (kind === 'forgot') return authCard(ctx, 'Forgot password?', 'We’ll send a password reset link if the address is registered.', html`
    ${flash(ctx.url.searchParams.get('sent') === '1' ? 'If an account exists for that email, you’ll receive a reset link.' : '')}${issues}
    ${post('/forgot-password', ctx, html`${emailInput(values.email)}${submit('Send reset link')}`, 'form-grid')}${mailbox(ctx)}<p class="auth-switch"><a href="/login">Back to login</a></p>`);
  if (kind === 'reset') return authCard(ctx, invitation ? 'Accept invitation' : 'Reset password', invitation ? 'Set a password to activate your verified account.' : 'Choose a new password for your account.', html`${issues}
    ${available ? post('/reset-password', ctx, html`<input type="hidden" name="token" value="${token}">${passwordInput('new-password')}${confirmInput()}${submit(invitation ? 'Activate account' : 'Reset password')}`, 'form-grid') : html`<p>This link is invalid or has expired. <a href="/forgot-password">Request a new link</a>.</p>`}`);
  if (kind === 'verify') return authCard(ctx, 'Verify email address', html`Confirm the email address <strong>${ctx.user?.email}</strong> to open your dashboard.`, html`${issues}
    ${flash(ctx.url.searchParams.get('sent') === '1' ? 'Another verification link was requested.' : '')}
    ${available ? post('/verify-email', ctx, html`<input type="hidden" name="token" value="${token}">${submit('Verify email address')}`, 'form-grid') : html`
      <p class="callout">Open the verification link from your email, then confirm on this page.</p>${post('/verify-email/resend', ctx, html`${submit('Resend verification email')}`, 'form-grid')}`}
    ${mailbox(ctx)}<p class="auth-switch">Wrong address? <a href="/settings/email">Change email address</a></p>`);
  throw new TypeError('Unknown auth screen');
}

export function devMail(ctx, list) {
  return authCard(ctx, 'Local email inbox', 'Development only. These messages are scoped to this browser and this server process.', html`
    ${list.length ? html`<ul class="inbox">${list.map(message => html`<li><strong>${message.subject}</strong><small>${message.to}</small>
    <a href="${message.path}">${message.kind === 'verify' ? 'Verify email address' : message.kind === 'invite' ? 'Accept invitation' : 'Reset password'} ${icon('arrow')}</a></li>`)}</ul>` : html`<p class="callout">No local messages for this browser.</p>`}
    <p class="auth-switch"><a href="/">Back to starter</a></p>`);
}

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
  return authCard(ctx, 'Change email address', 'You will need to verify a new email address.', contents);
}
