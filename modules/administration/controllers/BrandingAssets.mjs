import { assetSlot, palettePath } from '../../../app/Services/BrandingAssets.mjs';
import { paletteCss } from '../services/BrandingColors.mjs';
import { send } from '../../../packages/wire-node/src/protocol.mjs';

export function serveBrandingAsset(ctx) {
  const { req, res, url } = ctx;
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    return send(res, 405, 'Method not allowed.', 'text/plain; charset=utf-8');
  }
  const versions = url.searchParams.getAll('v');
  const revision = versions.length ? Number(versions[0]) : null;
  if (revision !== null && (versions.length !== 1 || !Number.isSafeInteger(revision) || revision < 0 ||
      String(revision) !== versions[0] || !url.search.slice(1).split('&').includes(`v=${revision}`))) {
    return send(res, 400, 'Invalid branding revision.', 'text/plain; charset=utf-8');
  }
  if (url.pathname === palettePath) {
    const palette = ctx.auth.brandPalette(revision);
    if (!palette) return send(res, 404, 'Branding revision not available.', 'text/plain; charset=utf-8');
    return send(res, 200, paletteCss(palette.base, palette.colorwayId, palette.surfaces), 'text/css; charset=utf-8');
  }
  const slot = assetSlot(url.pathname);
  const asset = ctx.auth.brandAsset(slot, revision);
  if (!asset && slot === 'favicon' && revision === null) {
    res.setHeader('Location', '/wire-mark.svg');
    return send(res, 302, '', 'text/plain; charset=utf-8');
  }
  if (!asset) return send(res, 404, 'Image not configured.', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', asset.bytes.length);
  return send(res, 200, asset.bytes, asset.type);
}
