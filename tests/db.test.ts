import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { SqliteDatabase, SqliteRepository } from '../src/db.js';

test('DB_PATH creates its parent directory and opens SQLite', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'foto-nas-db-'));
  const dbPath = join(temp, 'nested', 'gallery.db');
  let db: SqliteDatabase | null = null;
  try {
    db = await SqliteDatabase.create(dbPath);
    db.ping();
    assert.equal((await stat(dbPath)).isFile(), true);
  } finally {
    db?.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test('migrates old media and scan_runs tables with progress columns', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'foto-nas-db-migrate-'));
  const dbPath = join(temp, 'gallery.db');
  const oldDb = new Database(dbPath);
  oldDb.exec(`
    CREATE TABLE media (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      library_id INTEGER NOT NULL,
      path TEXT NOT NULL,
      type TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      mtime_ms REAL NOT NULL,
      hash TEXT NOT NULL,
      exif_at TEXT,
      width INTEGER,
      height INTEGER,
      thumb_path TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE scan_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      library_id INTEGER NOT NULL,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      error TEXT,
      found INTEGER NOT NULL DEFAULT 0,
      indexed_count INTEGER NOT NULL DEFAULT 0
    );
  `);
  oldDb.close();
  let db: SqliteDatabase | null = null;
  try {
    db = await SqliteDatabase.create(dbPath);
    const mediaColumns = db.connection.prepare('PRAGMA table_info(media)').all() as Array<{ name: string }>;
    const scanColumns = db.connection.prepare('PRAGMA table_info(scan_runs)').all() as Array<{ name: string }>;
    assert.equal(mediaColumns.some((column) => column.name === 'sort_at'), true);
    assert.equal(scanColumns.some((column) => column.name === 'percent'), true);
    assert.equal(scanColumns.some((column) => column.name === 'eta_ms'), true);
    assert.equal(scanColumns.some((column) => column.name === 'phase'), true);
    assert.equal(scanColumns.some((column) => column.name === 'rate_per_sec'), true);
  } finally {
    db?.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test('scan progress is persisted and returned', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'foto-nas-db-progress-'));
  const dbPath = join(temp, 'gallery.db');
  let db: SqliteDatabase | null = null;
  try {
    db = await SqliteDatabase.create(dbPath);
    const repository = new SqliteRepository(db);
    const library = repository.createLibrary('test', ['/test']);
    const run = repository.createScanRun(library.id, 'running');
    repository.updateScanProgress(run.id, 4, 10, 5000, 7500, 'scanning', 0.8);
    const updated = repository.getScanRun(run.id);
    assert.equal(updated?.processed, 4);
    assert.equal(updated?.total, 10);
    assert.equal(updated?.percent, 40);
    assert.equal(updated?.elapsedMs, 5000);
    assert.equal(updated?.etaMs, 7500);
    assert.equal(updated?.phase, 'scanning');
    assert.equal(updated?.ratePerSec, 0.8);
    repository.finishScanRun(run.id, 'completed', 10, 10, null, 6000, 1);
    const completed = repository.getScanRun(run.id);
    assert.equal(completed?.phase, 'completed');
    assert.equal(completed?.elapsedMs, 6000);
    assert.equal(completed?.etaMs, 0);
    assert.equal(completed?.ratePerSec, 1);
  } finally {
    db?.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test('directory listing excludes empty and non-media directories', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'foto-nas-db-folders-'));
  const dbPath = join(temp, 'gallery.db');
  let db: SqliteDatabase | null = null;
  try {
    db = await SqliteDatabase.create(dbPath);
    const repository = new SqliteRepository(db);
    const library = repository.createLibrary('test', ['/test']);
    const otherLibrary = repository.createLibrary('other', ['/other']);

    for (const path of ['/test/empty', '/test/only-txt', '/test/only-zip', '/test/parent', '/test/parent/photo']) {
      repository.upsertDirectory(library.id, path, path.split('/').pop() ?? path);
    }
    repository.upsertDirectory(otherLibrary.id, '/other', 'other');
    repository.upsertMedia({
      libraryId: library.id,
      path: '/test/parent/photo/a.jpg',
      type: 'photo',
      mime: 'image/jpeg',
      size: 10,
      mtimeMs: 1000,
      hash: 'hash',
      exifAt: null,
      width: 10,
      height: 10,
      thumbPath: null,
      error: null,
    });

    test('media listing filters type and orders photo/video first', async () => {
      const temp = await mkdtemp(join(tmpdir(), 'foto-nas-db-media-'));
      const dbPath = join(temp, 'gallery.db');
      let db: SqliteDatabase | null = null;
      try {
        db = await SqliteDatabase.create(dbPath);
        const repository = new SqliteRepository(db);
        const library = repository.createLibrary('test', ['/test']);
        const items = [
          { path: '/test/video.mp4', type: 'video' as const, mime: 'video/mp4', hash: 'video' },
          { path: '/test/photo.jpg', type: 'photo' as const, mime: 'image/jpeg', hash: 'photo' },
        ];
        for (const item of items) {
          repository.upsertMedia({
            libraryId: library.id,
            path: item.path,
            type: item.type,
            mime: item.mime,
            size: 10,
            mtimeMs: 1000,
            hash: item.hash,
            exifAt: null,
            width: 10,
            height: 10,
            thumbPath: null,
            error: null,
          });
        }

        const photos = repository.listMedia(library.id, null, true, 0, 80, 'photo', 'date');
        assert.deepEqual(photos.items.map((item) => item.path), ['/test/photo.jpg']);

        const videosFirst = repository.listMedia(library.id, null, true, 0, 80, null, 'videos-first');
        assert.deepEqual(videosFirst.items.map((item) => item.path), [
          '/test/video.mp4',
          '/test/photo.jpg',
        ]);

        const photosFirst = repository.listMedia(library.id, null, true, 0, 80, null, 'photos-first');
        assert.deepEqual(photosFirst.items.map((item) => item.path), [
          '/test/photo.jpg',
          '/test/video.mp4',
        ]);
      } finally {
        db?.close();
        await rm(temp, { recursive: true, force: true });
      }
    });
    repository.upsertMedia({
      libraryId: otherLibrary.id,
      path: '/other/b.jpg',
      type: 'photo',
      mime: 'image/jpeg',
      size: 10,
      mtimeMs: 1000,
      hash: 'hash2',
      exifAt: null,
      width: 10,
      height: 10,
      thumbPath: null,
      error: null,
    });

    const directories = repository.getDirectories(library.id);
    assert.deepEqual(
      directories.map((directory) => directory.path),
      ['/test/parent', '/test/parent/photo'],
    );
    assert.equal(directories[0]?.directCount, 0);
    assert.equal(directories[0]?.recursiveCount, 1);
    assert.equal(directories[1]?.directCount, 1);
    assert.equal(directories[1]?.recursiveCount, 1);

    const directOnly = repository.getDirectories(library.id, null, false);
    assert.deepEqual(directOnly.map((directory) => directory.path), ['/test/parent/photo']);

    const other = repository.getDirectories(otherLibrary.id);
    assert.deepEqual(other.map((directory) => directory.path), ['/other']);
  } finally {
    db?.close();
    await rm(temp, { recursive: true, force: true });
  }
});
