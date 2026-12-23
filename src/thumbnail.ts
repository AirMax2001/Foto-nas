import { mkdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import sharp from 'sharp';
import type { MediaType } from './types.js';

export interface ThumbnailGenerator {
  generate(id: number, sourcePath: string, type: MediaType): Promise<string>;
  exists(id: number): Promise<boolean>;
  getPath(id: number): string;
  delete(id: number): Promise<void>;
}

export class SharpThumbnailGenerator implements ThumbnailGenerator {
  private generationQueue: Promise<void> = Promise.resolve();

  constructor(private readonly cacheDir: string) {}

  async generate(id: number, sourcePath: string, type: MediaType): Promise<string> {
    const generation = this.generationQueue.then(() =>
      this.generateInternal(id, sourcePath, type),
    );
    this.generationQueue = generation.then(
      () => undefined,
      () => undefined,
    );
    return generation;
  }

  private async generateInternal(id: number, sourcePath: string, type: MediaType): Promise<string> {
    await mkdir(this.cacheDir, { recursive: true });
    const finalPath = this.getPath(id);
    const tempPath = join(this.cacheDir, `.thumb-${id}-${process.pid}-${Date.now()}.tmp`);
    try {
      if (type === 'photo') {
        await sharp(sourcePath)
          .rotate()
          .resize({ width: 240, height: 240, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 48 })
          .toFile(tempPath);
      } else {
        const frame = await extractVideoFrame(sourcePath);
        await sharp(frame)
          .rotate()
          .resize({ width: 240, height: 240, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 48 })
          .toFile(tempPath);
      }
      await rename(tempPath, finalPath);
      return finalPath;
    } catch (error) {
      await removeIfPresent(tempPath);
      throw new ThumbnailGenerationError(sourcePath, type, error);
    }
  }

  async exists(id: number): Promise<boolean> {
    try {
      const info = await stat(this.getPath(id));
      if (!info.isFile()) return false;
      const metadata = await sharp(this.getPath(id)).metadata();
      return metadata.format === 'webp';
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') return false;
      if (isNodeError(error) && (error.code === 'EACCES' || error.code === 'EPERM')) throw error;
      if (error instanceof Error) return false;
      throw error;
    }

  }

  getPath(id: number): string {
    return join(this.cacheDir, `${id}-v2.webp`);
  }

  async delete(id: number): Promise<void> {
    await removeIfPresent(this.getPath(id));
  }

}

class NoVideoFrameError extends Error {}

export class ThumbnailGenerationError extends Error {
  constructor(sourcePath: string, type: MediaType, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Thumbnail generation failed (${type}) for ${sourcePath}: ${detail}`, { cause });
  }
}

async function extractVideoFrame(sourcePath: string): Promise<Buffer> {
  try {
    return await extractVideoFrameAt(sourcePath, 1);
  } catch (error) {
    if (error instanceof NoVideoFrameError) {
      return extractVideoFrameAt(sourcePath, 0);
    }
    throw error;
  }
}

async function extractVideoFrameAt(sourcePath: string, seekSeconds: number): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('ffmpeg', [
      '-nostdin',
      '-loglevel', 'error',
      '-ss', String(seekSeconds),
      '-i', sourcePath,
      '-frames:v', '1',
      '-vf', 'scale=min(480,iw):-2',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      '-',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg failed (${code}): ${stderr.slice(-500)}`));
        return;
      }
      if (chunks.length === 0) {
        reject(new NoVideoFrameError(`ffmpeg produced no frame at ${seekSeconds}s`));
        return;
      }

      resolvePromise(Buffer.concat(chunks));
    });
  });
}

async function removeIfPresent(path: string): Promise<void> {
  try {
    await stat(path);
    await import('node:fs/promises').then(({ unlink }) => unlink(path));
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error;
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}
