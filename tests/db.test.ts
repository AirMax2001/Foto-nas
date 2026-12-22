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
    repository.updateScanProgress(run.id, 4, 10, 5000, 7500);
    const updated = repository.getScanRun(run.id);
    assert.equal(updated?.processed, 4);
    assert.equal(updated?.total, 10);
    assert.equal(updated?.percent, 40);
    assert.equal(updated?.elapsedMs, 5000);
    assert.equal(updated?.etaMs, 7500);
  } finally {
    db?.close();
    await rm(temp, { recursive: true, force: true });
  }
});
