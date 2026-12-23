import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerRoutes, type RouteDependencies } from '../src/routes.js';

test('scan accepts empty JSON body and {}', async () => {
  const app = Fastify();
  let folderArgs: Array<number | string | boolean | null> = [];
  let mediaArgs: Array<number | string | boolean | null> = [];
  const deps = {
    db: { ping() {} },
    repository: {
      getLibrary(id: number) {
        return id === 1 ? { id: 1 } : null;
      },
      getLatestScanRun(id: number) {
        return id === 1 ? {
          id: 7,
          libraryId: 1,
          status: 'running',
          processed: 4,
          total: 10,
          percent: 40,
          elapsedMs: 5000,
          etaMs: 7500,
          phase: 'scanning',
          ratePerSec: 0.8,
        } : null;
      },
      getDirectories(...args: Array<number | string | boolean | null>) {
        folderArgs = args;
        return [];
      },
      listMedia(...args: Array<number | string | boolean | null>) {
        mediaArgs = args;
        return { items: [], total: 0 };
      },
    },
    scanner: {
      async scheduleScan() { return 7; },
    },
    validator: {
      normalizeInternalPath(value: string) { return value; },
    },
    thumbnails: {},
    config: { scanDebounceMs: 0 },
  } as unknown as RouteDependencies;
  registerRoutes(app, deps);

  try {
    const empty = await app.inject({
      method: 'POST',
      url: '/api/libraries/1/scan',
      headers: { 'content-type': 'application/json' },
      payload: '',
    });
    assert.equal(empty.statusCode, 202);

    const object = await app.inject({
      method: 'POST',
      url: '/api/libraries/1/scan',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    assert.equal(object.statusCode, 202);

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/libraries/1/scan',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    });
    assert.equal(invalid.statusCode, 400);

    const status = await app.inject({
      method: 'GET',
      url: '/api/libraries/1/scan/status',
    });
    assert.equal(status.statusCode, 200);
    assert.equal(status.json().percent, 40);
    assert.equal(status.json().phase, 'scanning');
    assert.equal(status.json().ratePerSec, 0.8);

    const folders = await app.inject({
      method: 'GET',
      url: '/api/libraries/1/folders?folder=/test&recursive=false',
    });
    assert.equal(folders.statusCode, 200);
    assert.deepEqual(folderArgs, [1, '/test', false]);

    const media = await app.inject({
      method: 'GET',
      url: '/api/media?libraryId=1&type=video&order=photos-first&offset=0&limit=40',
    });
    assert.equal(media.statusCode, 200);
    assert.deepEqual(mediaArgs, [1, null, true, 0, 40, 'video', 'photos-first']);
  } finally {
    await app.close();
  }
});

test('thumbnail endpoint generates on demand and sends ETag', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'foto-nas-route-'));
  const sourcePath = join(temp, 'source.jpg');
  const cachePath = join(temp, '1.webp');
  await writeFile(sourcePath, 'source');
  const media = {
    id: 1,
    libraryId: 1,
    libraryName: 'test',
    path: '/test/source.jpg',
    type: 'video',
    mime: 'video/mp4',
    thumbPath: null,
  };
  const app = Fastify();
  const deps = {
    db: { ping() {} },
    repository: {
      getMediaById() { return media; },
      updateMediaThumbnail(id: number, thumbPath: string, error: string | null) {
        assert.equal(id, 1);
        assert.equal(error, null);
        media.thumbPath = thumbPath;
      },
    },
    scanner: {},
    validator: {
      async resolveInternalPath() { return sourcePath; },
    },
    thumbnails: {
      async generate(_id: number, _source: string, type: string) {
        assert.equal(type, 'video');
        await writeFile(cachePath, 'webp');
        return cachePath;
      },
      async exists() { return true; },
      getPath() { return cachePath; },
    },
    config: {},
  } as unknown as RouteDependencies;
  registerRoutes(app, deps);

  try {
    const first = await app.inject({
      method: 'GET',
      url: '/api/media/1/thumbnail',
    });
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers['content-type'], 'image/webp');
    assert.equal(typeof first.headers.etag, 'string');

    const second = await app.inject({
      method: 'GET',
      url: '/api/media/1/thumbnail',
      headers: { 'if-none-match': first.headers.etag },
    });
    assert.equal(second.statusCode, 304);
  } finally {
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
});
