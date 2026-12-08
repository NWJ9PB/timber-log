import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';

const convert = async () => (await import('../../app/Services/BrandingImages.mjs')).convertBrandingImage;

async function fixture() {
  return sharp({ create: { width: 580, height: 200, channels: 4, background: '#a255dd' } }).png().toBuffer();
}

test('a raster upload produces a square icon and multi-resolution ICO with real PNG frames', async () => {
  const create = await convert();
  const assets = await create('icon', await fixture());
  assert.deepEqual(assets.map(asset => asset.slot).sort(), ['favicon','favicon32','icon','touch']);
  const icon = assets.find(asset => asset.slot === 'icon');
  assert.equal(icon.type, 'image/png');
  const meta = await sharp(icon.bytes).metadata();
  assert.deepEqual([meta.width, meta.height], [256, 256]);
  const ico = assets.find(asset => asset.slot === 'favicon');
  assert.equal(ico.type, 'image/x-icon');
  const bytes = ico.bytes;
  assert.equal(bytes.readUInt16LE(2), 1);
  assert.equal(bytes.readUInt16LE(4), 3);
  for (const [i, size] of [16, 32, 48].entries()) {
    const row = 6 + 16 * i;
    assert.deepEqual([bytes[row], bytes[row + 1]], [size, size]);
    const start = bytes.readUInt32LE(row + 12), length = bytes.readUInt32LE(row + 8);
    const image = await sharp(bytes.subarray(start, start + length)).metadata();
    assert.deepEqual([image.format, image.width, image.height], ['png', size, size]);
  }
  for (const [slot, size] of [['favicon32', 32], ['touch', 180]]) {
    const variant = assets.find(asset => asset.slot === slot);
    assert.equal(variant.type, 'image/png');
    const image = await sharp(variant.bytes).metadata();
    assert.deepEqual([image.format, image.width, image.height], ['png', size, size]);
  }
});

test('banner images are normalized and unsupported or malformed inputs are refused', async () => {
  const create = await convert();
  for (const [slot, width, height] of [['auth-banner', 1200, 400], ['sidebar-banner', 480, 144]]) {
    const [asset] = await create(slot, await fixture());
    assert.equal(asset.slot, slot);
    assert.equal(asset.type, 'image/webp');
    const meta = await sharp(asset.bytes).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['webp', width, height]);
  }
  await assert.rejects(create('icon', Buffer.from('<svg></svg>')), { status: 422 });
  const truncated = (await fixture()).subarray(0, 24);
  await assert.rejects(create('icon', truncated), { status: 422 });
});
