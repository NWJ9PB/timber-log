import assert from 'node:assert/strict';
import test from 'node:test';

const load = () => import('../../app/Services/BrandingColors.mjs');

test('one base color produces contrasting accents and complementary colors for both themes', async () => {
  const { brandPalette, contrast } = await load();
  for (const color of ['#fcdf12', '#001257', '#fefefe', '#000000', '#d53083']) {
    const pair = brandPalette(color);
    assert.equal(pair.base, color);
    for (const [theme, surface] of [[pair.light, '#ffffff'], [pair.dark, '#1a1d29']]) {
      assert.ok(contrast(theme.accent, surface) >= 4.5, color);
      assert.ok(contrast(theme.complement, surface) >= 4.5, color);
      assert.ok(contrast(theme.accent, theme.tint) >= 4.5, color);
      assert.ok(contrast(theme.accent, theme.accentInk) >= 4.5, color);
    }
    assert.notEqual(pair.light.accent, pair.dark.accent);
  }
});

test('the generated stylesheet handles system theme and rejects non-hex CSS', async () => {
  const { paletteCss } = await load();
  const css = paletteCss('#d53083');
  assert.ok(css.includes('body[data-theme="dark"]') && css.includes('prefers-color-scheme: dark'));
  assert.ok(css.includes('--brand-base:#d53083') && css.includes('--complement:'));
  assert.throws(() => paletteCss('#f00;--ink:red'), { status: 422 });
});

test('OLED Black changes dark surfaces without forcing a dark appearance', async () => {
  const { brandPalette, defaultBaseColor, paletteCss } = await load();
  const oled = brandPalette(defaultBaseColor, 'oled-black');
  assert.equal(oled.dark.bg, '#000000');
  assert.equal(oled.dark.rail, '#000000');
  assert.notEqual(oled.dark.panel, oled.dark.bg);
  assert.equal(oled.light.bg, '#f8f9fc');
  const css = paletteCss(defaultBaseColor, 'oled-black');
  assert.match(css, /body\[data-theme="dark"\]\{[^}]*--bg:#000000/);
  assert.match(css, /@media\(prefers-color-scheme: dark\)\{body\[data-theme="system"\]\{[^}]*--bg:#000000/);
  assert.equal(paletteCss(defaultBaseColor, 'saved-custom-id'), paletteCss(defaultBaseColor));
});

test('Material 3 and Yotsuba presets define distinct canvases with readable color pairs', async () => {
  const { brandPalette, colorwayPresets, contrast } = await load();
  const expected = { 'oled-black': '#f8f9fc', 'material-3-lavender': '#fdf7ff', 'material-3-ocean': '#f7fbff',
    'material-3-sage': '#f8fbf2', yotsuba: '#ffffee', 'yotsuba-blue': '#eef2ff' };
  assert.deepEqual(Object.keys(colorwayPresets).sort(), Object.keys(expected).sort());
  for (const [id, lightCanvas] of Object.entries(expected)) {
    const { light, dark } = brandPalette(colorwayPresets[id].base, id);
    assert.equal(light.bg, lightCanvas, id);
    assert.notEqual(dark.bg, light.bg, id);
    for (const theme of [light, dark]) {
      for (const surface of [theme.bg, theme.panel, theme.rail]) {
        for (const ink of [theme.ink, theme.muted, theme.accent, theme.complement]) {
          assert.ok(contrast(ink, surface) >= 4.5, `${id}: ${ink} on ${surface}`);
        }
      }
      assert.ok(contrast(theme.accent, theme.tint) >= 4.5, id);
      assert.ok(contrast(theme.accentInk, theme.accent) >= 4.5, id);
    }
  }
});

test('overriding a preset accent recolors both modes without replacing the preset surfaces', async () => {
  const { brandPalette, colorwayPresets, contrast } = await load();
  for (const [id, { base }] of Object.entries(colorwayPresets)) {
    const stock = brandPalette(base, id), custom = brandPalette('#35ee89', id);
    for (const mode of ['light', 'dark']) {
      for (const key of ['bg', 'panel', 'rail', 'ink', 'muted', 'border']) assert.equal(custom[mode][key], stock[mode][key], `${id}: ${key}`);
      assert.notEqual(custom[mode].accent, stock[mode].accent, `${id}: ${mode} accent`);
      assert.notEqual(custom[mode].complement, stock[mode].complement, `${id}: ${mode} complement`);
      for (const surface of ['bg', 'panel', 'rail', 'tint']) assert.ok(contrast(custom[mode].accent, custom[mode][surface]) >= 4.5, id);
    }
  }
});

test('custom themes accept exact per-mode colors and tune accents against those surfaces', async () => {
  const { brandPalette, paletteCss, contrast } = await load();
  const custom = { dark: { bg: '#000000', panel: '#101012', rail: '#000000', ink: '#F5F5F5', muted: '#B3B3B3', border: '#333333' } };
  const { light, dark } = brandPalette('#112233', 'my-oled', custom);
  for (const [key, value] of Object.entries(custom.dark)) assert.equal(dark[key], value.toLowerCase(), key);
  assert.deepEqual(light, brandPalette('#112233').light);
  for (const key of ['bg', 'panel', 'rail', 'tint']) assert.ok(contrast(dark.accent, dark[key]) >= 4.5);
  assert.match(paletteCss('#112233', 'my-oled', custom), /--ink:#f5f5f5;--muted:#b3b3b3;--border:#333333/);
  for (const bad of [{ dark: { panel: '#fff;--x:1' } }, { dark: { anything: '#ffffff' } }, { dim: {} }, { dark: [] }, { dark: { ink: '#000000', bg: '#000000' } }]) {
    assert.throws(() => paletteCss('#112233', 'my-oled', bad), { status: 422 });
  }
});
