import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerRoutes, type RouteDependencies } from '../src/routes.js';

test('scan accepts empty JSON body and {}', async () => {
  const app = Fastify();
  const deps = {
    db: { ping() {} },
    repository: {
      getLibrary(id: number) {
        return id === 1 ? { id: 1 } : null;
      },
    },
    scanner: {
      async scheduleScan() {},
    },
    validator: {},
    thumbnails: {},
    config: { scanDebounceMs: 0 },
  } as unknown as RouteDependencies;
  registerRoutes(app, deps);

  try {
    const empty = await app.inject({
      method: 'POST',
      url: '/api/libraries/1/scan',
      headers: { 'content-type': 'application/json' },
      payload: '',
    });
    assert.equal(empty.statusCode, 202);

    const object = await app.inject({
      method: 'POST',
      url: '/api/libraries/1/scan',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    assert.equal(object.statusCode, 202);

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/libraries/1/scan',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    });
    assert.equal(invalid.statusCode, 400);
  } finally {
    await app.close();
  }
});
