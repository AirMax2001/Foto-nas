import { createHash } from 'node:crypto';
import { createReadStream, Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { posix, basename } from 'node:path';
import exifr from 'exifr';
import sharp from 'sharp';
import type { AppConfig } from './config.js';
import type { SqliteRepository } from './db.js';
import { mediaTypeForPath, mimeForPath, type PathValidator } from './media.js';
import type { ThumbnailGenerator } from './thumbnail.js';
import type { MediaItem, MediaUpsert } from './types.js';

export interface Scanner {
  scheduleScan(libraryId: number, delayMs: number): Promise<void>;
  scanLibrary(libraryId: number): Promise<void>;
}

export class IncrementalScanner implements Scanner {
  private queue: Promise<void> = Promise.resolve();
  private readonly timers = new Map<number, NodeJS.Timeout>();

  constructor(
    private readonly repository: SqliteRepository,
    private readonly validator: PathValidator,
    private readonly thumbnails: ThumbnailGenerator,
    private readonly config: AppConfig,
  ) {}

  async scheduleScan(libraryId: number, delayMs: number): Promise<void> {
    const library = this.repository.getLibrary(libraryId);
    if (!library) throw new Error(`Library ${libraryId} not found`);
    const existingTimer = this.timers.get(libraryId);
    if (existingTimer) clearTimeout(existingTimer);
    const run = this.repository.createScanRun(libraryId, 'scheduled');
    const timer = setTimeout(() => {
      this.timers.delete(libraryId);
      this.enqueue(libraryId, run.id);
    }, delayMs);
    this.timers.set(libraryId, timer);
  }

  async scanLibrary(libraryId: number): Promise<void> {
    const library = this.repository.getLibrary(libraryId);
    if (!library) throw new Error(`Library ${libraryId} not found`);
    const run = this.repository.createScanRun(libraryId, 'running');
    await this.enqueue(libraryId, run.id);
  }

  private enqueue(libraryId: number, runId: number): Promise<void> {
    const execution = this.queue.then(() => this.run(libraryId, runId));
    this.queue = execution.catch(() => undefined);
    return execution;
  }

  private async run(libraryId: number, runId: number): Promise<void> {
    this.repository.markScanRunRunning(runId);
    const library = this.repository.getLibrary(libraryId);
    if (!library) {
      this.repository.updateScanRun(runId, 'failed', 0, 0, 'Library no longer exists');
      return;
    }
    const seenMedia = new Set<string>();
    const seenDirectories = new Set<string>();
    const errors: string[] = [];
    let found = 0;
    let indexed = 0;
    try {
      for (const configuredPath of library.paths) {
        const validated = await this.validator.validateLibraryPath(configuredPath);
        seenDirectories.add(validated);
        this.repository.upsertDirectory(libraryId, validated, basename(validated) || validated);
        const result = await this.scanDirectory(
          libraryId,
          validated,
          seenMedia,
          seenDirectories,
          errors,
          0,
        );
        found += result.found;
        indexed += result.indexed;
      }
      this.repository.deleteStaleMedia(libraryId, seenMedia);
      this.repository.deleteStaleDirectories(libraryId, seenDirectories);
      const error = errors.length > 0 ? errors.slice(0, 20).join('\n') : null;
      this.repository.updateScanRun(
        runId,
        error ? 'completed_with_errors' : 'completed',
        found,
        indexed,
        error,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.repository.updateScanRun(runId, 'failed', found, indexed, message);
      throw error;
    }
  }

  private async scanDirectory(
    libraryId: number,
    internalPath: string,
    seenMedia: Set<string>,
    seenDirectories: Set<string>,
    errors: string[],
    depth: number,
  ): Promise<{ found: number; indexed: number }> {
    if (depth > this.config.maxScanDepth) {
      errors.push(`Maximum depth exceeded at ${internalPath}`);
      return { found: 0, indexed: 0 };
    }
    const fullPath = await this.validator.resolveInternalPath(internalPath);
    let entries: Dirent[];
    try {
      entries = await readdir(fullPath, { withFileTypes: true });
    } catch (error) {
      errors.push(`${internalPath}: ${error instanceof Error ? error.message : String(error)}`);
      return { found: 0, indexed: 0 };
    }
    let found = 0;
    let indexed = 0;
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
          const childResult = await this.scanDirectory(
            libraryId,
            childInternal,
            seenMedia,
            seenDirectories,
            errors,
            depth + 1,
          );
          found += childResult.found;
          indexed += childResult.indexed;
        } catch (error) {
          errors.push(`${childInternal}: ${error instanceof Error ? error.message : String(error)}`);
        }
      } else if (entry.isFile()) {
        const type = mediaTypeForPath(childInternal);
        if (!type) continue;
        found += 1;
        try {
          seenMedia.add(childInternal);
          const result = await this.indexFile(libraryId, childInternal, type);
          if (result.error) errors.push(`${childInternal}: ${result.error}`);
          if (result.indexed) indexed += 1;
        } catch (error) {
          errors.push(`${childInternal}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    return { found, indexed };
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
    if (unchanged && existing.thumbPath && await this.thumbnails.exists(existing.id)) {
      return { indexed: false, error: null };
    }
    const hash = unchanged ? existing.hash : await hashFile(fullPath);
    const exif = type === 'photo' ? await readExif(fullPath) : null;
    const dimensions = type === 'photo' ? await readDimensions(fullPath) : { width: null, height: null };
    let thumbPath: string | null = existing?.thumbPath ?? null;
    let error: string | null = null;
    if (!thumbPath || !await this.thumbnails.exists(existing?.id ?? -1)) {
      const provisional = existing ?? await this.repository.upsertMedia({
        libraryId,
        path: internalPath,
        type,
        mime: mimeForPath(internalPath),
        size: info.size,
        mtimeMs: info.mtimeMs,
        hash,
        exifAt: exif?.at ?? null,
        width: dimensions.width,
        height: dimensions.height,
        thumbPath: null,
        error: null,
      });
      try {
        thumbPath = await this.thumbnails.generate(provisional.id, fullPath, type);
      } catch (thumbnailError) {
        error = thumbnailError instanceof Error ? thumbnailError.message : String(thumbnailError);
        thumbPath = null;
      }
    }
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
      thumbPath,
      error,
    };
    this.repository.upsertMedia(upsert);
    return { indexed: true, error };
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
