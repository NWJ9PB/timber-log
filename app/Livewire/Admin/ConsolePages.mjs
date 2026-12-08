import { html } from '../../../packages/wire-node/src/index.mjs';
import { activityLabels } from '../../Models/AdminMaintenanceStore.mjs';
import { serverStatus } from '../../../resources/views/admin/ServerStatus.mjs';
import { AdminPage, PagedAdmin, adminLink, card, dateTime, filterField, flash, gridTable, metric, pager, panel, selectField } from './AdminPage.mjs';

export class AdminOverview extends AdminPage {
  render() {
    const stats = this.admin.overview();
    const recent = this.admin.activity({}).rows.slice(0, 5);
    const modules = this.context.modules;
    return panel('Overview', 'Administration', 'Manage users, sessions, activity, and workspace settings.', html`
      ${this.context.maintenance.enabled ? html`<p class="notice" role="status">Maintenance mode is active. <a href="/admin/maintenance" wire:navigate>Manage maintenance</a></p>` : ''}
      <div class="dashboard-cards">${[
        ['Registered accounts', stats.accounts, 'user'], ['Verified active accounts', stats.verified, 'mail'], ['Active sessions', stats.sessions, 'lock'],
        ['Pending invitations', stats.invited, 'mail'], ['Suspended accounts', stats.suspended, 'lock'], ['Verified administrators', stats.admins, 'user'],
      ].map(args => metric(...args))}</div>
      ${serverStatus(this.context.serverStatus())}
      ${card('Recent activity', '', recent.length ? html`<ul class="activity-compact">${recent.map(item => html`<li><strong>${activityLabels[item.action] ?? item.action}</strong><span>${item.target ?? item.actor}</span><small>${dateTime(item.occurredAt)}</small></li>`)}</ul>
      ${modules.isEnabled('activity') ? html`<p><a href="/admin/activity" wire:navigate>View activity log</a></p>` : ''}` : html`<p class="admin-empty">Administrative changes appear here as they happen.</p>`)}`,
      modules.isEnabled('users') ? adminLink('/admin/users/invite', 'Invite user', true) : '');
  }
}

export class AdminSessions extends PagedAdmin {
  static models = { search: 'string' };
  static actions = ['turn', 'revoke'];
  static url = { search: 'q', page: { as: 'page', history: true } };
  state = { search: '', page: 1, notice: '' };
  revoke(ref) { this.perform(() => this.admin.revokeSession(ref), 'Session revoked.'); }
  render() {
    const list = this.admin.sessions(this.state);
    this.state.page = list.page;
    const rows = list.rows.map(session => html`<tr wire:key="${session.ref}"><td><a class="table-link" href="/admin/users/${session.userId}" wire:navigate>${session.name}</a><small>${session.email}</small></td>
      <td>${session.current ? html`<span class="tag active">This session</span>` : session.remember ? 'Remembered' : 'Standard'}</td>
      <td>${dateTime(session.createdAt)}</td><td>${dateTime(session.expiresAt)}</td>
      <td>${session.current ? '—' : html`<button class="button destructive" type="button" wire:click="revoke('${session.ref}')" wire:confirm="Revoke this session?">Revoke</button>`}</td></tr>`);
    return panel('Sessions', 'Sessions', 'Inspect active sign-ins or revoke an individual session.', html`${flash(this)}<div class="admin-card">
      <div class="admin-filters singles">${filterField('Search sessions', 'search', this.state.search)}</div>
      ${gridTable(['Account', 'Type', 'Signed in', 'Expires', 'Action'], rows, 'No matching active sessions.')}${pager(list, 'session')}</div>`);
  }
}

export class AdminActivity extends PagedAdmin {
  static models = { search: 'string', action: 'string' };
  static url = { search: 'q', action: 'action', page: { as: 'page', history: true } };
  static actions = ['turn'];
  state = { search: '', action: '', page: 1 };
  render() {
    const list = this.admin.activity(this.state);
    this.state.page = list.page;
    const rows = list.rows.map(event => html`<tr wire:key="${event.id}"><td><strong>${activityLabels[event.action] ?? event.action}</strong><small>${event.detail}</small></td>
      <td>${event.actor}</td><td>${event.target ?? '—'}</td><td>${dateTime(event.occurredAt)}</td></tr>`);
    return panel('Activity', 'Activity', 'Review recorded administrative changes. Times are shown in UTC.', html`<div class="admin-card">
      <div class="admin-filters duo">${filterField('Search actor or account', 'search', this.state.search)}
      ${selectField('Action', 'action', { '': 'All actions', ...activityLabels }, this.state.action)}</div>
      ${gridTable(['Action', 'Actor', 'Account', 'When'], rows, 'No matching activity.')}${pager(list, 'event')}</div>`);
  }
}

export class AdminWorkspace extends AdminPage {
  static models = { name: 'string', registrationOpen: 'boolean' };
  static actions = ['save'];
  state = { name: '', registrationOpen: true, notice: '' };
  mount() { Object.assign(this.state, this.admin.settings()); }
  save() {
    const settings = this.perform(() => this.admin.saveSettings(this.state), 'Workspace settings saved.');
    if (settings) { Object.assign(this.state, settings); this.dispatch('workspace-settings-saved', { name: settings.name }); }
  }
  render() {
    return panel('Workspace', 'Workspace settings', 'Set the workspace name and choose who can register.', card('General settings',
      'Changes apply immediately to new requests.', html`${flash(this)}<form class="form-grid narrow" wire:submit="save">
      <label class="field"><span>Workspace name</span><input type="text" maxlength="60" required wire:model="name" value="${this.state.name}"></label>
      <label class="checkbox"><input type="checkbox" wire:model="registrationOpen"${this.state.registrationOpen ? html` checked` : ''}>Allow public registration</label>
      <small>Disabling public registration does not prevent administrators from inviting members.</small>
      <div><button class="button primary" type="submit" wire:loading.attr="disabled" wire:target="save">Save workspace settings</button></div></form>`));
  }
}

export class AdminSystem extends AdminPage {
  static actions = ['check', 'prune'];
  state = { notice: '' };
  check() {
    const result = this.perform(() => this.admin.checkDatabase());
    if (result?.ok) this.state.notice = 'SQLite integrity check passed.';
    else if (result) this.addError('admin', 'SQLite reported an integrity issue. Check the database before making changes.');
  }
  prune() {
    this.perform(() => this.admin.prune(), ({ sessions, tokens }) => `Removed ${sessions} expired sessions and ${tokens} expired account links.`);
  }
  render() {
    const sys = this.admin.system();
    return panel('System', 'System', 'Inspect runtime information and run safe maintenance tasks.', html`${flash(this)}
      <dl class="admin-facts"><div><dt>Node.js</dt><dd>${sys.node}</dd></div><div><dt>SQLite</dt><dd>${sys.sqlite}</dd></div>
      <div><dt>Mail delivery</dt><dd>${this.context.mailMode}</dd></div></dl>
      ${serverStatus(this.context.serverStatus())}
      <div class="admin-columns">${card('Database health', 'Run SQLite’s quick integrity check.', html`<div class="button-row">
      <button class="button subtle" type="button" wire:click="check" wire:loading.attr="disabled" wire:target="check">Check database</button></div>`)}
      ${card('Expired credentials', 'Only expired rows are deleted. Active sessions and links are not changed.', html`
      <p>${sys.expiredSessions} expired sessions · ${sys.expiredTokens} expired account links</p><div class="button-row">
      <button class="button subtle" type="button" wire:click="prune" wire:confirm="Remove expired sessions and account links?">Prune expired credentials</button></div>`)}</div>`);
  }
}
