import { html, raw } from '../../../packages/wire-node/src/index.mjs';
import { brandImageUrl, palettePath, versionedBranding } from '../../../app/Services/BrandingAssets.mjs';
import { defaultWorkspaceName } from '../../../config/workspace.mjs';
import { post } from '../forms.mjs';

export { post };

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
export const workspaceName = ctx => ctx.config?.name ?? defaultWorkspaceName;
const workspaceLabel = ctx => html`<span data-workspace-name>${workspaceName(ctx)}</span>`;
export const registrationOpen = ctx => ctx.config?.registrationOpen !== false;
function brand(ctx, sidebar = false) {
  const settings = ctx.branding;
  if (sidebar && settings?.sidebarStyle === 'banner' && settings.hasSidebarBanner) {
    return html`<a class="brand sidebar-brand-banner" data-workspace-brand-label href="/" aria-label="${workspaceName(ctx)}"><img data-sidebar-banner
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
    <title>${title} · ${workspaceName(context)}</title>${faviconLinks(context)}
    <link rel="stylesheet" href="/starter.css" data-wire-asset><link rel="stylesheet" href="/admin.css" data-wire-asset><link rel="stylesheet" href="/shell.css" data-wire-asset>
    <link rel="stylesheet" href="${versionedBranding(palettePath, context.branding?.revision ?? 0)}" data-wire-asset data-wire-track="reload">${assets}<script type="module" src="/starter-ui.mjs" data-wire-asset></script></head>
    <body data-theme="${context.user?.theme ?? 'system'}" data-page-title="${title}"><a class="skip" href="#main">Skip to content</a>
    ${authed ? html`<div class="app-shell">${sidebar(context)}<div class="app-main"><header class="topline"><span>${title}</span></header>
      <main class="content" id="main">${raw(content)}</main></div></div>` : html`<div class="guest-shell">
      <header class="guest-top"><div>${brand(context)}<nav aria-label="Account navigation">${context.user ? logout(context) : html`<a href="/login">Log in</a>${registrationOpen(context) ? html`<a class="button subtle" href="/register">Register</a>` : ''}`}</nav></div></header>
      <main class="guest-main" id="main">${raw(content)}</main><footer>${workspaceLabel(context)} <span>Built with Node.js</span></footer></div>`}
    <div class="global-error" role="alert" data-wire-errors hidden></div></body></html>`;
}

export function guestCard(ctx, title, caption, content, assets = '') {
  return layout({ title, context: { ...ctx, guestLayout: true }, assets, content: html`<section class="auth-card" aria-labelledby="screen-title">${authenticationBanner(ctx)}<div class="eyebrow">${workspaceLabel(ctx)}</div>
    <h1 id="screen-title">${title}</h1><p class="subtle-text">${caption}</p>${content}</section>` });
}
