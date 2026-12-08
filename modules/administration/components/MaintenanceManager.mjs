import { html } from '../../../packages/wire-node/src/index.mjs';
import { AdminPage, card, flash, panel } from './AdminPage.mjs';

export class MaintenanceManager extends AdminPage {
  static models = { enabled: 'boolean', message: 'string' };
  static actions = ['save'];
  state = { enabled: false, message: '', notice: '' };

  mount() { Object.assign(this.state, this.admin.maintenance()); }

  save() {
    const saved = this.perform(() => this.admin.saveMaintenance(this.state), value => value.enabled ? 'Maintenance mode enabled.' : 'Maintenance mode is off.');
    if (saved) Object.assign(this.state, saved);
  }

  render() {
    const active = this.admin.maintenance().enabled;
    return panel('Maintenance', 'Maintenance', 'Temporarily pause workspace access without turning off sign-in.', html`
      ${flash(this)}
      ${card('Maintenance mode', 'Changes apply to all shards on their next request.', html`
        <p class="maintenance-state" data-maintenance-state="${active ? 'on' : 'off'}"><span class="tag ${active ? 'suspended' : 'active'}">${active ? 'On' : 'Off'}</span>
          ${active ? 'Only administrators can use the workspace.' : 'The workspace is open.'}</p>
        <form class="form-grid narrow maintenance-form" wire:submit="save">
          <label class="checkbox"><input type="checkbox" wire:model="enabled"${this.state.enabled ? html` checked` : ''}>Enable maintenance mode</label>
          <label class="field"><span>Message shown after sign-in</span><textarea rows="4" maxlength="500" wire:model="message" placeholder="Leave blank to use the default message">${this.state.message}</textarea></label>
          <small>Members may still sign in and log out. Administrators can continue using the workspace and turn maintenance off here.</small>
          <div><button class="button primary" type="submit" wire:loading.attr="disabled" wire:target="save">Save maintenance settings</button></div>
        </form>`)}
    `);
  }
}
