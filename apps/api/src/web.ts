/**
 * Serves the built web app from the API's own origin: passkeys bind to one
 * origin, and the session cookie stays first-party. The API answers under
 * `/api`; every other GET is a file of the app, or the app's index.html so
 * that client-side routes load directly.
 */
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

export const WEB_PREFIX = '/__web';

/** Fastify `rewriteUrl`: `/api/x` → `/x`; anything else → the web app. */
export function rewriteForWeb(url = '/'): string {
  if (url === '/api' || url.startsWith('/api/') || url.startsWith('/api?')) return url.slice(4) || '/';
  return `${WEB_PREFIX}${url}`;
}

export function serveWeb(app: FastifyInstance, dist: string) {
  const root = normalize(dist);
  const file = async (path: string) => {
    const full = normalize(join(root, path));
    if (full !== root && !full.startsWith(root + sep)) return undefined;
    const s = await stat(full).catch(() => undefined);
    return s?.isFile() ? full : undefined;
  };
  app.get(`${WEB_PREFIX}/*`, async (req, reply) => {
    const path = decodeURIComponent((req.params as { '*': string })['*'].split('?')[0]);
    const found = (await file(path)) ?? (extname(path) ? undefined : join(root, 'index.html'));
    if (!found) return reply.code(404).type('text/plain').send('not found');
    const isIndex = found.endsWith('index.html');
    reply
      .type(TYPES[extname(found)] ?? 'application/octet-stream')
      .header('cache-control', isIndex ? 'no-cache' : path.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600')
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'same-origin');
    if (isIndex) reply.header('x-frame-options', 'DENY');
    return reply.send(await readFile(found));
  });
  app.get(WEB_PREFIX, async (_req, reply) => reply.redirect('/'));
}
