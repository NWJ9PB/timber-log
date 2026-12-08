import { html, HttpError } from '../../../packages/wire-node/src/index.mjs';
import { AdminPage, card, flash, gridTable, panel, selectField } from './AdminPage.mjs';
import { brandImageUrl, imageUploadLimit } from '../../../app/Services/BrandingAssets.mjs';
import { brandPalette, colorwaySurfaces, defaultBaseColor, getColorwayPreset, surfaceLabels } from '../services/BrandingColors.mjs';
import { convertBrandingImage } from '../services/BrandingImages.mjs';

const images = Object.freeze({
  icon: { field: 'iconUpload', label: 'Workspace icon', save: 'Save icon', detail: 'Creates a square icon, multi-size ICO, PNG favicon, and Apple touch icon.', flag: 'hasIcon' },
  'auth-banner': { field: 'authBannerUpload', label: 'Sign-in banner', save: 'Save sign-in banner', detail: 'Appears on login, registration, and other authentication pages. Recommended ratio: 3:1.', flag: 'hasAuthBanner' },
  'sidebar-banner': { field: 'sidebarBannerUpload', label: 'Sidebar banner', save: 'Save sidebar banner', detail: 'Used in Banner layout. Recommended ratio: about 3.3:1.', flag: 'hasSidebarBanner' },
});
const fields = Object.values(images).map(image => image.field);
const notices = { image: 'Branding image saved.', restored: 'Branding image removed.', layout: 'Sidebar layout saved.', palette: 'Accent saved.', saved: 'Colorway saved.', added: 'Colorway added.', applied: 'Colorway applied.', deleted: 'Colorway removed.' };

function colorField(label, model, value) {
  return html`<div class="field"><label for="swatch-${model}">${label}</label><div class="branding-color-pair" data-color-pair>
    <input id="swatch-${model}" type="color" value="${value}">
    <input aria-label="${label} hex" type="text" wire:model="${model}" value="${value}" required pattern="#[a-fA-F0-9]{6}" maxlength="7" spellcheck="false" autocomplete="off" title="Six-digit hex color, for example #000000">
  </div></div>`;
}

function surfaceEditor(model, values) {
  return html`<details class="branding-surfaces" wire:key="editor-${model}" wire:ignore.self><summary>Surface colors</summary>
    <p class="muted">Set each mode separately. Use the swatch or type an exact hex color.</p>
    <button class="button subtle" type="button" wire:click="useOled('${model}')">Use OLED dark colors</button>
    <small>Fills the dark canvas and sidebar with pure black and the panels with near-black. Keeps your light colors and accent.</small>
    <div class="branding-modes">${['light', 'dark'].map(mode => html`<fieldset><legend>${mode === 'light' ? 'Light mode' : 'Dark mode'}</legend>
      <div class="branding-fields">${Object.entries(surfaceLabels).map(([key, label]) => colorField(label, `${model}.${mode}.${key}`, values[mode][key]))}</div>
    </fieldset>`)}</div></details>`;
}

function paletteSample({ light, dark }) {
  return html`<svg width="60" height="22" viewBox="0 0 60 22" aria-hidden="true" focusable="false">
    ${[light, dark].map(({ bg, accent }, i) => html`<rect x="${i * 30 + 1}" y="1" width="28" height="20" rx="5" fill="${bg}" stroke="currentColor" stroke-opacity=".3"></rect>
      <circle cx="${i * 30 + 15}" cy="11" r="5" fill="${accent}"></circle>`)}</svg>`;
}

export class Branding extends AdminPage {
  static uploads = Object.fromEntries(fields.map(field => [field, { maxBytes: imageUploadLimit }]));
  static models = { ...Object.fromEntries(fields.map(field => [field, { type: 'string', nullable: true }])),
    sidebarStyle: 'string', baseColor: 'string', newName: 'string', newColor: 'string', 'surfaces.*.*': 'string', 'newSurfaces.*.*': 'string' };
  static actions = ['saveImage', 'removeImage', 'saveSidebar', 'saveBaseColor', 'saveColorway', 'addColorway', 'useOled', 'activateColorway', 'deleteColorway'];
  state = { iconUpload: null, authBannerUpload: null, sidebarBannerUpload: null, sidebarStyle: 'icon', colorwayId: 'default',
    baseColor: defaultBaseColor, surfaces: colorwaySurfaces(), newName: '', newColor: defaultBaseColor, newSurfaces: colorwaySurfaces(), notice: '' };

  mount() {
    const { sidebarStyle, colorwayId, baseColor, surfaces } = this.admin.brandingPanel();
    Object.assign(this.state, { sidebarStyle, colorwayId, baseColor, surfaces: surfaces ?? colorwaySurfaces() });
  }

  updatedBranding(result, notice) {
    if (!result) return;
    // The new palette is a revisioned head stylesheet. Show the updated editor with it, not before it.
    this.skipRender();
    this.redirect(`/admin/branding?updated=${notice}`);
  }

  async saveImage(kind) {
    this.resetValidation();
    if (!Object.hasOwn(images, kind)) throw new HttpError(422, 'Unknown branding image');
    const { field } = images[kind];
    try {
      const upload = await this.uploaded(field);
      if (!upload) throw new HttpError(422, 'Choose an image first.');
      const converted = await convertBrandingImage(kind, upload.bytes());
      this.updatedBranding(this.admin.saveBrandImage(kind, converted), 'image');
    } catch (error) {
      if (!(error instanceof HttpError) || ![404, 409, 422].includes(error.status)) throw error;
      this.addError('admin', error.message);
    }
  }

  removeImage(kind) { this.updatedBranding(this.perform(() => this.admin.removeBrandImage(kind)), 'restored'); }
  saveSidebar() { this.updatedBranding(this.perform(() => this.admin.saveSidebarStyle(this.state.sidebarStyle)), 'layout'); }
  saveBaseColor() { this.updatedBranding(this.perform(() => this.admin.saveBaseColor(this.state.colorwayId, this.state.baseColor)), 'palette'); }
  saveColorway() {
    const { colorwayId, baseColor, surfaces } = this.state;
    this.updatedBranding(this.perform(() => this.admin.saveColorway(colorwayId, baseColor, surfaces)), 'saved');
  }
  addColorway() {
    const { newName, newColor, newSurfaces } = this.state;
    this.updatedBranding(this.perform(() => this.admin.addColorway(newName, newColor, newSurfaces)), 'added');
  }
  useOled(model) {
    if (!['surfaces', 'newSurfaces'].includes(model)) throw new HttpError(422, 'Unknown colorway editor.');
    this.state[model].dark = colorwaySurfaces(getColorwayPreset('oled-black')).dark;
  }
  activateColorway(id) { this.updatedBranding(this.perform(() => this.admin.activateColorway(id)), 'applied'); }
  deleteColorway(id) { this.updatedBranding(this.perform(() => this.admin.deleteColorway(id)), 'deleted'); }

  render() {
    const current = this.admin.brandingPanel();
    const builtIn = getColorwayPreset(current.colorwayId);
    const custom = !builtIn && current.colorwayId !== 'default';
    const colors = brandPalette(current.baseColor, current.colorwayId, current.surfaces);
    const updated = this.context.url.searchParams.get('updated');
    const notice = !this.error('admin') && Object.hasOwn(notices, updated) ? html`<p class="notice success" role="status">${notices[updated]}</p>` : '';
    // A click before Wire starts can open a fresh document. Cloak unbound forms, never a live form update.
    const initialCloak = this.context.phase === 'mount' ? html` wire:cloak` : '';
    const picture = (kind, image) => html`
      ${current[image.flag] ? html`<img class="branding-preview branding-preview-${kind}" src="${brandImageUrl(kind, current.revision)}" alt="Current ${image.label.toLowerCase()}">` : html`<p class="muted">No custom image.</p>`}
      <form class="form-grid"${initialCloak} wire:submit="saveImage('${kind}')" wire:loading.attr="inert" wire:target="${image.field},saveImage">
        <label class="field"><span>${image.label}</span><input type="file" accept="image/png,image/jpeg,image/webp" data-branding-upload wire:model="${image.field}" wire:ignore></label>
        <small>PNG, JPEG, or WebP up to 4 MiB.</small>
        <div class="button-row"><button class="button primary" type="submit" wire:bind:disabled="!${image.field}"${this.state[image.field] ? '' : html` disabled`}>${image.save}</button>
        ${current[image.flag] ? html`<button class="button subtle" type="button" wire:click="removeImage('${kind}')" wire:confirm="Remove this custom image?">Remove image</button>` : ''}</div>
      </form>`;
    const rows = current.colorways.map(preset => {
      const stock = getColorwayPreset(preset.id);
      const active = preset.id === current.colorwayId;
      return html`<tr wire:key="${preset.id}" data-colorway-id="${preset.id}">
        <td>${preset.name}${stock ? html`<small>${stock.description}</small>` : ''}</td>
        <td><div class="branding-palette-sample">${paletteSample(active ? colors : brandPalette(preset.base, preset.id, preset.surfaces))}<code>${preset.base}</code></div></td>
        <td>${active ? html`<span class="tag active">Active</span>` : ''}${stock ? html` <span class="tag">Built-in</span>` : ''}</td>
        <td><div class="button-row">${active ? '' : html`
          <button class="button subtle" type="button" wire:click="activateColorway('${preset.id}')" aria-label="Apply ${preset.name} colorway">Apply</button>
          ${stock || preset.id === 'default' ? '' : html`<button class="button subtle" type="button" wire:click="deleteColorway('${preset.id}')" wire:confirm="Remove this colorway?" aria-label="Remove ${preset.name} colorway">Remove</button>`}`}</div></td></tr>`;
    });
    return panel('Branding', 'Branding', 'Customize your workspace icon, banners, and colors.', html`${flash(this)}${notice}
      <div class="admin-columns branding-images">${Object.entries(images).map(([kind, image]) => card(image.label, image.detail, picture(kind, image)))}</div>
      ${card('Sidebar layout', 'Banner mode falls back to the square icon and workspace name until a sidebar banner is uploaded.', html`
        <form class="form-grid narrow" wire:submit="saveSidebar">
          ${selectField('Sidebar layout', 'sidebarStyle', { icon: 'Square icon with text', banner: 'Small banner' }, this.state.sidebarStyle, false)}
          <div><button class="button primary" type="submit">Save sidebar layout</button></div>
        </form>`)}
      ${card('Active colorway', `${current.colorwayName} is applied across the workspace. Each account keeps its Light, Dark, or System preference.`, html`
        ${builtIn ? html`<p class="muted">${builtIn.description}</p>` : ''}
        <form aria-label="Edit active colorway" class="form-grid branding-form"${initialCloak} wire:submit="${custom ? 'saveColorway' : 'saveBaseColor'}">
          ${colorField('Accent color', 'baseColor', this.state.baseColor)}
          <small>Links and buttons use a lighter or darker shade when needed for contrast.</small>
          ${custom ? surfaceEditor('surfaces', this.state.surfaces) : ''}
          <div class="button-row"><button class="button primary" type="submit">${custom ? 'Save colorway' : 'Save accent'}</button>
            ${custom ? '' : html`<button class="button subtle" type="button" wire:click="$set('baseColor', '${builtIn?.base ?? defaultBaseColor}')">Use original accent</button>`}</div>
        </form>
        <dl class="branding-color-summary">${['light','dark'].map(mode => html`<div><dt>${mode === 'light' ? 'Light mode' : 'Dark mode'}</dt><dd>Accent <code>${colors[mode].accent}</code> · Complement <code>${colors[mode].complement}</code></dd></div>`)}</dl>`)}
      ${card('Colorways', 'Compare the light and dark previews, then apply a colorway to the workspace.', gridTable(['Name', 'Light / Dark', 'Status', 'Actions'], rows, 'No saved colorways.'))}
      ${card('Create a colorway', 'Choose an accent and optional surface colors. Adding a colorway saves it to the list without applying it.', html`
        <form aria-label="Create a colorway" class="form-grid branding-form"${initialCloak} wire:submit="addColorway">
          <label class="field"><span>Colorway name</span><input type="text" maxlength="60" required wire:model="newName" value="${this.state.newName}"></label>
          ${colorField('New accent color', 'newColor', this.state.newColor)}
          ${surfaceEditor('newSurfaces', this.state.newSurfaces)}
          <div><button class="button primary" type="submit">Add colorway</button></div>
        </form>`)}
    `);
  }
}
