import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PathValidationError,
  RootPathValidator,
  createRootPathValidator,
} from '../src/media.js';

test('normalizes supported media path formats without duplicate roots', () => {
  const validator = new RootPathValidator('/nas', '/tmp/media');
  assert.equal(validator.normalizeInternalPath('discoDVecchio'), '/discoDVecchio');
  assert.equal(validator.normalizeInternalPath('/discoDVecchio'), '/discoDVecchio');
  assert.equal(validator.normalizeInternalPath('/nas/discoDVecchio'), '/discoDVecchio');
  assert.equal(validator.normalizeInternalPath('/nas/nas/discoDVecchio'), '/discoDVecchio');
});

test('supports MEDIA_ROOT ending in /media', () => {
  const validator = new RootPathValidator('/nas/media', '/tmp/media');
  assert.equal(validator.normalizeInternalPath('/media/discoDVecchio'), '/discoDVecchio');
  assert.equal(validator.normalizeInternalPath('/discoDVecchio'), '/discoDVecchio');
});

test('missing media path returns a 404 validation error', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'foto-nas-media-'));
  try {
    const validator = await createRootPathValidator(temp);
    await assert.rejects(
      validator.validateLibraryPath('/missing'),
      (error: unknown) => error instanceof PathValidationError && error.statusCode === 404,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
