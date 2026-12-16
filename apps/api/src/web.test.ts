import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { connect } from './db.js';
import { buildServer } from './server.js';
import { rewriteForWeb } from './web.js';

const dist = mkdtempSync(join(tmpdir(), 'wd-web-'));
writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Warrant Desk</title>');
mkdirSync(join(dist, 'assets'));
writeFileSync(join(dist, 'assets', 'app-1.js'), 'console.log(1)');
writeFileSync(join(dist, 'assets', 'acvm.wasm'), Buffer.from([0, 97, 115, 109]));

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const db = connect(url);
const cfg = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: 'https://app.warrantdesk.test', WEB_DIST: dist, INDEXER_ENABLED: 'false' });
const app = await buildServer({ db, cfg, mailer: { configured: false, send: async () => {} } });
afterAll(async () => {
  await app.close();
  await db.end();
});

describe('one origin for the app and the API', () => {
  it('routes /api to the API and the rest to the app', () => {
    expect(rewriteForWeb('/api/public/log?limit=3')).toBe('/public/log?limit=3');
    expect(rewriteForWeb('/public/log')).toBe('/__web/public/log');
  });

  it('serves the API under /api', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/health' });
    expect(r.statusCode).toBe(200);
    expect(r.json().network).toBe('testnet');
  });

  it('serves the app for client routes, including ones the API also has', async () => {
    for (const path of ['/', '/public/log', '/org/3f1c/warrants/2']) {
      const r = await app.inject({ method: 'GET', url: path });
      expect(r.statusCode, path).toBe(200);
      expect(r.headers['content-type']).toContain('text/html');
      expect(r.headers['cache-control']).toBe('no-cache');
    }
  });

  it('serves assets with long caching and the right types', async () => {
    const js = await app.inject({ method: 'GET', url: '/assets/app-1.js' });
    expect(js.headers['content-type']).toContain('text/javascript');
    expect(js.headers['cache-control']).toContain('immutable');
    const wasm = await app.inject({ method: 'GET', url: '/assets/acvm.wasm' });
    expect(wasm.headers['content-type']).toBe('application/wasm');
    expect((await app.inject({ method: 'GET', url: '/assets/missing.js' })).statusCode).toBe(404);
  });

  it('never serves files outside the app', async () => {
    for (const path of ['/../package.json', '/%2e%2e/package.json', '/assets/..%2f..%2fpackage.json']) {
      const r = await app.inject({ method: 'GET', url: path });
      expect(r.body, path).not.toContain('"name"');
    }
  });
});
