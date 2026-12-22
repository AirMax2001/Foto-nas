import test from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.js';

test('parseConfig applies safe defaults', () => {
  const config = parseConfig({});
  assert.equal(config.port, 3000);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.nasRoot, '/nas');
  assert.equal(config.mediaRoot, '/nas');
  assert.equal(config.dbPath, '/data/foto-nas.sqlite');
  assert.equal(config.workerConcurrency, 1);
});

test('parseConfig supports MEDIA_ROOT and DB_PATH', () => {
  const config = parseConfig({
    MEDIA_ROOT: '/nas/media',
    DB_PATH: '/data/gallery.db',
  });
  assert.equal(config.mediaRoot, '/nas/media');
  assert.equal(config.dbPath, '/data/gallery.db');
});

test('parseConfig rejects invalid concurrency', () => {
  assert.throws(() => parseConfig({ WORKER_CONCURRENCY: '2' }));
});
