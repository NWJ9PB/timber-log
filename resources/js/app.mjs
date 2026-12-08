document.addEventListener('account-profile-saved', event => {
  const { name, theme } = event.detail ?? {};
  if (['system', 'light', 'dark'].includes(theme)) document.body.dataset.theme = theme;
  if (typeof name === 'string') {
    for (const element of document.querySelectorAll('[data-account-name]')) element.textContent = name;
    for (const element of document.querySelectorAll('.account-trigger')) element.setAttribute('aria-label', `Account menu for ${name}`);
    for (const element of document.querySelectorAll('[data-account-initial]')) element.textContent = Array.from(name.trim())[0]?.toUpperCase() ?? '';
  }
});
document.addEventListener('click', event => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  for (const menu of document.querySelectorAll('.account-menu[open]')) {
    if (!menu.contains(target) || target.closest('.account-actions a')) menu.open = false;
  }
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const menu = document.querySelector('.account-menu[open]');
  if (!menu) return;
  event.preventDefault();
  menu.open = false;
  menu.querySelector('summary')?.focus();
});
document.addEventListener('workspace-settings-saved', event => {
  const name = event.detail?.name;
  if (typeof name !== 'string') return;
  for (const label of document.querySelectorAll('[data-workspace-name]')) label.textContent = name;
  for (const link of document.querySelectorAll('[data-workspace-brand-label]')) link.setAttribute('aria-label', name);
  const { pageTitle } = document.body.dataset;
  if (pageTitle) document.title = `${pageTitle} · ${name}`;
});
document.addEventListener('change', event => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.hasAttribute('data-branding-upload')) return;
  const id = input.closest('[wire\\:id]')?.getAttribute('wire:id');
  if (id) void window.Livewire?.find(id)?.$set(input.getAttribute('wire:model'), null, false);
}, { capture: true });
document.addEventListener('input', event => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const pair = input.closest('[data-color-pair]');
  if (!pair) return;
  if (input.type === 'color') {
    const hex = pair.querySelector('input[type=text]');
    hex.value = input.value;
    hex.dispatchEvent(new Event('input', { bubbles: true }));
  } else if (input.validity.valid) {
    pair.querySelector('input[type=color]').value = input.value;
  }
});
window.addEventListener('wire:error', event => {
  const banner = document.querySelector('[data-wire-errors]');
  if (!banner) return;
  const status = event.detail?.error?.status;
  banner.textContent = status === 403 || status === 409 ? 'Your session or page changed. Refresh to continue.' : 'That request did not complete. Try again.';
  banner.hidden = false;
});
