import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppConfig } from '../src/config.js';
import type { SqliteRepository } from '../src/db.js';
import { createRootPathValidator } from '../src/media.js';
import { IncrementalScanner } from '../src/scanner.js';
import type { ThumbnailGenerator } from '../src/thumbnail.js';

test('scan publishes incremental processed, elapsed and reliable ETA', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'foto-nas-scanner-'));
  const mediaRoot = join(temp, 'media');
  const testRoot = join(mediaRoot, 'test');
  await mkdir(testRoot, { recursive: true });
  for (let index = 0; index < 12; index += 1) {
    await writeFile(join(testRoot, `${index}.jpg`), `not-an-image-${index}`);
  }

  const progressCalls: Array<{
    processed: number;
    total: number;
    elapsedMs: number;
    etaMs: number | null;
    phase: string;
    ratePerSec: number;
  }> = [];
  let finishArgs: Array<unknown> | null = null;
  let mediaId = 0;
  const repository = {
    getLibrary() {
      return {
        id: 1,
        name: 'test',
        paths: ['/test'],
        createdAt: '',
        updatedAt: '',
        scanStatus: null,
        scanStartedAt: null,
        scanFinishedAt: null,
        scanError: null,
      };
    },
    createScanRun() {
      return { id: 1 };
    },
    markScanRunRunning() {},
    updateScanProgress(
      _id: number,
      processed: number,
      total: number,
      elapsedMs: number,
      etaMs: number | null,
      phase: string,
      ratePerSec: number,
    ) {
      progressCalls.push({ processed, total, elapsedMs, etaMs, phase, ratePerSec });
    },
    finishScanRun(...args: unknown[]) {
      finishArgs = args;
    },
    upsertDirectory() {},
    getMediaByPath() { return null; },
    upsertMedia(item: Record<string, unknown>) {
      mediaId += 1;
      return {
        id: mediaId,
        libraryId: item.libraryId,
        libraryName: 'test',
        path: item.path,
        type: item.type,
        mime: item.mime,
        size: item.size,
        mtimeMs: item.mtimeMs,
        hash: item.hash,
        exifAt: item.exifAt,
        width: item.width,
        height: item.height,
        thumbPath: item.thumbPath,
        error: item.error,
        createdAt: '',
        updatedAt: '',
      };
    },
    deleteStaleMedia() {},
    deleteStaleDirectories() {},
  } as unknown as SqliteRepository;
  const thumbnails: ThumbnailGenerator = {
    async generate() {
      await new Promise((resolve) => setTimeout(resolve, 260));
      return '/cache/thumb.webp';
    },
    async exists() { return false; },
    getPath() { return '/cache/thumb.webp'; },
    async delete() {},
  };
  const validator = await createRootPathValidator(mediaRoot);
  const config = {
    maxScanDepth: 32,
  } as AppConfig;
  const scanner = new IncrementalScanner(repository, validator, thumbnails, config);

  try {
    await scanner.scanLibrary(1);
    assert.equal(progressCalls.some((call) => call.phase === 'enumerating'), true);
    assert.equal(progressCalls.some((call) => call.phase === 'scanning' && call.processed > 0), true);
    assert.equal(progressCalls.some((call) => call.processed >= 10 && call.etaMs === null), true);
    assert.equal(progressCalls.some((call) => call.processed === 12 && call.etaMs === 0), true);
    assert.equal(progressCalls.some((call) => call.elapsedMs > 0 && call.ratePerSec > 0), true);
    assert.equal(finishArgs?.[1], 'completed');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
