/**
 * Routes of the developer platform.
 *
 *  - `/developer/…`: the console, for signed-in people on an app's team.
 *  - `/v1/client/…`: what the client SDK calls from a product's web pages,
 *    with the app's publishable key, from an origin the app allows.
 *  - `/v1/…`: what a product's server calls with a secret key.
 *  - `/operator/developer-apps…`: Warrant Desk staff, who can suspend an app.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { read } from '@warrant-desk/chain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { DevAccounts, DevApps, DevError, type KeyedApp, appRelay } from './developers.js';
import { DevEvents, EVENT_TYPES } from './devEvents.js';
import type { Faucet } from './faucet.js';
import type { Relayer } from './relayer.js';

export interface DevDeps {
  db: Db;
  cfg: Config;
  relayer: Relayer;
  faucet: Faucet;
  apps: DevApps;
  accounts: DevAccounts;
  events: DevEvents;
  requireUser: (req: FastifyRequest) => Promise<string>;
  requireOperator: (userId: string) => Promise<void>;
  audit: (actor: string | null, action: string, target: string | null, detail?: object) => Promise<unknown>;
}

const uuid = z.string().uuid();
const address = z.string().regex(/^C[A-Z2-7]{55}$/);
const b64url = z.string().regex(/^[A-Za-z0-9_-]+$/);
const scval = z.string().max(64_000).regex(/^[A-Za-z0-9+/=]+$/);
const call = z.object({
  contract: z.string().regex(/^C[A-Z2-7]{55}$/),
  fn: z.string().regex(/^[a-z_][a-z0-9_]{0,31}$/),
  args: z.array(scval).max(16),
});
const appName = z.string().trim().min(2).max(80);
const origins = z.array(z.string().max(200)).max(20);
const role = z.enum(['admin', 'viewer']);
const eventTypes = z.array(z.string()).max(40);
const page = z.object({ after: z.string().datetime().optional(), limit: z.coerce.number().int().min(1).max(100).default(25) });

export function developerRoutes(app: FastifyInstance, d: DevDeps) {
  const { db, cfg, apps, accounts, events, relayer, requireUser, audit } = d;

  /** Publishable keys arrive in a header; Bearer is also accepted. */
  const publishable = async (req: FastifyRequest): Promise<KeyedApp> => {
    const h = req.headers['x-wd-key'];
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const a = await apps.byKey(typeof h === 'string' ? h : bearer, 'publishable');
    const origin = req.headers.origin;
    // Browsers always name the page's origin on these requests. Native apps send none.
    if (origin && !a.allowed_origins.includes(origin)) {
      throw new DevError(403, `${origin} is not one of this app’s allowed web addresses. Add it in the developer console`);
    }
    return a;
  };
  const secret = async (req: FastifyRequest): Promise<KeyedApp> => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    return apps.byKey(bearer, 'secret');
  };
  const ownAccount = async (appId: string, addr: string) => accounts.status(appId, addr);

  // Browsers ask before sending the SDK's requests from another origin. The
  // answer here is the same for every origin; each request is then checked
  // against its key's allowed origins.
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith('/v1/client/')) return;
    const origin = req.headers.origin;
    if (origin) {
      reply.header('access-control-allow-origin', origin);
      reply.header('vary', 'origin');
    }
    if (req.method === 'OPTIONS') {
      reply.header('access-control-allow-methods', 'GET, POST, OPTIONS');
      reply.header('access-control-allow-headers', 'content-type, x-wd-key, authorization');
      reply.header('access-control-max-age', '600');
      return reply.status(204).send();
    }
  });
  app.options('/v1/client/*', async (_req, reply) => reply.status(204).send());

  // ------------------------------------------------------------ console

  app.get('/developer/event-types', async () => ({ types: EVENT_TYPES }));

  app.get('/developer/apps', async (req) => ({ apps: await apps.list(await requireUser(req)) }));

  app.post('/developer/apps', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req) => {
    const userId = await requireUser(req);
    const body = z.object({ name: appName, allowedOrigins: origins.default([]) }).parse(req.body);
    const out = await apps.create(userId, body);
    await audit(userId, 'developer.app_created', out.app.id, { name: body.name });
    return out;
  });

  const appParam = z.object({ id: uuid });

  app.get('/developer/apps/:id', async (req) => apps.detail(await requireUser(req), appParam.parse(req.params).id));

  app.patch('/developer/apps/:id', async (req) => {
    const userId = await requireUser(req);
    const { id } = appParam.parse(req.params);
    const body = z.object({ name: appName.optional(), allowedOrigins: origins.optional() }).parse(req.body);
    await apps.update(userId, id, body);
    await audit(userId, 'developer.app_updated', id, body);
    return { ok: true };
  });

  app.post('/developer/apps/:id/close', async (req) => {
    const userId = await requireUser(req);
    const { id } = appParam.parse(req.params);
    await apps.close(userId, id);
    await audit(userId, 'developer.app_closed', id);
    return { ok: true };
  });

  app.post('/developer/apps/:id/keys', async (req) => {
    const userId = await requireUser(req);
    const { id } = appParam.parse(req.params);
    const body = z.object({ kind: z.enum(['publishable', 'secret']), label: z.string().trim().max(60).optional() }).parse(req.body);
    const key = await apps.createKey(userId, id, body.kind, body.label || undefined);
    await audit(userId, 'developer.key_created', id, { kind: key.kind, hint: key.hint });
    return key;
  });

  const keyParam = z.object({ id: uuid, keyId: uuid });
  app.post('/developer/apps/:id/keys/:keyId/revoke', async (req) => {
    const userId = await requireUser(req);
    const { id, keyId } = keyParam.parse(req.params);
    const k = await apps.revokeKey(userId, id, keyId);
    await audit(userId, 'developer.key_revoked', id, k);
    return { ok: true };
  });
  app.post('/developer/apps/:id/keys/:keyId/roll', async (req) => {
    const userId = await requireUser(req);
    const { id, keyId } = keyParam.parse(req.params);
    const key = await apps.rollKey(userId, id, keyId);
    await audit(userId, 'developer.key_rolled', id, { kind: key.kind, hint: key.hint });
    return key;
  });

  app.get('/developer/apps/:id/members', async (req) => ({ members: await apps.members(await requireUser(req), appParam.parse(req.params).id) }));
  app.post('/developer/apps/:id/members', async (req) => {
    const userId = await requireUser(req);
    const { id } = appParam.parse(req.params);
    const body = z.object({ email: z.string().trim().email().max(254), role }).parse(req.body);
    const m = await apps.addMember(userId, id, body.email, body.role);
    await audit(userId, 'developer.member_added', id, { member: m.userId, role: body.role });
    return m;
  });
  const memberParam = z.object({ id: uuid, userId: uuid });
  app.put('/developer/apps/:id/members/:userId', async (req) => {
    const userId = await requireUser(req);
    const p = memberParam.parse(req.params);
    const body = z.object({ role }).parse(req.body);
    await apps.setRole(userId, p.id, p.userId, body.role);
    await audit(userId, 'developer.member_role', p.id, { member: p.userId, role: body.role });
    return { ok: true };
  });
  app.delete('/developer/apps/:id/members/:userId', async (req) => {
    const userId = await requireUser(req);
    const p = memberParam.parse(req.params);
    await apps.removeMember(userId, p.id, p.userId);
    await audit(userId, 'developer.member_removed', p.id, { member: p.userId });
    return { ok: true };
  });

  app.get('/developer/apps/:id/accounts', async (req) => {
    const userId = await requireUser(req);
    const { id } = appParam.parse(req.params);
    await apps.role(userId, id);
    const q = page.extend({ q: z.string().max(80).optional() }).parse(req.query);
    return { accounts: await apps.accounts(id, { after: q.after, limit: q.limit, search: q.q }) };
  });

  app.get('/developer/apps/:id/events', async (req) => {
    const userId = await requireUser(req);
    const { id } = appParam.parse(req.params);
    await apps.role(userId, id);
    const q = page.extend({ type: z.string().max(60).optional(), account: address.optional() }).parse(req.query);
    return { events: await events.list(id, q) };
  });

  app.get('/developer/apps/:id/usage', async (req) => {
    const userId = await requireUser(req);
    const { id } = appParam.parse(req.params);
    await apps.role(userId, id);
    return apps.usage(id);
  });

  app.get('/developer/apps/:id/webhooks', async (req) => {
    const userId = await requireUser(req);
    const { id } = appParam.parse(req.params);
    await apps.role(userId, id);
    return { endpoints: await events.endpoints(id) };
  });

  app.post('/developer/apps/:id/webhooks', async (req) => {
    const userId = await requireUser(req);
    const { id } = appParam.parse(req.params);
    await apps.role(userId, id, 'admin');
    const body = z.object({ url: z.string().max(500), events: eventTypes.default([]), description: z.string().trim().max(200).optional() }).parse(req.body);
    const ep = await events.addEndpoint(id, userId, body);
    await audit(userId, 'developer.webhook_added', id, { url: ep.url });
    return ep;
  });

  const hookParam = z.object({ id: uuid, wid: uuid });
  app.patch('/developer/apps/:id/webhooks/:wid', async (req) => {
    const userId = await requireUser(req);
    const p = hookParam.parse(req.params);
    await apps.role(userId, p.id, 'admin');
    const body = z.object({ url: z.string().max(500).optional(), events: eventTypes.optional(), description: z.string().trim().max(200).nullable().optional(), enabled: z.boolean().optional() }).parse(req.body);
    await events.updateEndpoint(p.id, p.wid, body);
    await audit(userId, 'developer.webhook_updated', p.id, { endpoint: p.wid, ...body });
    return { ok: true };
  });
  app.delete('/developer/apps/:id/webhooks/:wid', async (req) => {
    const userId = await requireUser(req);
    const p = hookParam.parse(req.params);
    await apps.role(userId, p.id, 'admin');
    await events.removeEndpoint(p.id, p.wid);
    await audit(userId, 'developer.webhook_removed', p.id, { endpoint: p.wid });
    return { ok: true };
  });
  app.get('/developer/apps/:id/webhooks/:wid/secret', async (req) => {
    const userId = await requireUser(req);
    const p = hookParam.parse(req.params);
    await apps.role(userId, p.id, 'admin');
    return { secret: await events.secretOf(p.id, p.wid) };
  });
  app.post('/developer/apps/:id/webhooks/:wid/roll-secret', async (req) => {
    const userId = await requireUser(req);
    const p = hookParam.parse(req.params);
    await apps.role(userId, p.id, 'admin');
    const s = await events.rollSecret(p.id, p.wid);
    await audit(userId, 'developer.webhook_secret_rolled', p.id, { endpoint: p.wid });
    return { secret: s };
  });
  app.post('/developer/apps/:id/webhooks/:wid/test', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const userId = await requireUser(req);
    const p = hookParam.parse(req.params);
    await apps.role(userId, p.id, 'admin');
    return events.test(p.id, p.wid);
  });
  app.get('/developer/apps/:id/webhooks/:wid/deliveries', async (req) => {
    const userId = await requireUser(req);
    const p = hookParam.parse(req.params);
    await apps.role(userId, p.id);
    return { deliveries: await events.deliveries(p.id, p.wid) };
  });
  app.post('/developer/apps/:id/deliveries/:did/retry', async (req) => {
    const userId = await requireUser(req);
    const p = z.object({ id: uuid, did: uuid }).parse(req.params);
    await apps.role(userId, p.id, 'admin');
    return events.retry(p.id, p.did);
  });

  // ------------------------------------------------------------ Warrant Desk staff

  app.get('/operator/developer-apps', async (req) => {
    await d.requireOperator(await requireUser(req));
    return { apps: await apps.all() };
  });
  app.post('/operator/developer-apps/:id/:op', async (req) => {
    const userId = await requireUser(req);
    await d.requireOperator(userId);
    const p = z.object({ id: uuid, op: z.enum(['suspend', 'resume']) }).parse(req.params);
    const body = z.object({ reason: z.string().trim().min(3).max(300).optional() }).parse(req.body ?? {});
    if (p.op === 'suspend' && !body.reason) throw new DevError(400, 'say why, for the app’s team');
    const name = await apps.setStatus(p.id, p.op === 'suspend' ? 'suspended' : 'active', body.reason ?? null);
    await audit(userId, p.op === 'suspend' ? 'developer.app_suspended' : 'developer.app_resumed', p.id, { name, reason: body.reason });
    return { ok: true };
  });

  // ------------------------------------------------------------ the SDK packages

  const SDK_FILES = ['warrant-desk-client.tgz', 'warrant-desk-server.tgz'];
  app.get('/sdk/:file', async (req, reply) => {
    const { file } = z.object({ file: z.string().max(60) }).parse(req.params);
    if (!SDK_FILES.includes(file) || !cfg.sdkDist) throw new DevError(404, 'no such package');
    const bytes = await readFile(join(cfg.sdkDist, file)).catch(() => null);
    if (!bytes) throw new DevError(404, 'the SDK packages are not built on this server: run node scripts/pack-sdks.mjs');
    return reply.type('application/gzip').header('cache-control', 'public, max-age=300').header('content-disposition', `attachment; filename="${file}"`).send(bytes);
  });

  // ------------------------------------------------------------ client SDK (publishable key)

  let council: { at: number; key: string | null } | null = null;
  const auditorKey = async () => {
    if (council && Date.now() - council.at < 60_000) return council.key;
    const k = await read<Buffer | undefined>(cfg.chain, cfg.chain.contracts.registry, 'group_key');
    council = { at: Date.now(), key: k ? Buffer.from(k).toString('hex') : null };
    return council.key;
  };

  /** What the SDK needs to work with this deployment: all of it public. */
  app.get('/v1/client/config', async (req) => {
    const a = await publishable(req);
    const c = cfg.chain;
    return {
      app: { id: a.id, name: a.name },
      mode: c.network === 'testnet' ? 'test' : 'live',
      network: c.network,
      networkPassphrase: c.networkPassphrase,
      rpcUrl: c.rpcUrl,
      auditorId: c.auditorId,
      auditorKey: await auditorKey(),
      contracts: {
        token: c.contracts.token, usdc: c.contracts.usdc, policy: c.contracts.policy, registry: c.contracts.registry,
        accountFactory: c.contracts.accountFactory, webauthnVerifier: c.contracts.webauthnVerifier,
      },
      faucet: c.network === 'testnet',
    };
  });

  app.post('/v1/client/accounts', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const a = await publishable(req);
    const body = z.object({ publicKey: b64url.max(100), credentialId: b64url.max(300) }).parse(req.body);
    const out = await accounts.provision(a.id, new Uint8Array(Buffer.from(body.publicKey, 'base64url')), new Uint8Array(Buffer.from(body.credentialId, 'base64url')));
    if (out.status === 'pending' && relayer.configured) void accounts.deploy(out.address).catch((err) => req.log.error({ err, account: out.address }, 'app account deployment failed'));
    return { address: out.address, status: out.status, created: out.created };
  });

  app.get('/v1/client/accounts/by-credential/:credentialId', async (req) => {
    const a = await publishable(req);
    const { credentialId } = z.object({ credentialId: b64url.max(300) }).parse(req.params);
    return accounts.byCredential(a.id, credentialId);
  });

  app.get('/v1/client/accounts/:address', async (req) => {
    const a = await publishable(req);
    const { address: addr } = z.object({ address }).parse(req.params);
    const s = await ownAccount(a.id, addr);
    // Stuck in the queue (a failed pass): ask again now.
    if (s.status === 'pending' && relayer.configured) void accounts.deploy(addr).catch(() => undefined);
    return s;
  });

  app.get('/v1/client/accounts/:address/events', async (req) => {
    const a = await publishable(req);
    const { address: addr } = z.object({ address }).parse(req.params);
    await ownAccount(a.id, addr);
    const q = z.object({ after: z.string().max(64).optional(), limit: z.coerce.number().min(1).max(500).default(200) }).parse(req.query);
    const r = await db.query(
      `select e.id, e.contract_id, e.ledger, e.closed_at, e.tx_hash, e.name, e.topics_xdr, e.value_xdr, e.payload_xdr
       from event_accounts x join events e on e.id = x.event_id
       where x.account = $1 and e.id > coalesce($2, '') order by e.id limit $3`,
      [addr, q.after ?? null, q.limit],
    );
    return { events: r.rows };
  });

  app.get('/v1/client/accounts/:address/notices', async (req) => {
    const a = await publishable(req);
    const { address: addr } = z.object({ address }).parse(req.params);
    await ownAccount(a.id, addr);
    return { notices: await events.notices(a.id, addr) };
  });

  app.post('/v1/client/accounts/:address/faucet', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req) => {
    const a = await publishable(req);
    const { address: addr } = z.object({ address }).parse(req.params);
    return d.faucet.dripForApp(a.id, addr);
  });

  app.post('/v1/client/relay/prepare', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const a = await publishable(req);
    return relayer.prepare(call.parse(req.body), null, appRelay(db, cfg, a.id));
  });

  app.post('/v1/client/relay/submit', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const a = await publishable(req);
    const { auth, ...c } = call.extend({ auth: z.array(scval).max(8) }).parse(req.body);
    return relayer.submit(c, auth, null, appRelay(db, cfg, a.id));
  });

  // ------------------------------------------------------------ server API (secret key)

  app.get('/v1/app', async (req) => {
    const a = await secret(req);
    return { id: a.id, name: a.name, status: a.status, allowedOrigins: a.allowed_origins, mode: cfg.chain.network === 'testnet' ? 'test' : 'live' };
  });

  app.get('/v1/accounts', async (req) => {
    const a = await secret(req);
    const q = page.extend({ q: z.string().max(80).optional() }).parse(req.query);
    return { accounts: await apps.accounts(a.id, { after: q.after, limit: q.limit, search: q.q }) };
  });

  app.get('/v1/accounts/:address', async (req) => {
    const a = await secret(req);
    const { address: addr } = z.object({ address }).parse(req.params);
    return apps.account(a.id, addr);
  });

  app.patch('/v1/accounts/:address', async (req) => {
    const a = await secret(req);
    const { address: addr } = z.object({ address }).parse(req.params);
    const body = z.object({ reference: z.string().trim().max(200).nullable() }).parse(req.body);
    await apps.setReference(a.id, addr, body.reference || null);
    return apps.account(a.id, addr);
  });

  app.get('/v1/accounts/:address/notices', async (req) => {
    const a = await secret(req);
    const { address: addr } = z.object({ address }).parse(req.params);
    await apps.account(a.id, addr);
    return { notices: await events.notices(a.id, addr) };
  });

  app.get('/v1/events', async (req) => {
    const a = await secret(req);
    const q = page.extend({ type: z.string().max(60).optional(), account: address.optional() }).parse(req.query);
    return { events: await events.list(a.id, q) };
  });

  app.get('/v1/events/:id', async (req) => {
    const a = await secret(req);
    return events.one(a.id, z.object({ id: uuid }).parse(req.params).id);
  });
}

export { DevAccounts, DevApps, DevEvents };
