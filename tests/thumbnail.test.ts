import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { SharpThumbnailGenerator } from '../src/thumbnail.js';

test('photo thumbnails are small WebP cache files', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'foto-nas-thumb-'));
  const source = join(temp, 'source.jpg');
  const cache = join(temp, 'cache');
  await sharp({
    create: {
      width: 800,
      height: 600,
      channels: 3,
      background: '#336699',
    },
  }).jpeg().toFile(source);

  try {
    const generator = new SharpThumbnailGenerator(cache);
    const path = await generator.generate(1, source, 'photo');
    const metadata = await sharp(path).metadata();
    assert.equal(metadata.format, 'webp');
    assert.ok(metadata.width && metadata.width <= 240);
    assert.ok(metadata.height && metadata.height <= 240);
    assert.equal(path, generator.getPath(1));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
