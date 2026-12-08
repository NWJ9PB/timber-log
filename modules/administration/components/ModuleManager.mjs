import { html } from '../../../packages/wire-node/src/index.mjs';
import { AdminPage, card, flash, gridTable, panel } from './AdminPage.mjs';

const areaName = { foundation: 'Foundation', workspace: 'Workspace', admin: 'Administration' };
const statusName = { enabled: 'Enabled', disabled: 'Disabled', blocked: 'Blocked' };

export class ModuleManager extends AdminPage {
  static actions = ['setEnabled'];
  state = { notice: '' };

  setEnabled(id, enabled) {
    const result = this.perform(() => this.admin.setModule(this.context.moduleRegistry, id, enabled));
    if (result) this.redirect(`/admin/modules?updated=${encodeURIComponent(result.id)}`, { navigate: true });
  }

  render() {
    const modules = this.admin.modules(this.context.moduleRegistry);
    const changed = modules.find(item => item.id === this.context.url.searchParams.get('updated'));
    const notice = changed && !this.error('admin') ? html`<p class="notice success" role="status">${changed.title} ${statusName[changed.status].toLowerCase()}.</p>` : '';
    const rows = modules.map(item => {
      const action = item.desired ? 'Disable' : 'Enable';
      return html`<tr wire:key="${item.id}" data-module-id="${item.id}" data-module-status="${item.status}">
        <td><strong>${item.title}</strong><small>${item.description}</small></td>
        <td>${areaName[item.area]}<small>v${item.version} · ${item.routes} routes</small></td>
        <td><span class="tag ${item.enabled ? 'active' : item.status === 'blocked' ? 'suspended' : ''}">${statusName[item.status]}</span>
          ${item.required ? html`<small>Required</small>` : ''}${item.missing.length ? html`<small>Not active: ${item.missing.join(', ')}</small>` : ''}</td>
        <td>${item.dependsOn.join(', ') || '—'}</td>
        <td>${item.required ? html`<span class="muted">Protected</span>` : html`
          <button class="button ${item.desired ? 'subtle' : 'primary'}" type="button" aria-label="${action} ${item.title} module"
            wire:click="setEnabled('${item.id}', ${!item.desired})" wire:loading.attr="disabled"
            ${item.desired ? html`wire:confirm="Disable ${item.title}? Its pages will become unavailable, but data will not be deleted."` : ''}>${action}</button>`}</td>
      </tr>`;
    });
    return panel('Modules', 'Module management', 'Enable or disable modules installed by your deployment.', html`${flash(this)}${notice}
      ${card('Installed modules', 'Changes apply across all workers without a restart. Required modules and dependency rules keep sign-in and administration available.',
        gridTable(['Module', 'Area', 'Status', 'Dependencies', 'Action'], rows, 'No installed modules.'))}`);
  }
}
