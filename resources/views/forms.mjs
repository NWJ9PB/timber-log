import { html } from '../../packages/wire-node/src/index.mjs';

export function post(action, ctx, content, className = '') {
  return html`<form method="post" action="${action}" class="${className}"><input type="hidden" name="_csrf" value="${ctx.formToken()}">${content}</form>`;
}

const fieldNames = { currentPassword: 'Current password', login: 'Sign-in', token: 'Link', confirmation: 'Confirmation', email: 'Email address', name: 'Name', password: 'Password' };
export function errors(fields = {}) {
  return Object.keys(fields).length ? html`<ul class="feedback danger" role="alert">${Object.entries(fields).map(([key, value]) => html`<li>${key === 'login' || key === 'token' ? '' : `${fieldNames[key] ?? 'Form'}: `}${value}</li>`)}</ul>` : '';
}
export function flash(text) { return text ? html`<p class="feedback success" role="status">${text}</p>` : ''; }
export function input(label, key, options = {}) {
  const { type = 'text', value = '', autocomplete, max = type === 'password' ? 128 : 254, min, id = key } = options;
  return html`<label class="field" for="${id}"><span>${label}</span><input id="${id}" name="${key}" type="${type}" autocomplete="${autocomplete ?? 'off'}" maxlength="${max}"${min ? html` minlength="${min}"` : ''} required${type === 'password' ? '' : html` value="${String(value ?? '').slice(0, max)}"`}></label>`;
}
export const emailInput = (value, autocomplete = 'email') => input('Email address', 'email', { type:'email', value, autocomplete });
export const passwordInput = (type = 'current-password', label = 'Password', key = 'password', id = key) => input(label, key, { type:'password', autocomplete:type, min:type === 'new-password' ? 12 : null, id });
export const confirmInput = () => passwordInput('new-password', 'Confirm password', 'confirmation');
export const submit = label => html`<button class="button primary" type="submit">${label}</button>`;