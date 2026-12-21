/**
 * Your product's server, in miniature. It receives Warrant Desk's signed
 * webhooks, checks each signature, and keeps the last fifty so the page can
 * show them. It also shows the server API: GET /accounts lists the app's
 * accounts with the secret key.
 *
 *   WD_WEBHOOK_SECRET=whsec_… WD_SECRET_KEY=sk_test_… pnpm server
 *
 * Point a webhook endpoint at http://localhost:5198/webhooks when Warrant
 * Desk runs on your machine. The hosted service only delivers to public
 * https addresses, so expose this port with a tunnel for that.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { WarrantDeskServer, WebhookSignatureError, verifyWebhook, type WarrantDeskEvent } from '@warrant-desk/server';

// Reads .env next to this file, without overriding the environment.
try {
  for (const line of readFileSync(new URL('.env', import.meta.url), 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"|"$/g, '');
  }
} catch {
  // no .env
}

const port = Number(process.env.SERVER_PORT ?? 5198);
const secret = process.env.WD_WEBHOOK_SECRET ?? '';
const wd = process.env.WD_SECRET_KEY ? new WarrantDeskServer({ secretKey: process.env.WD_SECRET_KEY, apiUrl: process.env.WD_API_URL }) : null;
const received: WarrantDeskEvent[] = [];
const seen = new Set<string>();

const body = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 1_000_000) req.destroy(new Error('too large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};

createServer(async (req, res) => {
  try {
    if (req.method === 'POST' && req.url === '/webhooks') {
      if (!secret) return json(res, 500, { error: 'set WD_WEBHOOK_SECRET' });
      // Verify against the raw bytes, before any JSON parsing.
      const raw = await body(req);
      let event: WarrantDeskEvent;
      try {
        event = verifyWebhook(raw, req.headers['wd-signature'], secret);
      } catch (err) {
        if (err instanceof WebhookSignatureError) return json(res, 400, { error: err.message });
        throw err;
      }
      // Deliveries can repeat: handle each event id once.
      if (!seen.has(event.id)) {
        seen.add(event.id);
        received.unshift(event);
        received.length = Math.min(received.length, 50);
        console.log(`${event.type} ${event.id}`, event.data);
        // Your product reacts here: e.g. on account.blocked or warrant.filed,
        // tell the person (Warrant Desk notices are required reading).
      }
      return json(res, 200, { received: true });
    }
    if (req.method === 'GET' && req.url === '/received') return json(res, 200, { events: received });
    if (req.method === 'GET' && req.url === '/accounts') {
      if (!wd) return json(res, 500, { error: 'set WD_SECRET_KEY' });
      return json(res, 200, { accounts: await wd.accounts.list({ limit: 20 }) });
    }
    json(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(err);
    json(res, 500, { error: 'server error' });
  }
}).listen(port, () => {
  console.log(`Example server on http://localhost:${port} (webhooks at /webhooks)`);
  if (!secret) console.log('WD_WEBHOOK_SECRET is not set: webhooks will be refused.');
});
