import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppConfig } from '../src/config.js';
import type { SqliteRepository } from '../src/db.js';
import { createRootPathValidator } from '../src/media.js';
import { calculateScanEta, IncrementalScanner } from '../src/scanner.js';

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
    getScanRun() {
      return {
        id: 1,
        libraryId: 1,
        status: 'running',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
        found: 0,
        indexed: 0,
        processed: 0,
        total: 0,
        percent: 0,
        elapsedMs: 0,
        etaMs: null,
        phase: 'enumerating',
        ratePerSec: 0,
        updatedAt: new Date().toISOString(),
      };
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
      assert.equal(item.thumbPath, null);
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
  const validator = await createRootPathValidator(mediaRoot);
  const config = {
    maxScanDepth: 32,
  } as AppConfig;
  const scanner = new IncrementalScanner(repository, validator, config);

  try {
    await scanner.scanLibrary(1);
    assert.equal(progressCalls.some((call) => call.phase === 'enumerating'), true);
    assert.equal(progressCalls.some((call) => call.phase === 'scanning' && call.processed > 0), true);
    assert.equal(progressCalls.some((call) => call.processed >= 10 && call.etaMs === null), true);
    assert.equal(progressCalls.some((call) => call.elapsedMs > 0 && call.ratePerSec > 0), true);
    assert.equal(finishArgs?.[1], 'completed');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('ETA remains null until the smoothing threshold is met', () => {
  assert.equal(calculateScanEta(9, 100, 4000, 2), null);
  assert.equal(calculateScanEta(10, 100, 2999, 2), null);
  assert.equal(calculateScanEta(10, 100, 3000, 2), 45000);
});

test('scheduleScan reuses an active running scan', async () => {
  let createCalls = 0;
  let scanRunReads = 0;
  const repository = {
    getLibrary() {
      return { id: 1, name: 'test', paths: [] };
    },
    getLatestScanRun() {
      return {
        id: 7,
        libraryId: 1,
        status: 'running',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
        found: 20,
        indexed: 10,
        processed: 10,
        total: 20,
        percent: 50,
        elapsedMs: 1000,
        etaMs: null,
        phase: 'scanning',
        ratePerSec: 10,
        updatedAt: new Date().toISOString(),
      };
    },
    createScanRun() {
      createCalls += 1;
      throw new Error('A new run must not be created');
    },
    getScanRun() {
      scanRunReads += 1;
      return {
        id: 7,
        libraryId: 1,
        status: 'running',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
        found: 20,
        indexed: 10,
        processed: 10,
        total: 20,
        percent: 50,
        elapsedMs: 1000,
        etaMs: null,
        phase: 'scanning',
        ratePerSec: 10,
        updatedAt: new Date().toISOString(),
      };
    },
    markScanRunRunning() {},
    updateScanProgress() {},
    finishScanRun() {},
    upsertDirectory() {},
    deleteStaleMedia() {},
    deleteStaleDirectories() {},
  } as unknown as SqliteRepository;
  const validator = await createRootPathValidator(tmpdir());
  const scanner = new IncrementalScanner(repository, validator, {} as AppConfig);
  const runId = await scanner.scheduleScan(1, 1500);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(runId, 7);
  assert.equal(createCalls, 0);
  assert.equal(scanRunReads, 1);
});
