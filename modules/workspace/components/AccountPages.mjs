import { Component, HttpError, html } from '../../../packages/wire-node/src/index.mjs';
import { AuthError, themes } from '../../../app/Services/AccountAuth.mjs';
import { icon } from '../../../resources/views/layouts/app.mjs';
import { settings } from '../views/settings.mjs';

const stamp = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

export class Dashboard extends Component {
  render() {
    const { user, auth, session } = this.context;
    const count = auth.countSessions(user.id);
    return html`<section class="dashboard"><div class="page-heading"><div class="eyebrow">DASHBOARD</div><h1>Welcome, ${user.name}</h1>
      <p>Your account and security at a glance.</p></div>
      <div class="dashboard-cards"><article><div class="card-icon">${icon('mail')}</div><span class="muted">Email address</span>
        <h2>${user.email}</h2><p class="badge">Verified email</p></article>
      <article><div class="card-icon">${icon('lock')}</div><span class="muted">Active sessions</span><h2>${count}</h2>
        <p>Current sign-in: ${stamp.format(session.signedInAt)}</p></article>
      <article><div class="card-icon">${icon('user')}</div><span class="muted">Account created</span><h2>${stamp.format(user.createdAt)}</h2>
        <a class="text-link" href="/settings/profile" wire:navigate>Edit profile ${icon('arrow')}</a></article></div>
      <div class="quick-links"><h2>Account settings</h2><a href="/settings/profile" wire:navigate><span>Profile and email</span>${icon('arrow')}</a>
        <a href="/settings/password"><span>Password and active sessions</span>${icon('arrow')}</a></div></section>`;
  }
}

export class Profile extends Component {
  static models = { name: 'string', theme: 'string' };
  static actions = ['save'];
  static rules = { name: 'required|max:80', theme: 'in:system,light,dark' };
  state = { name: '', theme: 'system', saved: false };
  mount() { ({ name: this.state.name, theme: this.state.theme } = this.context.user); }
  updated(path) { if (path === 'theme') this.themeChanged = true; this.state.saved = false; }
  async save() {
    this.state.name = this.state.name.trim();
    await this.validate();
    try {
      const user = this.context.auth.updateProfile(this.context.authToken, { name: this.state.name, theme: this.themeChanged ? this.state.theme : undefined });
      if (!user) throw new HttpError(403, 'Your session has expired');
      this.state.name = user.name; this.state.theme = user.theme; this.state.saved = true;
      this.dispatch('account-profile-saved', { name: user.name, theme: user.theme });
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      for (const [key, value] of Object.entries(error.fields)) this.addError(key, value);
    }
  }
  render() {
    return settings(this.context, 'Profile', 'Update your display name or change the email address on your account.', html`
      <form wire:submit="save" class="form-grid narrow" novalidate>
        <label class="field" for="profile-name"><span>Display name</span><input id="profile-name" wire:model="name" value="${this.state.name}" autocomplete="name" maxlength="80" aria-describedby="profile-feedback"></label>
        <p class="inline-error" id="profile-feedback" aria-live="polite">${this.error('name')}</p>
        <div><button class="button primary" type="submit" wire:loading.attr="disabled" wire:target="save">Save changes</button>
          <span class="save-note" wire:loading wire:target="save" role="status">Saving…</span>${this.state.saved ? html`<span class="save-note" role="status">Profile saved.</span>` : ''}</div></form>
      <section class="settings-block"><h3>Email address</h3><p>${this.context.user.email}</p><a class="text-link" href="/settings/email">Change email address ${icon('arrow')}</a></section>`);
  }
}

const options = { system: ['System', 'monitor'], light: ['Light', 'sun'], dark: ['Dark', 'moon'] };
export class Appearance extends Component {
  static actions = ['choose'];
  state = { theme: 'system', saved: false };
  mount() { this.state.theme = this.context.user.theme; }
  choose(theme) {
    if (!themes.includes(theme)) throw new HttpError(422, 'Unknown appearance');
    const user = this.context.auth.updateProfile(this.context.authToken, { theme });
    if (!user) throw new HttpError(403, 'Your session has expired');
    this.state.theme = user.theme; this.state.saved = true;
    this.dispatch('account-profile-saved', { theme: user.theme });
  }
  render() {
    return settings(this.context, 'Appearance', 'The choice is saved to your account and applies across the app.', html`
      <div class="appearance" role="group" aria-label="Color theme">${Object.entries(options).map(([theme, [label, glyph]]) => html`
      <button type="button" class="theme-option" aria-pressed="${this.state.theme === theme}" wire:click="choose('${theme}')">${icon(glyph)} ${label}</button>`)}</div>
      ${this.state.saved ? html`<p class="save-note" role="status">Appearance saved.</p>` : ''}`);
  }
}