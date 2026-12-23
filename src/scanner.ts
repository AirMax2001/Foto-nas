import { createHash } from 'node:crypto';
import { createReadStream, Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { posix, basename } from 'node:path';
import exifr from 'exifr';
import sharp from 'sharp';
import type { AppConfig } from './config.js';
import type { SqliteRepository } from './db.js';
import { mediaTypeForPath, mimeForPath, type PathValidator } from './media.js';
import type { MediaItem, MediaUpsert } from './types.js';

export interface Scanner {
  scheduleScan(libraryId: number, delayMs: number): Promise<number>;
  scanLibrary(libraryId: number): Promise<void>;
}

export function calculateScanEta(
  processed: number,
  total: number,
  elapsedMs: number,
  ratePerSec: number,
): number | null {
  if (processed < 10 || elapsedMs < 3000 || ratePerSec <= 0) return null;
  return Math.round((total - processed) / ratePerSec * 1000);
}

interface MediaTask {
  internalPath: string;
  type: 'photo' | 'video';
}

export class IncrementalScanner implements Scanner {
  private queue: Promise<void> = Promise.resolve();
  private readonly timers = new Map<number, NodeJS.Timeout>();
  private readonly activeRuns = new Set<number>();

  constructor(
    private readonly repository: SqliteRepository,
    private readonly validator: PathValidator,
    private readonly config: AppConfig,
  ) {}

  async scheduleScan(libraryId: number, delayMs: number): Promise<number> {
    const library = this.repository.getLibrary(libraryId);
    if (!library) throw new Error(`Library ${libraryId} not found`);
    const existingTimer = this.timers.get(libraryId);
    const latest = this.repository.getLatestScanRun(libraryId);
    if (latest && (latest.status === 'scheduled' || latest.status === 'running')) {
      if (latest.status === 'running') {
        if (!this.activeRuns.has(latest.id)) {
          this.enqueue(libraryId, latest.id);
        }
        return latest.id;
      }
      if (latest.status === 'scheduled') {
        if (existingTimer) return latest.id;
        if (this.activeRuns.has(latest.id)) return latest.id;
        const timer = setTimeout(() => {
          this.timers.delete(libraryId);
          this.enqueue(libraryId, latest.id);
        }, delayMs);
        this.timers.set(libraryId, timer);
        return latest.id;
      }
    }
    if (existingTimer) clearTimeout(existingTimer);
    const run = this.repository.createScanRun(libraryId, 'scheduled');
    const timer = setTimeout(() => {
      this.timers.delete(libraryId);
      this.enqueue(libraryId, run.id);
    }, delayMs);
    this.timers.set(libraryId, timer);
    return run.id;
  }

  async scanLibrary(libraryId: number): Promise<void> {
    const library = this.repository.getLibrary(libraryId);
    if (!library) throw new Error(`Library ${libraryId} not found`);
    const run = this.repository.createScanRun(libraryId, 'running');
    await this.enqueue(libraryId, run.id);
  }

  private enqueue(libraryId: number, runId: number): Promise<void> {
    if (this.activeRuns.has(runId)) return Promise.resolve();
    this.activeRuns.add(runId);
    const execution = this.queue
      .then(() => this.run(libraryId, runId))
      .finally(() => this.activeRuns.delete(runId));
    this.queue = execution.catch(() => undefined);
    return execution;
  }

  private async run(libraryId: number, runId: number): Promise<void> {
    const scanRun = this.repository.getScanRun(runId);
    if (!scanRun) {
      throw new Error(`Scan run ${runId} not found`);
    }
    this.repository.markScanRunRunning(runId);
    const startedAt = Date.now() - scanRun.elapsedMs;
    let resumeProcessed = scanRun.processed;
    let indexed = scanRun.indexed;
    const library = this.repository.getLibrary(libraryId);
    if (!library) {
      this.repository.finishScanRun(runId, 'failed', 0, 0, 'Library no longer exists', 0, 0);
      return;
    }
    const seenMedia = new Set<string>();
    const seenDirectories = new Set<string>();
    const errors: string[] = [];
    const tasks: MediaTask[] = [];
    let emaRatePerSec = 0;
    try {
      if (resumeProcessed === 0) {
        this.repository.updateScanProgress(runId, 0, 0, 0, null, 'enumerating', 0);
      }
      for (const configuredPath of library.paths) {
        const validated = await this.validator.validateLibraryPath(configuredPath);
        seenDirectories.add(validated);
        this.repository.upsertDirectory(libraryId, validated, basename(validated) || validated);
        await this.discoverDirectory(
          libraryId,
          validated,
          seenMedia,
          seenDirectories,
          errors,
          0,
          tasks,
          runId,
          startedAt,
        );
      }
      const found = tasks.length;
      resumeProcessed = Math.min(resumeProcessed, found);
      this.repository.updateScanProgress(
        runId,
        resumeProcessed,
        found,
        Date.now() - startedAt,
        scanRun.etaMs,
        'scanning',
        scanRun.ratePerSec,
      );
      for (let index = resumeProcessed; index < tasks.length; index += 1) {
        const task = tasks[index];
        if (!task) continue;
        try {
          const result = await this.indexFile(libraryId, task.internalPath, task.type);
          if (result.error) errors.push(`${task.internalPath}: ${result.error}`);
          if (result.indexed) indexed += 1;
        } catch (error) {
          errors.push(`${task.internalPath}: ${error instanceof Error ? error.message : String(error)}`);
        }
        const processed = index + 1;
        const elapsedMs = Date.now() - startedAt;
        const instantRatePerSec = elapsedMs > 0 ? processed * 1000 / elapsedMs : 0;
        emaRatePerSec = emaRatePerSec === 0
          ? instantRatePerSec
          : emaRatePerSec * 0.7 + instantRatePerSec * 0.3;
        const etaMs = calculateScanEta(processed, found, elapsedMs, emaRatePerSec);
        this.repository.updateScanProgress(
          runId,
          processed,
          found,
          elapsedMs,
          etaMs,
          'scanning',
          emaRatePerSec,
        );
      }
      this.repository.deleteStaleMedia(libraryId, seenMedia);
      this.repository.deleteStaleDirectories(libraryId, seenDirectories);
      const error = errors.length > 0 ? errors.slice(0, 20).join('\n') : null;
      this.repository.finishScanRun(
        runId,
        error ? 'completed_with_errors' : 'completed',
        found,
        indexed,
        error,
        Date.now() - startedAt,
        emaRatePerSec,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.repository.finishScanRun(
        runId,
        'failed',
        tasks.length,
        indexed,
        message,
        Date.now() - startedAt,
        emaRatePerSec,
      );
      throw error;
    }
  }

  private async discoverDirectory(
    libraryId: number,
    internalPath: string,
    seenMedia: Set<string>,
    seenDirectories: Set<string>,
    errors: string[],
    depth: number,
    tasks: MediaTask[],
    runId: number,
    startedAt: number,
  ): Promise<void> {
    if (depth > this.config.maxScanDepth) {
      errors.push(`Maximum depth exceeded at ${internalPath}`);
      return;
    }
    const fullPath = await this.validator.resolveInternalPath(internalPath);
    let entries: Dirent[];
    try {
      entries = await readdir(fullPath, { withFileTypes: true });
    } catch (error) {
      errors.push(`${internalPath}: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const childInternal = posix.join(internalPath, entry.name);
      if (entry.isDirectory()) {
        try {
          const childReal = await this.validator.resolveInternalPath(childInternal);
          const childInfo = await stat(childReal);
          if (!childInfo.isDirectory()) continue;
          seenDirectories.add(childInternal);
          this.repository.upsertDirectory(libraryId, childInternal, entry.name);
          await this.discoverDirectory(
            libraryId,
            childInternal,
            seenMedia,
            seenDirectories,
            errors,
            depth + 1,
            tasks,
            runId,
            startedAt,
          );
        } catch (error) {
          errors.push(`${childInternal}: ${error instanceof Error ? error.message : String(error)}`);
        }
      } else if (entry.isFile()) {
        const type = mediaTypeForPath(childInternal);
        if (!type) continue;
        seenMedia.add(childInternal);
        tasks.push({ internalPath: childInternal, type });
        if (tasks.length % 25 === 0) {
          this.repository.updateScanProgress(
            runId,
            0,
            tasks.length,
            Date.now() - startedAt,
            null,
            'enumerating',
            0,
          );
        }
      }
    }
  }

  private async indexFile(
    libraryId: number,
    internalPath: string,
    type: 'photo' | 'video',
  ): Promise<{ indexed: boolean; error: string | null }> {
    const fullPath = await this.validator.resolveInternalPath(internalPath);
    const info = await stat(fullPath);
    const existing = this.repository.getMediaByPath(libraryId, internalPath);
    const unchanged = existing !== null
      && existing.mtimeMs === info.mtimeMs
      && existing.size === info.size;
    if (unchanged) {
      return { indexed: false, error: null };
    }
    const hash = unchanged ? existing.hash : await hashFile(fullPath);
    const exif = type === 'photo' ? await readExif(fullPath) : null;
    const dimensions = type === 'photo' ? await readDimensions(fullPath) : { width: null, height: null };
    const upsert: MediaUpsert = {
      libraryId,
      path: internalPath,
      type,
      mime: mimeForPath(internalPath),
      size: info.size,
      mtimeMs: info.mtimeMs,
      hash,
      exifAt: exif?.at ?? existing?.exifAt ?? null,
      width: dimensions.width ?? existing?.width ?? null,
      height: dimensions.height ?? existing?.height ?? null,
      thumbPath: null,
      error: null,
    };
    this.repository.upsertMedia(upsert);
    return { indexed: true, error: null };
  }
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(path);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

async function readExif(path: string): Promise<{ at: string | null }> {
  try {
    const parsed = await exifr.parse(path, { tiff: true, exif: true, gps: false });
    const value = parsed?.DateTimeOriginal ?? parsed?.CreateDate ?? parsed?.ModifyDate;
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      return { at: value.toISOString() };
    }
    return { at: null };
  } catch {
    return { at: null };
  }
}

async function readDimensions(path: string): Promise<{ width: number | null; height: number | null }> {
  try {
    const metadata = await sharp(path).metadata();
    return { width: metadata.width ?? null, height: metadata.height ?? null };
  } catch {
    return { width: null, height: null };
  }
}
