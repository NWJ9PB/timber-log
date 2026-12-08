export const imageUploadLimit = 4 * 1024 * 1024;
export const palettePath = '/branding/palette.css';
export const brandAssets = Object.freeze({
  icon: Object.freeze({ path: '/branding/icon.png', type: 'image/png' }),
  favicon: Object.freeze({ path: '/favicon.ico', type: 'image/x-icon' }),
  favicon32: Object.freeze({ path: '/favicon-32x32.png', type: 'image/png' }),
  touch: Object.freeze({ path: '/apple-touch-icon.png', type: 'image/png' }),
  'auth-banner': Object.freeze({ path: '/branding/auth-banner.webp', type: 'image/webp' }),
  'sidebar-banner': Object.freeze({ path: '/branding/sidebar-banner.webp', type: 'image/webp' }),
});
export const brandVariants = Object.freeze({ icon: Object.freeze(['icon', 'favicon', 'favicon32', 'touch']),
  'auth-banner': Object.freeze(['auth-banner']), 'sidebar-banner': Object.freeze(['sidebar-banner']) });
const byPath = new Map(Object.entries(brandAssets).map(([slot, asset]) => [asset.path, slot]));
export const assetSlot = path => byPath.get(path);
export const isBrandingPath = path => path === palettePath || byPath.has(path);
export const versionedBranding = (path, revision) => `${path}?v=${revision}`;
export const brandImageUrl = (slot, revision) => versionedBranding(brandAssets[slot].path, revision);
