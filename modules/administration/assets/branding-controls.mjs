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
document.documentElement.setAttribute('data-branding-controls-ready', '');
