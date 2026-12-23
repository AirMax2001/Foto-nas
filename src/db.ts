import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  DirectoryItem,
  Library,
  MediaItem,
  MediaUpsert,
  ScanRun,
} from './types.js';

export class SqliteDatabase {
  readonly connection: Database.Database;

  constructor(filePath: string) {
    this.connection = new Database(filePath);
    this.connection.pragma('journal_mode = WAL');
    this.connection.pragma('foreign_keys = ON');
    this.connection.pragma('busy_timeout = 5000');
    this.migrate();
  }

  static async create(dbPath: string): Promise<SqliteDatabase> {
    mkdirSync(dirname(dbPath), { recursive: true });
    try {
      return new SqliteDatabase(dbPath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Cannot open SQLite database at ${dbPath}: ${message}`, { cause: error });
    }
  }

  ping(): void {
    this.connection.prepare('SELECT 1').get();
  }

  close(): void {
    this.connection.close();
  }

  private migrate(): void {
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS libraries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS library_paths (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(library_id, path)
      );
      CREATE TABLE IF NOT EXISTS media (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        type TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        mtime_ms REAL NOT NULL,
        hash TEXT NOT NULL,
        exif_at TEXT,
        sort_at TEXT,
        width INTEGER,
        height INTEGER,
        thumb_path TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(library_id, path)
      );
      CREATE INDEX IF NOT EXISTS idx_media_library_exif ON media(library_id, exif_at DESC);
      CREATE INDEX IF NOT EXISTS idx_media_library_path ON media(library_id, path);
      CREATE TABLE IF NOT EXISTS directories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(library_id, path)
      );
      CREATE INDEX IF NOT EXISTS idx_directories_library_path ON directories(library_id, path);
      CREATE TABLE IF NOT EXISTS scan_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        error TEXT,
        found INTEGER NOT NULL DEFAULT 0,
        indexed_count INTEGER NOT NULL DEFAULT 0,
        processed INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL DEFAULT 0,
        percent INTEGER NOT NULL DEFAULT 0,
        elapsed_ms INTEGER NOT NULL DEFAULT 0,
        eta_ms INTEGER,
        phase TEXT NOT NULL DEFAULT 'enumerating',
        rate_per_sec REAL NOT NULL DEFAULT 0,
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_scan_runs_library ON scan_runs(library_id, id DESC);
    `);
    this.ensureColumn('media', 'sort_at', 'TEXT');
    this.ensureColumn('scan_runs', 'processed', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('scan_runs', 'total', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('scan_runs', 'percent', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('scan_runs', 'elapsed_ms', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('scan_runs', 'eta_ms', 'INTEGER');
    this.ensureColumn('scan_runs', 'phase', "TEXT NOT NULL DEFAULT 'enumerating'");
    this.ensureColumn('scan_runs', 'rate_per_sec', 'REAL NOT NULL DEFAULT 0');
    this.ensureColumn('scan_runs', 'updated_at', 'TEXT');
    this.connection.exec(`
      UPDATE media SET sort_at = COALESCE(
        exif_at,
        strftime('%Y-%m-%dT%H:%M:%fZ', mtime_ms / 1000, 'unixepoch')
      )
      WHERE sort_at IS NULL;
      UPDATE scan_runs SET updated_at = COALESCE(updated_at, started_at)
      WHERE updated_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_media_library_sort ON media(library_id, sort_at DESC, path);
    `);
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.connection.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((entry) => entry.name === column)) {
      this.connection.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }
}

export class SqliteRepository {
  constructor(private readonly db: SqliteDatabase) {}

  listLibraries(): Library[] {
    const rows = this.db.connection.prepare(`
      SELECT l.id, l.name, l.created_at, l.updated_at,
             sr.status AS scan_status, sr.started_at AS scan_started_at,
             sr.finished_at AS scan_finished_at, sr.error AS scan_error
      FROM libraries l
      LEFT JOIN scan_runs sr ON sr.id = (
        SELECT id FROM scan_runs WHERE library_id = l.id ORDER BY id DESC LIMIT 1
      )
      ORDER BY l.name COLLATE NOCASE
    `).all() as LibraryRow[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      paths: this.getPaths(row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      scanStatus: row.scan_status,
      scanStartedAt: row.scan_started_at,
      scanFinishedAt: row.scan_finished_at,
      scanError: row.scan_error,
    }));
  }

  getLibrary(id: number): Library | null {
    const row = this.db.connection.prepare(`
      SELECT l.id, l.name, l.created_at, l.updated_at,
             sr.status AS scan_status, sr.started_at AS scan_started_at,
             sr.finished_at AS scan_finished_at, sr.error AS scan_error
      FROM libraries l
      LEFT JOIN scan_runs sr ON sr.id = (
        SELECT id FROM scan_runs WHERE library_id = l.id ORDER BY id DESC LIMIT 1
      )
      WHERE l.id = ?
    `).get(id) as LibraryRow | undefined;
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      paths: this.getPaths(row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      scanStatus: row.scan_status,
      scanStartedAt: row.scan_started_at,
      scanFinishedAt: row.scan_finished_at,
      scanError: row.scan_error,
    };
  }

  createLibrary(name: string, paths: string[]): Library {
    const now = new Date().toISOString();
    const transaction = this.db.connection.transaction(() => {
      const result = this.db.connection.prepare(
        'INSERT INTO libraries (name, created_at, updated_at) VALUES (?, ?, ?)',
      ).run(name, now, now);
      const id = Number(result.lastInsertRowid);
      this.insertPaths(id, paths, now);
      return id;
    });
    const id = transaction();
    return this.getLibrary(id)!;
  }

  updateLibrary(id: number, name: string, paths: string[]): Library {
    const now = new Date().toISOString();
    const transaction = this.db.connection.transaction(() => {
      this.db.connection.prepare(
        'UPDATE libraries SET name = ?, updated_at = ? WHERE id = ?',
      ).run(name, now, id);
      this.db.connection.prepare('DELETE FROM library_paths WHERE library_id = ?').run(id);
      this.insertPaths(id, paths, now);
    });
    transaction();
    return this.getLibrary(id)!;
  }

  deleteLibrary(id: number): void {
    this.db.connection.prepare('DELETE FROM libraries WHERE id = ?').run(id);
  }

  getMediaForLibrary(libraryId: number): MediaItem[] {
    const rows = this.db.connection.prepare(`
      SELECT m.*, l.name AS library_name
      FROM media m JOIN libraries l ON l.id = m.library_id
      WHERE m.library_id = ?
    `).all(libraryId) as MediaRow[];
    return rows.map(toMediaItem);
  }

  getMediaById(id: number): MediaItem | null {
    const row = this.db.connection.prepare(`
      SELECT m.*, l.name AS library_name
      FROM media m JOIN libraries l ON l.id = m.library_id
      WHERE m.id = ?
    `).get(id) as MediaRow | undefined;
    return row ? toMediaItem(row) : null;
  }

  getMediaByPath(libraryId: number, path: string): MediaItem | null {
    const row = this.db.connection.prepare(`
      SELECT m.*, l.name AS library_name
      FROM media m JOIN libraries l ON l.id = m.library_id
      WHERE m.library_id=? AND m.path=?
    `).get(libraryId, path) as MediaRow | undefined;
    return row ? toMediaItem(row) : null;
  }

  listMedia(
    libraryId: number | null,
    folder: string | null,
    recursive: boolean,
    offset: number,
    limit: number,
    mediaType: 'photo' | 'video' | null,
    mediaOrder: 'date' | 'photos-first' | 'videos-first',
  ): {
    items: MediaItem[];
    total: number;
  } {
    const conditions: string[] = [];
    const params: Array<number | string> = [];
    if (libraryId !== null) {
      conditions.push('m.library_id = ?');
      params.push(libraryId);
    }
    if (mediaType !== null) {
      conditions.push('m.type = ?');
      params.push(mediaType);
    }
    if (folder !== null) {
      if (recursive) {
        conditions.push('(m.path = ? OR substr(m.path, 1, length(?) + 1) = ? || ?)');
        params.push(folder, folder, folder, '/');
      } else {
        conditions.push(
          'substr(m.path, 1, length(?) + 1) = ? || ? '
          + "AND instr(substr(m.path, length(?) + 2), '/') = 0",
        );
        params.push(folder, folder, '/', folder);
      }
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = this.db.connection.prepare(`
      SELECT COUNT(*) AS count FROM media m ${where}
    `).get(...params) as { count: number };
    const orderBy = mediaOrder === 'photos-first'
      ? "CASE WHEN m.type='photo' THEN 0 ELSE 1 END, m.sort_at DESC, m.path COLLATE NOCASE"
      : mediaOrder === 'videos-first'
        ? "CASE WHEN m.type='video' THEN 0 ELSE 1 END, m.sort_at DESC, m.path COLLATE NOCASE"
        : 'm.sort_at DESC, m.path COLLATE NOCASE';
    const rows = this.db.connection.prepare(`
      SELECT m.*, l.name AS library_name
      FROM media m JOIN libraries l ON l.id = m.library_id
      ${where}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as MediaRow[];
    return { items: rows.map(toMediaItem), total: countRow.count };
  }

  getDirectories(
    libraryId: number | null,
    folder: string | null = null,
    recursive = true,
  ): DirectoryItem[] {
    const conditions: string[] = [];
    const params: Array<number | string> = [];
    if (libraryId !== null) {
      conditions.push('d.library_id=?');
      params.push(libraryId);
    }
    if (folder !== null) {
      if (folder === '/') {
        conditions.push("(d.path='/' OR substr(d.path, 1, 1)='/')");
      } else {
        conditions.push('(d.path=? OR substr(d.path, 1, length(?)+1)=? || ?)');
        params.push(folder, folder, folder, '/');
      }
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(recursive ? 1 : 0, recursive ? 1 : 0);
    const query = `
      WITH directory_counts AS (
        SELECT d.id, d.library_id, d.path, d.name, l.name AS library_name,
          (
            SELECT COUNT(*) FROM media m
            WHERE m.library_id=d.library_id
              AND (
                (d.path='/' AND substr(m.path, 1, 1)='/' AND instr(substr(m.path, 2), '/')=0)
                OR (
                  d.path!='/' AND substr(m.path, 1, length(d.path)+1)=d.path || '/'
                  AND instr(substr(m.path, length(d.path)+2), '/')=0
                )
              )
          ) AS direct_count,
          (
            SELECT COUNT(*) FROM media m
            WHERE m.library_id=d.library_id
              AND (
                (d.path='/' AND substr(m.path, 1, 1)='/')
                OR (d.path!='/' AND substr(m.path, 1, length(d.path)+1)=d.path || '/')
              )
          ) AS recursive_count
        FROM directories d
        JOIN libraries l ON l.id=d.library_id
        ${where}
      )
      SELECT *,
        CASE WHEN ?=1 THEN recursive_count ELSE direct_count END AS count
      FROM directory_counts
      WHERE CASE WHEN ?=1 THEN recursive_count ELSE direct_count END > 0
      ORDER BY path
    `;
    const rows = this.db.connection.prepare(query).all(...params) as DirectoryRow[];
    return rows.map((row) => ({
      id: row.id,
      libraryId: row.library_id,
      libraryName: row.library_name,
      path: row.path,
      name: row.name,
      count: row.count,
      directCount: row.direct_count,
      recursiveCount: row.recursive_count,
    }));
  }

  upsertMedia(item: MediaUpsert): MediaItem {
    const now = new Date().toISOString();
    const existing = this.db.connection.prepare(
      'SELECT id FROM media WHERE library_id=? AND path=?',
    ).get(item.libraryId, item.path) as { id: number } | undefined;
    if (existing) {
      this.db.connection.prepare(`
        UPDATE media SET type=?, mime=?, size=?, mtime_ms=?, hash=?, exif_at=?, sort_at=?, width=?,
                         height=?, thumb_path=?, error=?, updated_at=? WHERE id=?
      `).run(
        item.type, item.mime, item.size, item.mtimeMs, item.hash, item.exifAt,
        item.exifAt ?? new Date(item.mtimeMs).toISOString(),
        item.width, item.height, item.thumbPath, item.error, now, existing.id,
      );
      return this.getMediaById(existing.id)!;
    }
    const result = this.db.connection.prepare(`
      INSERT INTO media (
        library_id, path, type, mime, size, mtime_ms, hash, exif_at, width, height,
        thumb_path, error, sort_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      item.libraryId, item.path, item.type, item.mime, item.size, item.mtimeMs, item.hash,
      item.exifAt, item.width, item.height, item.thumbPath, item.error,
      item.exifAt ?? new Date(item.mtimeMs).toISOString(), now, now,
    );
    return this.getMediaById(Number(result.lastInsertRowid))!;
  }

  upsertDirectory(libraryId: number, path: string, name: string): void {
    const now = new Date().toISOString();
    this.db.connection.prepare(`
      INSERT INTO directories (library_id, path, name, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(library_id, path) DO UPDATE SET name=excluded.name
    `).run(libraryId, path, name, now);
  }

  deleteStaleMedia(libraryId: number, seenPaths: Set<string>): void {
    const rows = this.db.connection.prepare(
      'SELECT id, path FROM media WHERE library_id=?',
    ).all(libraryId) as Array<{ id: number; path: string }>;
    const deleteStatement = this.db.connection.prepare('DELETE FROM media WHERE id=?');
    for (const row of rows) {
      if (!seenPaths.has(row.path)) deleteStatement.run(row.id);
    }
  }

  deleteStaleDirectories(libraryId: number, seenPaths: Set<string>): void {
    const rows = this.db.connection.prepare(
      'SELECT id, path FROM directories WHERE library_id=?',
    ).all(libraryId) as Array<{ id: number; path: string }>;
    const deleteStatement = this.db.connection.prepare('DELETE FROM directories WHERE id=?');
    for (const row of rows) {
      if (!seenPaths.has(row.path)) deleteStatement.run(row.id);
    }
  }

  createScanRun(libraryId: number, status: 'scheduled' | 'running'): ScanRun {
    const now = new Date().toISOString();
    const result = this.db.connection.prepare(`
      INSERT INTO scan_runs (
        library_id, status, started_at, processed, total, percent, elapsed_ms, eta_ms,
        phase, rate_per_sec, updated_at
      ) VALUES (?, ?, ?, 0, 0, 0, 0, NULL, 'enumerating', 0, ?)
    `).run(libraryId, status, now, now);
    return this.getScanRun(Number(result.lastInsertRowid))!;
  }

  markScanRunRunning(id: number): void {
    const now = new Date().toISOString();
    this.db.connection.prepare(
      'UPDATE scan_runs SET status=?, started_at=?, phase=?, updated_at=? WHERE id=?',
    ).run('running', now, 'enumerating', now, id);
  }

  updateScanProgress(
    id: number,
    processed: number,
    total: number,
    elapsedMs: number,
    etaMs: number | null,
    phase: 'enumerating' | 'scanning',
    ratePerSec: number,
  ): void {
    const percent = total > 0 ? Math.min(100, Math.floor(processed * 100 / total)) : 0;
    const now = new Date().toISOString();
    this.db.connection.prepare(`
      UPDATE scan_runs SET processed=?, total=?, percent=?, elapsed_ms=?, eta_ms=?,
                           phase=?, rate_per_sec=?, updated_at=? WHERE id=?
    `).run(processed, total, percent, elapsedMs, etaMs, phase, ratePerSec, now, id);
  }

  updateScanRun(id: number, status: string, found: number, indexed: number, error: string | null): void {
    const now = new Date().toISOString();
    this.db.connection.prepare(`
      UPDATE scan_runs SET status=?, finished_at=?, error=?, found=?, indexed_count=?,
                           processed=?, total=?, percent=100, elapsed_ms=?, eta_ms=0, updated_at=? WHERE id=?
    `).run(status, now, error, found, indexed, found, found, 0, now, id);
  }

  finishScanRun(
    id: number,
    status: string,
    found: number,
    indexed: number,
    error: string | null,
    elapsedMs: number,
    ratePerSec: number,
  ): void {
    const now = new Date().toISOString();
    this.db.connection.prepare(`
      UPDATE scan_runs SET status=?, finished_at=?, error=?, found=?, indexed_count=?,
                           processed=?, total=?, percent=100, elapsed_ms=?, eta_ms=0,
                           phase=?, rate_per_sec=?, updated_at=? WHERE id=?
    `).run(
      status,
      now,
      error,
      found,
      indexed,
      found,
      found,
      elapsedMs,
      status === 'failed' || status === 'completed_with_errors' ? 'error' : 'completed',
      ratePerSec,
      now,
      id,
    );
  }

  updateMediaThumbnail(id: number, thumbPath: string | null, error: string | null): void {
    this.db.connection.prepare(
      'UPDATE media SET thumb_path=?, error=?, updated_at=? WHERE id=?',
    ).run(thumbPath, error, new Date().toISOString(), id);
  }

  getScanRun(id: number): ScanRun | null {
    const row = this.db.connection.prepare(
      'SELECT * FROM scan_runs WHERE id=?',
    ).get(id) as ScanRunRow | undefined;
    return row ? toScanRun(row) : null;
  }

  getLatestScanRun(libraryId: number): ScanRun | null {
    const row = this.db.connection.prepare(
      'SELECT * FROM scan_runs WHERE library_id=? ORDER BY id DESC LIMIT 1',
    ).get(libraryId) as ScanRunRow | undefined;
    return row ? toScanRun(row) : null;
  }

  private getPaths(libraryId: number): string[] {
    const rows = this.db.connection.prepare(
      'SELECT path FROM library_paths WHERE library_id=? ORDER BY path',
    ).all(libraryId) as Array<{ path: string }>;
    return rows.map((row) => row.path);
  }

  private insertPaths(libraryId: number, paths: string[], now: string): void {
    const statement = this.db.connection.prepare(`
      INSERT INTO library_paths (library_id, path, created_at) VALUES (?, ?, ?)
    `);
    for (const path of paths) statement.run(libraryId, path, now);
  }
}

interface LibraryRow {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
  scan_status: string | null;
  scan_started_at: string | null;
  scan_finished_at: string | null;
  scan_error: string | null;
}

interface MediaRow {
  id: number;
  library_id: number;
  library_name: string;
  path: string;
  type: 'photo' | 'video';
  mime: string;
  size: number;
  mtime_ms: number;
  hash: string;
  exif_at: string | null;
  width: number | null;
  height: number | null;
  thumb_path: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

interface DirectoryRow {
  id: number;
  library_id: number;
  library_name: string;
  path: string;
  name: string;
  count: number;
  direct_count: number;
  recursive_count: number;
}

interface ScanRunRow {
  id: number;
  library_id: number;
  status: string;
  started_at: string;
  finished_at: string | null;
  error: string | null;
  found: number;
  indexed_count: number;
  processed: number;
  total: number;
  percent: number;
  elapsed_ms: number;
  eta_ms: number | null;
  phase: 'enumerating' | 'scanning' | 'completed' | 'error';
  rate_per_sec: number;
  updated_at: string;
}

function toMediaItem(row: MediaRow): MediaItem {
  return {
    id: row.id,
    libraryId: row.library_id,
    libraryName: row.library_name,
    path: row.path,
    type: row.type,
    mime: row.mime,
    size: row.size,
    mtimeMs: row.mtime_ms,
    hash: row.hash,
    exifAt: row.exif_at,
    width: row.width,
    height: row.height,
    thumbPath: row.thumb_path,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toScanRun(row: ScanRunRow): ScanRun {
  return {
    id: row.id,
    libraryId: row.library_id,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    error: row.error,
    found: row.found,
    indexed: row.indexed_count,
    processed: row.processed,
    total: row.total,
    percent: row.percent,
    elapsedMs: row.elapsed_ms,
    etaMs: row.eta_ms,
    phase: row.phase,
    ratePerSec: row.rate_per_sec,
    updatedAt: row.updated_at,
  };
}
