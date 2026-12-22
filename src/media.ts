import { posix, relative, resolve, sep } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import type { MediaType } from './types.js';

export class PathValidationError extends Error {
  constructor(
    readonly statusCode: 400 | 404,
    message: string,
  ) {
    super(message);
  }
}

export interface PathValidator {
  normalizeInternalPath(value: string): string;
  validateLibraryPath(value: string): Promise<string>;
  resolveInternalPath(value: string): Promise<string>;
  realRoot: string;
}

export class RootPathValidator implements PathValidator {
  readonly realRoot: string;
  private readonly configuredRoot: string;

  constructor(root: string, realRoot: string) {
    this.configuredRoot = posix.normalize(root);
    this.realRoot = realRoot;
  }

  normalizeInternalPath(value: string): string {
    const trimmed = value.trim();
    if (!trimmed) {
      throw new PathValidationError(400, 'Media path cannot be empty');
    }
    const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    const rawSegments = withLeadingSlash.split('/');
    if (rawSegments.includes('..') || rawSegments.includes('.')) {
      throw new PathValidationError(400, 'Path traversal is not allowed');
    }
    let normalized = posix.normalize(withLeadingSlash);
    const configuredPrefix = this.configuredRoot === '/' ? '/' : `${this.configuredRoot}/`;
    while (normalized === this.configuredRoot || normalized.startsWith(configuredPrefix)) {
      normalized = normalized.slice(this.configuredRoot.length) || '/';
    }
    const rootBase = posix.basename(this.configuredRoot);
    if (rootBase !== '/' && (normalized === `/${rootBase}` || normalized.startsWith(`/${rootBase}/`))) {
      normalized = normalized.slice(rootBase.length + 1) || '/';
    }
    if (normalized !== '/' && normalized.endsWith('/')) {
      return normalized.slice(0, -1);
    }
    return normalized;
  }

  async validateLibraryPath(value: string): Promise<string> {
    const normalized = this.normalizeInternalPath(value);
    const resolved = await this.resolveInternalPath(normalized);
    let info;
    try {
      info = await stat(resolved);
    } catch (error) {
      throw pathStatError(normalized, error);
    }
    if (!info.isDirectory()) {
      throw new PathValidationError(400, `Library path is not a directory: ${normalized}`);
    }
    return normalized;
  }

  async resolveInternalPath(value: string): Promise<string> {
    const normalized = this.normalizeInternalPath(value);
    const fullPath = resolve(this.realRoot, `.${normalized}`);
    let realPath;
    try {
      realPath = await realpath(fullPath);
    } catch (error) {
      throw pathStatError(normalized, error);
    }
    if (!this.isInside(realPath)) {
      throw new PathValidationError(400, `Path escapes media root: ${normalized}`);
    }

    return realPath;
  }

  private isInside(realPath: string): boolean {
    const rel = relative(this.realRoot, realPath);
    return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..');
  }
}

function pathStatError(normalized: string, error: unknown): PathValidationError {
  if (error instanceof Error && 'code' in error) {
    if (error.code === 'ENOENT') {
      return new PathValidationError(404, `Media path not found: ${normalized}`);
    }
    if (error.code === 'EACCES' || error.code === 'EPERM') {
      return new PathValidationError(400, `Media path is not accessible: ${normalized}`);
    }
  }
  return new PathValidationError(400, `Cannot resolve media path: ${normalized}`);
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
