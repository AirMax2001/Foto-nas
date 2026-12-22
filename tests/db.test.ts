import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteDatabase } from '../src/db.js';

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
