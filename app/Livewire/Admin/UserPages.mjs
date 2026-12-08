import { HttpError, html } from '../../../packages/wire-node/src/index.mjs';
import { AdminPage, PagedAdmin, adminLink, card, dateTime, filterField, flash, gridTable, pager, panel, rolePill, selectField, statusPill } from './AdminPage.mjs';

const roleOptions = { member: 'Member', admin: 'Administrator' };

export class AdminUsers extends PagedAdmin {
  static models = { search: 'string', status: 'string', role: 'string', sort: 'string' };
  static url = { search: 'q', status: 'status', role: 'role', sort: 'sort', page: { as: 'page', history: true } };
  static actions = ['turn'];
  state = { search: '', status: 'all', role: 'all', sort: 'newest', page: 1, notice: '' };
  render() {
    const list = this.admin.users(this.state);
    this.state.page = list.page;
    const rows = list.rows.map(user => html`<tr wire:key="${user.id}"><td><a class="table-link" href="/admin/users/${user.id}" wire:navigate>${user.name}</a><small>${user.email}</small></td>
      <td>${rolePill(user.role)}</td><td>${statusPill(user)}</td><td>${dateTime(user.createdAt)}</td>
      <td><a href="/admin/users/${user.id}" wire:navigate aria-label="View ${user.name}">View</a></td></tr>`);
    return panel('Users', 'Users', 'Find accounts, invite new members, and manage access.', html`<div class="admin-card">
      <div class="admin-filters">${filterField('Search users', 'search', this.state.search)}
      ${selectField('Status', 'status', { all: 'All statuses', active: 'Active', unverified: 'Unverified', invited: 'Invited', suspended: 'Suspended', archived: 'Archived' }, this.state.status)}
      ${selectField('Role', 'role', { all: 'All roles', ...roleOptions }, this.state.role)}
      ${selectField('Sort', 'sort', { newest: 'Newest first', oldest: 'Oldest first', name: 'Name' }, this.state.sort)}</div>
      ${gridTable(['User', 'Role', 'Status', 'Joined', 'Action'], rows, 'No matching users.')}${pager(list, 'user')}</div>`, adminLink('/admin/users/invite', 'Invite user', true));
  }
}

const nameField = value => html`<label class="field"><span>Full name</span><input wire:model="name" value="${value}" autocomplete="name" maxlength="80" required></label>`;
const emailField = value => html`<label class="field"><span>Email address</span><input type="email" wire:model="email" value="${value}" autocomplete="email" maxlength="254" required></label>`;
const localInbox = context => context.preview ? html`<p class="muted"><a href="/dev/mail" target="_blank" rel="noopener">Open local email inbox</a> for an isolated development preview.</p>` : '';

export class AdminInvite extends AdminPage {
  static models = { name: 'string', email: 'string' };
  static actions = ['invite'];
  state = { name: '', email: '', notice: '' };
  invite() {
    const result = this.perform(() => this.admin.invite(this.state));
    if (!result) return;
    this.context.sendAccountMail(result.kind, result.link);
    this.redirect(`/admin/users/${result.user.id}?notice=invited`, { navigate: true });
  }
  render() {
    return panel('Users', 'Invite user', 'Send a one-time account setup link. No temporary password is shared.', card('New member',
      'The invitation becomes active when the recipient chooses a password.', html`${flash(this)}
      <form class="form-grid narrow" wire:submit="invite">${nameField(this.state.name)}${emailField(this.state.email)}
      <div class="button-row"><button class="button primary" type="submit" wire:loading.attr="disabled" wire:target="invite">Send invitation</button>${adminLink('/admin/users', 'Cancel')}</div></form>
      ${localInbox(this.context)}`), adminLink('/admin/users', 'All users'));
  }
}

export class AdminUser extends AdminPage {
  static models = { name: 'string', email: 'string', role: 'string' };
  static actions = ['save', 'saveRole', 'changeStatus', 'sendEmail', 'revokeSessions'];
  state = { name: '', email: '', role: 'member', baseline: { name: '', email: '' }, notice: '' };
  get accountId() { return this.context.params.id; }
  sync(user) {
    this.state.name = user.name;
    this.state.email = user.email;
    this.state.role = user.role;
    this.state.baseline = { name: user.name, email: user.email };
  }
  mount() {
    this.sync(this.admin.user(this.accountId));
    if (this.context.url.searchParams.get('notice') === 'invited') this.state.notice = 'Invitation requested.';
  }
  save() {
    const { name, email, baseline } = this.state;
    const result = this.perform(() => this.admin.updateUser(this.accountId, { name, email, baseline }), 'User details saved.');
    if (result) this.sync(result);
  }
  saveRole() {
    const result = this.perform(() => this.admin.setRole(this.accountId, this.state.role), 'Account role saved.');
    if (result) this.sync(result);
  }
  changeStatus(status) {
    if (!['active', 'suspended', 'archived'].includes(status)) throw new HttpError(422, 'Unknown account status');
    const result = this.perform(() => this.admin.setStatus(this.accountId, status), 'Account status updated.');
    if (result) this.sync(result);
  }
  sendEmail() {
    const result = this.perform(() => this.admin.requestUserEmail(this.accountId), 'Account email requested.');
    if (result) this.context.sendAccountMail(result.kind, result.link);
  }
  revokeSessions() {
    this.perform(() => this.admin.revokeUserSessions(this.accountId), count => count ? `Signed out ${count} active session${count === 1 ? '' : 's'}.` : 'There were no other active sessions to revoke.');
  }
  render() {
    const user = this.admin.user(this.accountId);
    const self = user.id === this.context.user.id;
    const editable = user.role === 'member' && user.status !== 'archived';
    const canPromote = user.status === 'active' && !user.invited && user.emailVerifiedAt != null;
    const statusButton = (state, label, prompt, danger = false) => html`<button class="button ${danger ? 'destructive' : 'subtle'}" type="button"
      wire:click="changeStatus('${state}')" wire:confirm="${prompt}">${label}</button>`;
    return panel('Users', user.name, user.email, html`${flash(this)}<dl class="admin-facts"><div><dt>Status</dt><dd data-account-status>${statusPill(user)}</dd></div>
      <div><dt>Role</dt><dd>${rolePill(user.role)}</dd></div><div><dt>Joined</dt><dd>${dateTime(user.createdAt)}</dd></div>
      <div><dt>Active sessions</dt><dd>${user.sessionCount}</dd></div></dl>
      <div class="admin-columns">${card('User details', 'Changing the email signs out old sessions and requires verification.', editable ? html`
      <form wire:submit="save" class="form-grid narrow">${nameField(this.state.name)}${emailField(this.state.email)}<div><button class="button primary" type="submit">Save user details</button></div></form>`
      : html`<p class="muted">${user.status === 'archived' ? 'Restore this account before editing it.' : 'Administrators update their own profile in Settings.'}</p>`)}
      ${card('Roles and sessions', 'An administrator must have an active, verified account.', html`
      ${!self && (canPromote || user.role === 'admin') ? html`<form wire:submit="saveRole" class="form-grid">${selectField('Account role', 'role', roleOptions, this.state.role, false)}
      <div><button class="button primary" type="submit">Save role</button></div></form>` : html`<p class="muted">${self ? 'You cannot change your own role.' : 'Verify and activate this account before promoting it.'}</p>`}
      ${user.sessionCount > (self ? 1 : 0) ? html`<div class="button-row"><button class="button subtle" type="button" wire:click="revokeSessions" wire:confirm="Sign out all other sessions for this account?">Revoke ${self ? 'other ' : ''}sessions</button></div>` : ''}`)}
      </div>${card('Account lifecycle', 'Suspending or archiving an account revokes its sessions and pending links.', html`<div class="button-row">
      ${user.status === 'active' && (user.invited || user.emailVerifiedAt == null) ? html`<button class="button subtle" type="button" wire:click="sendEmail">${user.invited ? 'Resend invitation' : 'Send verification link'}</button>` : ''}
      ${user.role === 'member' && user.status === 'active' ? statusButton('suspended', 'Suspend account', 'Suspend this account and sign out its sessions?') : ''}
      ${user.role === 'member' && user.status === 'suspended' ? statusButton('active', 'Reactivate account', 'Allow this account to sign in again?') : ''}
      ${user.role === 'member' && user.status !== 'archived' ? statusButton('archived', 'Archive account', 'Archive this account? It will no longer be able to sign in.', true) : ''}
      ${user.role === 'member' && user.status === 'archived' ? statusButton('suspended', 'Restore account', 'Restore this account to suspended status?') : ''}</div>
      ${user.role === 'admin' ? html`<p class="muted">Administrator accounts cannot be suspended or archived.</p>` : ''}${localInbox(this.context)}`)}`, adminLink('/admin/users', 'All users'));
  }
}
