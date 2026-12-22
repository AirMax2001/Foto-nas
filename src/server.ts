import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { parseConfig } from './config.js';
import { SqliteDatabase, SqliteRepository } from './db.js';
import { createRootPathValidator } from './media.js';
import { registerRoutes } from './routes.js';
import { IncrementalScanner } from './scanner.js';
import { SharpThumbnailGenerator } from './thumbnail.js';

export async function createServer() {
  const config = parseConfig(process.env);
  await mkdir(config.dataDir, { recursive: true });
  await mkdir(config.cacheDir, { recursive: true });
  const validator = await createRootPathValidator(config.mediaRoot);
  const db = await SqliteDatabase.create(config.dbPath);
  const repository = new SqliteRepository(db);
  const thumbnails = new SharpThumbnailGenerator(config.cacheDir);
  const scanner = new IncrementalScanner(repository, validator, thumbnails, config);
  const app = Fastify({ logger: true });
  const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../public');

  await app.register(fastifyStatic, { root: publicDir, wildcard: false });
  registerRoutes(app, { db, repository, scanner, validator, thumbnails, config });

  app.setNotFoundHandler((request, reply) => {
    if (request.method === 'GET' && request.headers.accept?.includes('text/html')) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({ error: 'Not found' });
  });

  app.addHook('onClose', async () => db.close());
  return { app, config };
}

async function main(): Promise<void> {
  const { app, config } = await createServer();
  await app.listen({ host: config.host, port: config.port });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
