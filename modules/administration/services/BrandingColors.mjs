import { HttpError } from '../../../packages/wire-node/src/index.mjs';
import { isRecord } from '../../../packages/wire-node/src/protocol.mjs';

export const defaultBaseColor = '#5145cf';
const tones = (bg, panel, rail, ink, muted, border, accent, complement) => Object.freeze({
  bg, panel, rail, ink, muted, border, accent, complement,
});
const standard = {
  light: tones('#f8f9fc', '#ffffff', '#fdfdff', '#202334', '#626777', '#e0e3ed'),
  dark: tones('#13151e', '#1a1d29', '#171923', '#eceef8', '#aeb3c6', '#323549'),
};
const preset = (name, base, description, light, dark) => Object.freeze({ name, base, description, light, dark });
export const colorwayPresets = Object.freeze({
  'oled-black': preset('OLED Black', defaultBaseColor, 'Pure black canvas and sidebar in dark mode.',
    standard.light, tones('#000000', '#0e0e10', '#000000', '#f2f2f4', '#b7b7c3', '#35353f', '#bcaeff', '#e2bb91')),
  'material-3-lavender': preset('Material 3 Lavender', '#6750a4', 'Violet accents on lavender surfaces.',
    tones('#fdf7ff', '#fffbff', '#f0e8f6', '#1e1b24', '#504659', '#cfc1d4', '#6750a4', '#7d5260'),
    tones('#141218', '#211f27', '#1b1922', '#e8e0eb', '#cbc2d1', '#4b4254', '#d0bcff', '#efb8c8')),
  'material-3-ocean': preset('Material 3 Ocean', '#00639b', 'Blue accents on cool tonal surfaces.',
    tones('#f7fbff', '#ffffff', '#e4f1fc', '#142639', '#43586b', '#b7ccde', '#00639b', '#526283'),
    tones('#101820', '#172531', '#131e28', '#deeaf7', '#b7cbdc', '#3b5267', '#98cbff', '#b8c6e8')),
  'material-3-sage': preset('Material 3 Sage', '#386a20', 'Leaf green accents on soft sage surfaces.',
    tones('#f8fbf2', '#fffef8', '#e9f0df', '#20271c', '#4d5948', '#c4d0bb', '#386a20', '#536431'),
    tones('#141b12', '#20291c', '#192116', '#e1ebd8', '#bbcbb2', '#465844', '#a1d885', '#cfdb94')),
  yotsuba: preset('Yotsuba', '#800000', 'Cream, peach, and maroon with a warm dark counterpart.',
    tones('#ffffee', '#f0e0d6', '#faefdf', '#3e1c16', '#745146', '#d6b8a8', '#800000', '#315369'),
    tones('#211615', '#2f211e', '#281a18', '#f4ddd4', '#d2aea4', '#614138', '#ffae98', '#9fccc9')),
  'yotsuba-blue': preset('Yotsuba Blue', '#34345c', 'Periwinkle surfaces and indigo accents.',
    tones('#eef2ff', '#d6daf0', '#e4e8fb', '#222348', '#4e5279', '#b2b9dc', '#34345c', '#865120'),
    tones('#17192b', '#232741', '#1d2036', '#e1e5ff', '#b8bfe1', '#484e74', '#b6c2ff', '#ffcf9b')),
});
export const getColorwayPreset = id => Object.hasOwn(colorwayPresets, id) ? colorwayPresets[id] : null;

export const surfaceLabels = Object.freeze({ bg: 'Canvas', panel: 'Panels', rail: 'Sidebar', ink: 'Text', muted: 'Muted text', border: 'Borders' });
const surfaceKeys = Object.keys(surfaceLabels);
export function colorwaySurfaces(source = standard) {
  const copy = theme => Object.fromEntries(surfaceKeys.map(key => [key, theme[key]]));
  return { light: copy(source.light), dark: copy(source.dark) };
}

const hex = value => typeof value === 'string' && value.length === 7 && /^#[0-9a-f]{6}$/i.test(value);
export function normalizeBaseColor(value) {
  if (!hex(value)) throw new HttpError(422, 'Use a six-digit hex color, such as #5145cf.');
  return value.toLowerCase();
}
const rgb = color => [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
const encode = values => '#' + values.map(value => Math.round(value).toString(16).padStart(2, '0')).join('');
function blend(a, b, ratio) {
  const target = rgb(b);
  return encode(rgb(a).map((channel, i) => channel + (target[i] - channel) * ratio));
}
function luminance(color) {
  const linear = rgb(color).map(value => {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}
export function contrast(a, b) {
  const first = luminance(a), second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function customTones(input) {
  if (!isRecord(input)) throw new HttpError(422, 'Choose colors for Light or Dark mode.');
  const result = colorwaySurfaces();
  for (const [mode, overrides] of Object.entries(input)) {
    if (!Object.hasOwn(result, mode) || !isRecord(overrides)) throw new HttpError(422, 'Choose colors for Light or Dark mode.');
    const theme = result[mode];
    for (const [key, value] of Object.entries(overrides)) {
      if (!Object.hasOwn(surfaceLabels, key)) throw new HttpError(422, 'Unknown colorway surface.');
      if (!hex(value)) throw new HttpError(422, `Use a six-digit hex color for ${mode} mode ${surfaceLabels[key].toLowerCase()}.`);
      theme[key] = value.toLowerCase();
    }
    for (const text of ['ink', 'muted']) {
      for (const surface of ['bg', 'panel', 'rail']) {
        if (contrast(theme[text], theme[surface]) < 4.5) throw new HttpError(422,
          `${surfaceLabels[text]} needs more contrast against ${surfaceLabels[surface].toLowerCase()} in ${mode} mode (at least 4.5:1).`);
      }
    }
  }
  return result;
}

function forTheme(base, inverse, dark, tones, usePresetAccents) {
  const { bg, panel, rail, accent: primary, complement: secondary, ...text } = tones;
  const surfaces = [panel, bg, rail];
  const terminal = dark ? '#ffffff' : '#000000';
  const tinted = color => blend(panel, color, dark ? 0.14 : 0.08);
  function tune(color) {
    for (const end of [terminal, dark ? '#000000' : '#ffffff']) {
      for (let step = 0; step <= 100; step++) {
        const sample = blend(color, end, step / 100);
        if (surfaces.every(surface => contrast(sample, surface) >= 4.5) && contrast(sample, tinted(sample)) >= 4.5) return sample;
      }
    }
    throw new HttpError(422, `Choose more similar canvas, panel, and sidebar brightness in ${dark ? 'dark' : 'light'} mode so links stay readable.`);
  }
  const accent = tune(usePresetAccents ? primary ?? base : base);
  const complement = tune(usePresetAccents ? secondary ?? inverse : inverse);
  return { bg, panel, rail, ...text, accent, complement, accentInk: contrast(accent, '#ffffff') >= contrast(accent, '#000000') ? '#ffffff' : '#000000',
    tint: tinted(accent), hover: blend(panel, accent, dark ? 0.09 : 0.045), focus: complement };
}

export function brandPalette(value, colorwayId, surfaces) {
  const base = normalizeBaseColor(value);
  const inverse = encode(rgb(base).map(channel => 255 - channel));
  const preset = getColorwayPreset(colorwayId);
  const { light, dark } = preset ?? (surfaces == null ? standard : customTones(surfaces));
  const usePresetAccents = base === preset?.base;
  return { base, light: forTheme(base, inverse, false, light, usePresetAccents), dark: forTheme(base, inverse, true, dark, usePresetAccents) };
}

export function paletteCss(value, colorwayId, customSurfaces) {
  const { base, light, dark } = brandPalette(value, colorwayId, customSurfaces);
  const keys = getColorwayPreset(colorwayId) || customSurfaces != null ? surfaceKeys : [];
  const vars = theme => {
    const { accent, complement, accentInk, tint, hover, focus } = theme;
    const surfaces = keys.map(key => `--${key}:${theme[key]};`).join('');
    return `--brand-base:${base};--accent:${accent};--complement:${complement};--accent-ink:${accentInk};--tint:${tint};--hover:${hover};--focus:${focus};${surfaces}`;
  };
  return `body[data-theme="light"],body[data-theme="system"]{${vars(light)}}\nbody[data-theme="dark"]{${vars(dark)}}\n@media(prefers-color-scheme: dark){body[data-theme="system"]{${vars(dark)}}}\n`;
}
