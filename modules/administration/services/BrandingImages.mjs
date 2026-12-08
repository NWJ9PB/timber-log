import sharp from 'sharp';
import { HttpError } from '../../../packages/wire-node/src/index.mjs';
import { brandAssets, imageUploadLimit } from '../../../app/Services/BrandingAssets.mjs';

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const decoder = { limitInputPixels: 20_000_000, failOn: 'error', pages: 1 };
const transparent = { r: 0, g: 0, b: 0, alpha: 0 };
const asset = (slot, bytes) => ({ slot, type: brandAssets[slot].type, bytes });

function supported(bytes) {
  return bytes.subarray(0, 8).equals(pngSignature) ||
    (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
    (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP');
}

function ico(frames) {
  const directory = Buffer.alloc(6 + frames.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(frames.length, 4);
  let offset = directory.length;
  for (const [i, { edge, bytes }] of frames.entries()) {
    const row = 6 + i * 16;
    directory[row] = edge;
    directory[row + 1] = edge;
    directory.writeUInt16LE(1, row + 4);
    directory.writeUInt16LE(32, row + 6);
    directory.writeUInt32LE(bytes.length, row + 8);
    directory.writeUInt32LE(offset, row + 12);
    offset += bytes.length;
  }
  return Buffer.concat([directory, ...frames.map(frame => frame.bytes)]);
}

export async function convertBrandingImage(kind, input) {
  if (!['icon', 'auth-banner', 'sidebar-banner'].includes(kind)) throw new HttpError(422, 'Unknown image type');
  if (!(input instanceof Uint8Array) || !input.length || input.length > imageUploadLimit) throw new HttpError(422, 'Choose an image up to 4 MiB');
  const bytes = Buffer.from(input);
  if (!supported(bytes)) throw new HttpError(422, 'Choose a PNG, JPEG, or WebP image');
  try {
    if (kind !== 'icon') {
      const [width, height] = kind === 'auth-banner' ? [1200, 400] : [480, 144];
      const banner = await sharp(bytes, decoder).autoOrient().resize(width, height, { fit: 'cover', position: 'centre' }).webp({ quality: 84 }).toBuffer();
      return [asset(kind, banner)];
    }
    const square = await sharp(bytes, decoder).autoOrient().ensureAlpha().resize(256, 256, { fit: 'contain', background: transparent }).png().toBuffer();
    const small = edge => sharp(square).resize(edge, edge).png().toBuffer();
    const frames = await Promise.all([16, 32, 48].map(async edge => ({ edge, bytes: await small(edge) })));
    return [asset('icon', square), asset('favicon', ico(frames)), asset('favicon32', frames[1].bytes), asset('touch', await small(180))];
  } catch {
    throw new HttpError(422, 'Could not read the image. Use a valid PNG, JPEG, or WebP under 20 megapixels.');
  }
}
