import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { zod } from './zod.js';
import type { AppConfig } from './config.js';
import type { SqliteDatabase, SqliteRepository } from './db.js';
import { PathValidationError, type PathValidator } from './media.js';
import type { Scanner } from './scanner.js';
import type { ThumbnailGenerator } from './thumbnail.js';

export interface RouteDependencies {
  db: SqliteDatabase;
  repository: SqliteRepository;
  scanner: Scanner;
  validator: PathValidator;
  thumbnails: ThumbnailGenerator;
  config: AppConfig;
}

const librarySchema = zod.object({
  name: zod.string().trim().min(1).max(100),
  paths: zod.array(zod.string().min(1)).min(1).max(20),
});

export function registerRoutes(app: FastifyInstance, deps: RouteDependencies): void {
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    const text = body.toString();
    if (text.trim() === '') {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(text));
    } catch (error) {
      const parseError = new Error(
        error instanceof Error ? error.message : String(error),
      ) as Error & { code: string; statusCode: number };
      parseError.code = 'FST_ERR_CTP_INVALID_JSON_BODY';
      parseError.statusCode = 400;
      done(parseError);
    }
  });

  app.get('/healthz', async (_request, reply) => {
    deps.db.ping();
    return reply.send({ status: 'ok', db: 'ok', root: 'ok' });
  });

  app.get('/api/libraries', async () => deps.repository.listLibraries());

  app.post<{ Body: unknown }>('/api/libraries', async (request, reply) => {
    const input = librarySchema.parse(request.body);
    const paths = await validatePaths(deps.validator, input.paths);
    const library = deps.repository.createLibrary(input.name, paths);
    return reply.code(201).send(library);
  });

  app.put<{ Params: { id: string }; Body: unknown }>('/api/libraries/:id', async (request, reply) => {
    const id = parseId(request.params.id);
    if (!deps.repository.getLibrary(id)) throw new NotFoundError('Library not found');
    const input = librarySchema.parse(request.body);
    const paths = await validatePaths(deps.validator, input.paths);
    const library = deps.repository.updateLibrary(id, input.name, paths);
    return reply.send(library);
  });

  app.delete<{ Params: { id: string } }>('/api/libraries/:id', async (request, reply) => {
    const id = parseId(request.params.id);
    const library = deps.repository.getLibrary(id);
    if (!library) throw new NotFoundError('Library not found');
    const media = deps.repository.getMediaForLibrary(id);
    deps.repository.deleteLibrary(id);
    await Promise.all(media.map((item) => deps.thumbnails.delete(item.id)));
    return reply.send({ deleted: true });
  });

  app.post<{ Params: { id: string } }>('/api/libraries/:id/scan', async (request, reply) => {
    const id = parseId(request.params.id);
    const runId = await deps.scanner.scheduleScan(id, deps.config.scanDebounceMs);
    return reply.code(202).send({ scheduled: true, runId });
  });

  app.get<{ Params: { id: string } }>('/api/libraries/:id/scan/status', async (request) => {
    const id = parseId(request.params.id);
    if (!deps.repository.getLibrary(id)) throw new NotFoundError('Library not found');
    const run = deps.repository.getLatestScanRun(id);
    if (!run) throw new NotFoundError('No scan run found');
    return run;
  });

  app.get<{
    Params: { id: string };
    Querystring: { folder?: string; recursive?: string };
  }>('/api/libraries/:id/folders', async (request) => {
    const id = parseId(request.params.id);
    if (!deps.repository.getLibrary(id)) throw new NotFoundError('Library not found');
    const folder = request.query.folder
      ? deps.validator.normalizeInternalPath(request.query.folder)
      : null;
    const recursive = request.query.recursive !== 'false';
    return deps.repository.getDirectories(id, folder, recursive);
  });

  app.get<{
    Querystring: {
      libraryId?: string;
      folder?: string;
      recursive?: string;
    };
  }>('/api/folders', async (request) => {
    const libraryId = request.query.libraryId && request.query.libraryId !== 'all'
      ? parseId(request.query.libraryId)
      : null;
    if (libraryId !== null && !deps.repository.getLibrary(libraryId)) {
      throw new NotFoundError('Library not found');
    }
    const folder = request.query.folder
      ? deps.validator.normalizeInternalPath(request.query.folder)
      : null;
    const recursive = request.query.recursive !== 'false';
    return deps.repository.getDirectories(libraryId, folder, recursive);
  });

  app.get<{
    Querystring: {
      libraryId?: string;
      folder?: string;
      recursive?: string;
      offset?: string;
      limit?: string;
      type?: string;
      order?: string;
    };
  }>('/api/media', async (request) => {
    const libraryId = request.query.libraryId && request.query.libraryId !== 'all'
      ? parseId(request.query.libraryId)
      : null;
    if (libraryId !== null && !deps.repository.getLibrary(libraryId)) {
      throw new NotFoundError('Library not found');
    }
    const folder = request.query.folder
      ? deps.validator.normalizeInternalPath(request.query.folder)
      : null;
    const recursive = request.query.recursive !== 'false';
    const mediaType = parseMediaType(request.query.type);
    const mediaOrder = parseMediaOrder(request.query.order);
    const offset = parseNonNegative(request.query.offset ?? '0', 'offset');
    const limit = Math.min(parsePositive(request.query.limit ?? '80', 'limit'), 200);
    return deps.repository.listMedia(
      libraryId,
      folder,
      recursive,
      offset,
      limit,
      mediaType,
      mediaOrder,
    );
  });

  app.get<{ Params: { id: string } }>('/api/media/:id', async (request) => {
    const media = deps.repository.getMediaById(parseId(request.params.id));
    if (!media) throw new NotFoundError('Media not found');
    return media;
  });

  app.get<{ Params: { id: string } }>('/api/media/:id/thumbnail', async (request, reply) => {
    const media = deps.repository.getMediaById(parseId(request.params.id));
    if (!media) throw new NotFoundError('Media not found');
    const expectedPath = deps.thumbnails.getPath(media.id);
    let thumbPath = media.thumbPath === expectedPath ? media.thumbPath : null;
    let info;
    try {
      info = thumbPath ? await stat(thumbPath) : null;
    } catch (error) {
      if (!isNodeError(error) || error.code !== 'ENOENT') {
        app.log.error({ err: error, mediaId: media.id, path: media.path }, 'Thumbnail cache read failed');
      }
      info = null;
    }
    if (info?.isFile()) {
      try {
        if (!await deps.thumbnails.exists(media.id)) info = null;
      } catch (error) {
        app.log.error({ err: error, mediaId: media.id, path: media.path }, 'Thumbnail validation failed');
        info = null;
      }
    }
    if (!info?.isFile()) {
      try {
        const sourcePath = await deps.validator.resolveInternalPath(media.path);
        thumbPath = await deps.thumbnails.generate(media.id, sourcePath, media.type);
        deps.repository.updateMediaThumbnail(media.id, thumbPath, null);
        info = await stat(thumbPath);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        app.log.error({ err: error, mediaId: media.id, path: media.path }, 'Thumbnail generation failed');
        deps.repository.updateMediaThumbnail(media.id, null, message);
        return reply.code(404).send({ error: 'Thumbnail unavailable' });
      }
    }
    if (!info?.isFile()) {
      return reply.code(404).send({ error: 'Thumbnail unavailable' });
    }
    const etag = `"${Math.trunc(info.mtimeMs)}-${info.size}"`;
    reply.header('Content-Type', 'image/webp');
    reply.header('Cache-Control', 'public, max-age=86400, immutable');
    reply.header('ETag', etag);
    reply.header('Last-Modified', info.mtime.toUTCString());
    reply.header('Content-Length', info.size);
    if (request.headers['if-none-match'] === etag) {
      return reply.code(304).send();
    }
    return reply.send(createReadStream(thumbPath!));
  });

  app.get<{ Params: { id: string } }>('/api/media/:id/original', async (request, reply) => {
    const media = deps.repository.getMediaById(parseId(request.params.id));
    if (!media) throw new NotFoundError('Media not found');
    const fullPath = await deps.validator.resolveInternalPath(media.path);
    const info = await stat(fullPath);
    if (!info.isFile()) throw new NotFoundError('Original unavailable');
    reply.header('Content-Type', media.mime);
    reply.header('Content-Disposition', `inline; filename="${encodeURIComponent(media.path.split('/').pop() ?? 'media')}"`);
    reply.header('X-Content-Type-Options', 'nosniff');
    if (media.type === 'video') {
      return streamVideo(request, reply, fullPath, info.size);
    }
    reply.header('Content-Length', info.size);
    return reply.send(createReadStream(fullPath));
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof zod.ZodError) {
      return reply.code(400).send({ error: 'Invalid request', details: error.issues });
    }
    if (error instanceof HttpError) {
      return reply.code(error.statusCode).send({ error: error.message });
    }
    if (error instanceof PathValidationError) {
      return reply.code(error.statusCode).send({ error: error.message });
    }
    if (
      error instanceof Error
      && 'code' in error
      && typeof error.code === 'string'
      && error.code.startsWith('FST_ERR_CTP_')
    ) {
      return reply.code(400).send({ error: 'Invalid JSON body' });
    }
    if (error instanceof Error && 'code' in error && error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return reply.code(409).send({ error: 'A library with this name already exists' });
    }
    app.log.error(error);
    return reply.code(500).send({ error: 'Internal server error' });
  });
}

async function validatePaths(validator: PathValidator, values: string[]): Promise<string[]> {
  const unique = [...new Set(values)];
  const validated = await Promise.all(unique.map((value) => validator.validateLibraryPath(value)));
  return validated;
}

function parseId(value: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new BadRequestError('Invalid id');
  return id;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

function parseNonNegative(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new BadRequestError(`Invalid ${name}`);
  return parsed;
}

function parsePositive(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new BadRequestError(`Invalid ${name}`);
  return parsed;
}

function parseMediaType(value?: string): 'photo' | 'video' | null {
  if (!value || value === 'all') return null;
  if (value === 'photo' || value === 'video') return value;
  throw new BadRequestError('Invalid media type');
}

function parseMediaOrder(value?: string): 'date' | 'photos-first' | 'videos-first' {
  if (!value || value === 'date') return 'date';
  if (value === 'photos-first' || value === 'videos-first') return value;
  throw new BadRequestError('Invalid media order');
}

function streamVideo(
  request: FastifyRequest,
  reply: FastifyReply,
  fullPath: string,
  size: number,
): FastifyReply {
  reply.header('Accept-Ranges', 'bytes');
  const range = request.headers.range;
  if (!range) {
    reply.header('Content-Length', size);
    return reply.send(createReadStream(fullPath));
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match) return reply.code(416).header('Content-Range', `bytes */${size}`).send();
  const start = match[1] ? Number(match[1]) : 0;
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start > end || start >= size) {
    return reply.code(416).header('Content-Range', `bytes */${size}`).send();
  }
  reply.code(206);
  reply.header('Content-Range', `bytes ${start}-${end}/${size}`);
  reply.header('Content-Length', end - start + 1);
  return reply.send(createReadStream(fullPath, { start, end }));
}

class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

class BadRequestError extends HttpError {
  constructor(message: string) {
    super(400, message);
  }
}

class NotFoundError extends HttpError {
  constructor(message: string) {
    super(404, message);
  }
}
