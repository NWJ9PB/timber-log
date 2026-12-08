import { Component, HttpError, html } from '../../../packages/wire-node/src/index.mjs';
import { icon } from '../../../resources/views/layouts/app.mjs';

const formatter = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
export const dateTime = time => typeof time === 'number' ? formatter.format(time) + ' UTC' : '—';

export function panel(tab, title, description, contents, action = '') {
  return html`<section class="admin-page"><header class="admin-heading"><div><p class="eyebrow">ADMINISTRATION / ${tab.toUpperCase()}</p><h1>${title}</h1><p class="muted">${description}</p></div>${action}</header>
    ${contents}</section>`;
}
export const card = (title, description, content) => html`<section class="admin-card"><h2>${title}</h2>${description ? html`<p class="muted">${description}</p>` : ''}${content}</section>`;
export const adminLink = (url, label, primary = false) => html`<a class="button ${primary ? 'primary' : 'subtle'}" href="${url}" wire:navigate>${label}</a>`;
export function statusPill(user) {
  const marker = user.status !== 'active' ? user.status : user.invited ? 'invited' : user.emailVerifiedAt == null ? 'unverified' : 'active';
  const label = { active: 'Active', invited: 'Invited', unverified: 'Unverified', suspended: 'Suspended', archived: 'Archived' }[marker];
  return html`<span class="tag ${marker}">${label}</span>`;
}
export const rolePill = role => html`<span class="tag ${role === 'admin' ? 'admin' : ''}">${role === 'admin' ? 'Administrator' : 'Member'}</span>`;
export function flash(component) {
  const error = ['admin', 'name', 'email', 'role', 'registrationOpen'].map(key => component.error(key)).find(Boolean);
  if (error) return html`<p class="notice danger" role="alert">${error}</p>`;
  return component.state.notice ? html`<p class="notice success" role="status">${component.state.notice}</p>` : '';
}
export const filterField = (label, key, value) => html`<label class="field"><span>${label}</span><input type="search" value="${value}"
  wire:model.live.debounce.250ms="${key}" maxlength="80" placeholder="Name or email"></label>`;
export function selectField(label, key, choices, selected, live = true) {
  return html`<label class="field"><span>${label}</span><select ${live ? html`wire:model.live="${key}"` : html`wire:model="${key}"`}>
    ${Object.entries(choices).map(([value, name]) => html`<option value="${value}"${selected === value ? html` selected` : ''}>${name}</option>`)}</select></label>`;
}
export function pager(list, noun) {
  return html`<div class="admin-pager"><p>${list.total} ${list.total === 1 ? noun : `${noun}s`} · Page ${list.page} of ${list.pages}</p>
    <div class="button-row"><button type="button" class="button subtle" wire:click="turn(${list.page - 1})"${list.page <= 1 ? html` disabled` : ''}>Previous</button>
    <button type="button" class="button subtle" wire:click="turn(${list.page + 1})"${list.page >= list.pages ? html` disabled` : ''}>Next</button></div></div>`;
}
export function gridTable(labels, rows, emptyText) {
  return rows.length ? html`<div class="table-scroll" tabindex="0" role="region" aria-label="${labels[0]} table"><table class="admin-table"><thead><tr>${labels.map(label => html`<th scope="col">${label}</th>`)}</tr></thead><tbody>${rows}</tbody></table></div>`
    : html`<p class="admin-empty">${emptyText}</p>`;
}
export const metric = (label, value, glyph) => html`<article><div class="card-icon">${icon(glyph)}</div><span class="muted">${label}</span><h2>${value}</h2></article>`;

export class AdminPage extends Component {
  get admin() { return this.context.auth.admin(this.context.authToken); }
  perform(operation, success) {
    this.resetValidation();
    this.state.notice = '';
    try {
      const result = operation();
      if (success) this.state.notice = typeof success === 'function' ? success(result) : success;
      return result;
    } catch (error) {
      if (!(error instanceof HttpError) || ![404, 409, 422].includes(error.status)) throw error;
      this.addError(error.field ?? 'admin', error.message);
      return undefined;
    }
  }
}
export class PagedAdmin extends AdminPage {
  updated(path) { if (path !== 'page') this.state.page = 1; }
  turn(page) { if (Number.isSafeInteger(page) && page > 0) this.state.page = page; }
}
