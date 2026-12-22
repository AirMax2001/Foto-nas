import { posix, relative, resolve, sep } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import type { MediaType } from './types.js';

export interface PathValidator {
  normalizeInternalPath(value: string): string;
  validateLibraryPath(value: string): Promise<string>;
  resolveInternalPath(value: string): Promise<string>;
  realRoot: string;
}

export class RootPathValidator implements PathValidator {
  readonly realRoot: string;

  constructor(root: string, realRoot: string) {
    this.realRoot = realRoot;
  }

  normalizeInternalPath(value: string): string {
    if (!value.startsWith('/')) {
      throw new Error('Internal path must start with /');
    }
    const rawSegments = value.split('/');
    if (rawSegments.includes('..') || rawSegments.includes('.')) {
      throw new Error('Path traversal is not allowed');
    }
    const normalized = posix.normalize(value);
    if (normalized !== '/' && normalized.endsWith('/')) {
      return normalized.slice(0, -1);
    }
    return normalized;
  }

  async validateLibraryPath(value: string): Promise<string> {
    const normalized = this.normalizeInternalPath(value);
    const resolved = await this.resolveInternalPath(normalized);
    const info = await stat(resolved);
    if (!info.isDirectory()) {
      throw new Error(`Library path is not a directory: ${normalized}`);
    }
    return normalized;
  }

  async resolveInternalPath(value: string): Promise<string> {
    const normalized = this.normalizeInternalPath(value);
    const fullPath = resolve(this.realRoot, `.${normalized}`);
    const realPath = await realpath(fullPath);
    if (!this.isInside(realPath)) {
      throw new Error(`Path escapes NAS root: ${normalized}`);
    }
    return realPath;
  }

  private isInside(realPath: string): boolean {
    const rel = relative(this.realRoot, realPath);
    return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..');
  }
}

export async function createRootPathValidator(root: string): Promise<RootPathValidator> {
  const realRoot = await realpath(root);
  const info = await stat(realRoot);
  if (!info.isDirectory()) {
    throw new Error(`NAS_ROOT is not a directory: ${root}`);
  }
  return new RootPathValidator(root, realRoot);
}

export function mediaTypeForPath(path: string): MediaType | null {
  const ext = posix.extname(path).toLowerCase();
  if (PHOTO_EXTENSIONS.has(ext)) return 'photo';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  return null;
}

export function mimeForPath(path: string): string {
  const ext = posix.extname(path).toLowerCase();
  const mime = MIME_TYPES[ext];
  return mime ?? 'application/octet-stream';
}

const PHOTO_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.heic', '.heif', '.avif',
]);

const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi',
]);

const MIME_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
};
