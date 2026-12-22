import { zod } from './zod.js';
import { join } from 'node:path';

const envSchema = zod.object({
  PORT: zod.coerce.number().int().min(1).max(65535).default(3000),
  HOST: zod.string().min(1).default('0.0.0.0'),
  NAS_ROOT: zod.string().min(1).default('/nas'),
  MEDIA_ROOT: zod.string().min(1).optional(),
  DATA_DIR: zod.string().min(1).default('/data'),
  DB_PATH: zod.string().min(1).optional(),
  CACHE_DIR: zod.string().min(1).default('/cache'),
  SCAN_DEBOUNCE_MS: zod.coerce.number().int().min(0).max(60000).default(1500),
  WORKER_CONCURRENCY: zod.coerce.number().int().min(1).max(1).default(1),
  MAX_SCAN_DEPTH: zod.coerce.number().int().min(1).max(64).default(32),
});

export interface AppConfig {
  port: number;
  host: string;
  nasRoot: string;
  mediaRoot: string;
  dataDir: string;
  dbPath: string;
  cacheDir: string;
  scanDebounceMs: number;
  workerConcurrency: number;
  maxScanDepth: number;
}

export function parseConfig(input: Record<string, string | undefined>): AppConfig {
  const parsed = envSchema.parse(input);
  return {
    port: parsed.PORT,
    host: parsed.HOST,
    nasRoot: parsed.NAS_ROOT,
    mediaRoot: parsed.MEDIA_ROOT ?? parsed.NAS_ROOT,
    dataDir: parsed.DATA_DIR,
    dbPath: parsed.DB_PATH ?? join(parsed.DATA_DIR, 'foto-nas.sqlite'),
    cacheDir: parsed.CACHE_DIR,
    scanDebounceMs: parsed.SCAN_DEBOUNCE_MS,
    workerConcurrency: parsed.WORKER_CONCURRENCY,
    maxScanDepth: parsed.MAX_SCAN_DEPTH,
  };
}
