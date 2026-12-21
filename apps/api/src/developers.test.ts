import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { Address, Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { accountAddress, passkeyKeyData } from '@warrant-desk/chain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import { appRelay, appSalt, cleanOrigin, hashKey } from './developers.js';
import { DevEvents, derive, signature, verifySignature } from './devEvents.js';
import { Faucet } from './faucet.js';
import type { Mail, Mailer } from './mailer.js';
import { buildServer } from './server.js';
import { SoftAuthenticator } from './test/authenticator.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const ORIGIN = 'https://app.warrantdesk.test';
const SHOP = 'https://shop.example.com';
const db = connect(url);
const cfg = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: ORIGIN });
const sent: Mail[] = [];
const mailer: Mailer = { configured: true, send: async (m) => void sent.push(m) };
class TestFaucet extends Faucet {
  readonly paid: string[] = [];
  protected override async deliver(account: string): Promise<string> {
    this.paid.push(account);
    return `faucet-${this.paid.length}`;
  }
}
const faucet = new TestFaucet(db, cfg);
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
  app = await buildServer({ db, cfg, mailer, faucet });
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const cookieOf = (res: { cookies: { name: string; value: string }[] }) => {
  const c = res.cookies.find((c) => c.name === 'wd_session');
  return c ? `wd_session=${c.value}` : '';
};
type Opts = { cookie?: string; key?: string; bearer?: string; origin?: string };
const headers = (o: Opts) => ({
  ...(o.cookie ? { cookie: o.cookie } : {}),
  ...(o.key ? { 'x-wd-key': o.key } : {}),
  ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}),
  ...(o.origin ? { origin: o.origin } : {}),
});
const req = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, o: Opts = {}, payload?: object) =>
  app.inject({ method, url: path, headers: headers(o), ...(payload ? { payload } : method === 'GET' || method === 'DELETE' ? {} : { payload: {} }) });

let people = 0;
async function signUp(email: string, name: string) {
  const device = new SoftAuthenticator('app.warrantdesk.test', ORIGIN);
  const from = `10.9.0.${++people}`;
  await app.inject({ method: 'POST', url: '/auth/email-code', payload: { email }, remoteAddress: from });
  const code = /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1];
  const opts = (await app.inject({ method: 'POST', url: '/auth/register/options', payload: { email, name, code }, remoteAddress: from })).json();
  const res = await app.inject({ method: 'POST', url: '/auth/register', payload: { challengeId: opts.challengeId, response: device.create(opts.options) } });
  expect(res.statusCode).toBe(200);
  return { cookie: cookieOf(res), userId: res.json().userId as string };
}

/** A passkey as a product's page would make it: a P-256 key and a credential id. */
function passkey() {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = new Uint8Array([4, ...Buffer.from(jwk.x!, 'base64url'), ...Buffer.from(jwk.y!, 'base64url')]);
  return { publicKey: raw, credentialId: new Uint8Array(randomBytes(32)) };
}
const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');

describe('developer apps and keys', () => {
  let owner: { cookie: string; userId: string };
  let appId: string;
  let pk: string;
  let sk: string;

  it('creates an app with a publishable key and a secret key shown only once', async () => {
    owner = await signUp('dev@shop.example.com', 'Dana Dev');
    const res = await req('POST', '/developer/apps', { cookie: owner.cookie }, { name: 'Shop Pay', allowedOrigins: [SHOP, 'http://localhost:5199'] });
    expect(res.statusCode).toBe(200);
    const out = res.json();
    appId = out.app.id;
    pk = out.publishableKey;
    sk = out.secretKey;
    expect(pk).toMatch(/^pk_test_[A-Za-z0-9_-]{24}$/);
    expect(sk).toMatch(/^sk_test_[A-Za-z0-9_-]{32}$/);
    // Only a hash of the secret key is kept.
    const keys = (await db.query('select kind, token, token_hash from dev_api_keys where app_id = $1', [appId])).rows;
    expect(keys.find((k) => k.kind === 'secret')).toMatchObject({ token: null, token_hash: hashKey(sk) });
    const detail = (await req('GET', `/developer/apps/${appId}`, { cookie: owner.cookie })).json();
    expect(detail.role).toBe('owner');
    expect(detail.app.allowed_origins).toEqual([SHOP, 'http://localhost:5199']);
    expect(detail.keys.find((k: { kind: string }) => k.kind === 'publishable').token).toBe(pk);
    expect(detail.keys.find((k: { kind: string }) => k.kind === 'secret').token).toBeNull();
    expect(JSON.stringify(detail)).not.toContain(sk);
  });

  it('accepts only web origins without paths, https or localhost', async () => {
    expect(cleanOrigin('https://Shop.Example.com/')).toBe('https://shop.example.com');
    expect(cleanOrigin('http://localhost:5199')).toBe('http://localhost:5199');
    expect(() => cleanOrigin('http://shop.example.com')).toThrow(/https/);
    expect(() => cleanOrigin('https://shop.example.com/pay')).toThrow(/only the scheme/);
    const bad = await req('PATCH', `/developer/apps/${appId}`, { cookie: owner.cookie }, { allowedOrigins: ['ftp://x.y'] });
    expect(bad.statusCode).toBe(400);
  });

  it('keeps the app to its team, by role', async () => {
    const stranger = await signUp('eve@example.org', 'Eve Else');
    expect((await req('GET', `/developer/apps/${appId}`, { cookie: stranger.cookie })).statusCode).toBe(404);
    const viewer = await signUp('val@shop.example.com', 'Val Viewer');
    expect((await req('POST', `/developer/apps/${appId}/members`, { cookie: owner.cookie }, { email: 'val@shop.example.com', role: 'viewer' })).statusCode).toBe(200);
    expect((await req('POST', `/developer/apps/${appId}/members`, { cookie: owner.cookie }, { email: 'nobody@example.org', role: 'viewer' })).statusCode).toBe(404);
    expect((await req('GET', `/developer/apps/${appId}`, { cookie: viewer.cookie })).json().role).toBe('viewer');
    // A viewer reads, but cannot make keys or see webhook secrets.
    expect((await req('POST', `/developer/apps/${appId}/keys`, { cookie: viewer.cookie }, { kind: 'secret' })).statusCode).toBe(403);
    expect((await req('PUT', `/developer/apps/${appId}/members/${viewer.userId}`, { cookie: owner.cookie }, { role: 'admin' })).statusCode).toBe(200);
    expect((await req('POST', `/developer/apps/${appId}/keys`, { cookie: viewer.cookie }, { kind: 'secret', label: 'CI' })).statusCode).toBe(200);
    // Only the owner changes the team; the owner cannot be removed.
    expect((await req('DELETE', `/developer/apps/${appId}/members/${owner.userId}`, { cookie: owner.cookie })).statusCode).toBe(404);
    expect((await req('DELETE', `/developer/apps/${appId}/members/${viewer.userId}`, { cookie: owner.cookie })).statusCode).toBe(200);
    const members = (await req('GET', `/developer/apps/${appId}/members`, { cookie: owner.cookie })).json().members;
    expect(members.map((m: { email: string }) => m.email)).toEqual(['dev@shop.example.com']);
  });

  it('authenticates the server API with a secret key, and stops at once when it is revoked or rolled', async () => {
    expect((await req('GET', '/v1/app', { bearer: sk })).json()).toMatchObject({ id: appId, name: 'Shop Pay', mode: 'test' });
    expect((await req('GET', '/v1/app', {})).statusCode).toBe(401);
    expect((await req('GET', '/v1/app', { bearer: pk })).statusCode).toBe(401);
    expect((await req('GET', '/v1/app', { bearer: sk.replace('_test_', '_live_') })).json().error).toMatch(/takes test keys/);
    const made = (await req('POST', `/developer/apps/${appId}/keys`, { cookie: owner.cookie }, { kind: 'secret', label: 'Rotate me' })).json();
    expect((await req('GET', '/v1/app', { bearer: made.token })).statusCode).toBe(200);
    const rolled = (await req('POST', `/developer/apps/${appId}/keys/${made.id}/roll`, { cookie: owner.cookie })).json();
    expect(rolled.label).toBe('Rotate me');
    expect((await req('GET', '/v1/app', { bearer: made.token })).statusCode).toBe(401);
    expect((await req('GET', '/v1/app', { bearer: rolled.token })).statusCode).toBe(200);
    expect((await req('POST', `/developer/apps/${appId}/keys/${rolled.id}/revoke`, { cookie: owner.cookie })).statusCode).toBe(200);
    expect((await req('GET', '/v1/app', { bearer: rolled.token })).statusCode).toBe(401);
    const audit = (await db.query(`select action from audit_log where target = $1 order by id`, [appId])).rows.map((r) => r.action);
    expect(audit).toEqual(expect.arrayContaining(['developer.app_created', 'developer.key_created', 'developer.key_rolled', 'developer.key_revoked']));
  });

  describe('the client SDK’s endpoints', () => {
    const device = passkey();
    let address: string;

    it('answers browsers from allowed origins only', async () => {
      const pre = await app.inject({ method: 'OPTIONS', url: '/v1/client/config', headers: { origin: SHOP, 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-wd-key' } });
      expect(pre.statusCode).toBe(204);
      expect(pre.headers['access-control-allow-origin']).toBe(SHOP);
      expect(String(pre.headers['access-control-allow-headers'])).toContain('x-wd-key');
      const ok = await req('GET', '/v1/client/config', { key: pk, origin: SHOP });
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['access-control-allow-origin']).toBe(SHOP);
      expect(ok.json()).toMatchObject({ app: { id: appId, name: 'Shop Pay' }, mode: 'test', contracts: { token: cfg.chain.contracts.token }, faucet: true });
      const elsewhere = await req('GET', '/v1/client/config', { key: pk, origin: 'https://evil.example' });
      expect(elsewhere.statusCode).toBe(403);
      expect(elsewhere.json().error).toMatch(/not one of this app’s allowed web addresses/);
      expect((await req('GET', '/v1/client/config', { key: sk, origin: SHOP })).statusCode).toBe(401);
    });

    it('records the account a passkey controls, at the address the factory will deploy', async () => {
      const res = await req('POST', '/v1/client/accounts', { key: pk, origin: SHOP }, { publicKey: b64u(device.publicKey), credentialId: b64u(device.credentialId) });
      expect(res.statusCode).toBe(200);
      address = res.json().address;
      const expected = accountAddress(cfg.chain.contracts.accountFactory, cfg.chain.networkPassphrase, appSalt(appId), passkeyKeyData(device.publicKey, device.credentialId));
      expect(address).toBe(expected);
      expect(res.json()).toMatchObject({ status: 'pending', created: true });
      // Asking again is safe.
      const again = (await req('POST', '/v1/client/accounts', { key: pk, origin: SHOP }, { publicKey: b64u(device.publicKey), credentialId: b64u(device.credentialId) })).json();
      expect(again).toMatchObject({ address, created: false });
      const back = (await req('GET', `/v1/client/accounts/by-credential/${b64u(device.credentialId)}`, { key: pk, origin: SHOP })).json();
      expect(back).toMatchObject({ address, status: 'pending', keyData: b64u(passkeyKeyData(device.publicKey, device.credentialId)) });
      const bad = await req('POST', '/v1/client/accounts', { key: pk, origin: SHOP }, { publicKey: b64u(device.publicKey.slice(1)), credentialId: b64u(device.credentialId) });
      expect(bad.statusCode).toBe(400);
      const ev = (await db.query(`select type from dev_events where app_id = $1 and account = $2`, [appId, address])).rows;
      expect(ev.map((e) => e.type)).toEqual(['account.created']);
    });

    it('relays only payment calls for the app’s own live accounts', async () => {
      const rule = appRelay(db, cfg, appId);
      const token = cfg.chain.contracts.token;
      const arg = (a: string) => new Address(a).toScVal().toXDR('base64');
      const amount = nativeToScVal(1n, { type: 'i128' }).toXDR('base64');
      // Not yet on-chain: nothing is relayed for it.
      expect(await rule.allows({ contract: token, fn: 'merge', args: [arg(address)] })).toBe(false);
      await db.query(`update dev_app_accounts set status = 'deployed' where address = $1`, [address]);
      expect(await rule.allows({ contract: token, fn: 'merge', args: [arg(address)] })).toBe(true);
      expect(await rule.allows({ contract: token, fn: 'deposit', args: [arg(address), arg(address), amount] })).toBe(true);
      // Someone else's account, another contract, or another function: refused.
      const other = Keypair.random().publicKey();
      expect(await rule.allows({ contract: token, fn: 'merge', args: [arg(other)] })).toBe(false);
      expect(await rule.allows({ contract: cfg.chain.contracts.registry, fn: 'file_warrant', args: [arg(address)] })).toBe(false);
      expect(await rule.allows({ contract: token, fn: 'set_admin', args: [arg(address)] })).toBe(false);
      expect(await rule.allows({ contract: address, fn: 'add_context_rule', args: [xdr.ScVal.scvVoid().toXDR('base64')] })).toBe(false);
      // Another app may not act for this one's accounts.
      const second = (await req('POST', '/developer/apps', { cookie: owner.cookie }, { name: 'Other Product', allowedOrigins: [] })).json();
      expect(await appRelay(db, cfg, second.app.id).allows({ contract: token, fn: 'merge', args: [arg(address)] })).toBe(false);
    });

    it('pays an app’s account its daily test USDC once', async () => {
      const first = await req('POST', `/v1/client/accounts/${address}/faucet`, { key: pk, origin: SHOP });
      expect(first.statusCode).toBe(200);
      expect(faucet.paid).toEqual([address]);
      expect((await req('POST', `/v1/client/accounts/${address}/faucet`, { key: pk, origin: SHOP })).statusCode).toBe(429);
      const row = (await db.query('select user_id, app_id from faucet_drips where account = $1', [address])).rows[0];
      expect(row).toEqual({ user_id: null, app_id: appId });
    });

    it('lets the product’s server name the account and read its events', async () => {
      const set = await req('PATCH', `/v1/accounts/${address}`, { bearer: sk }, { reference: 'customer_42' });
      expect(set.json()).toMatchObject({ address, reference: 'customer_42' });
      const list = (await req('GET', '/v1/accounts?q=customer_42', { bearer: sk })).json().accounts;
      expect(list.map((a: { address: string }) => a.address)).toEqual([address]);
      const evs = (await req('GET', `/v1/events?account=${address}`, { bearer: sk })).json().events;
      expect(evs[0]).toMatchObject({ type: 'account.created', app: appId, livemode: false, data: { address } });
      expect((await req('GET', `/v1/events/${evs[0].id}`, { bearer: sk })).json().id).toBe(evs[0].id);
    });

    it('turns archived chain events into the app’s events, and holder notices', async () => {
      const ids = (n: number) => `0000000100000000-${String(n).padStart(10, '0')}`;
      // The archive is read from where it stood when the app's events started.
      const ev = new DevEvents(db, cfg);
      expect(await ev.pump()).toBe(0);
      const reg = cfg.chain.contracts.registry;
      const authority = Keypair.random().publicKey();
      const rows: [string, string, unknown[], Record<string, unknown>][] = [
        [cfg.chain.contracts.token, 'register', [address], {}],
        [cfg.chain.contracts.token, 'transfer', [Keypair.random().publicKey().replace(/^G/, 'C'), address], {}],
        [cfg.chain.contracts.policy, 'account_denied', [address], { reason: 'Court order 7' }],
        [reg, 'warrant_filed', ['9', ['Named', address]], { requester: authority, kind: '2', from: '1767225600', to: '1769904000' }],
        [reg, 'warrant_approved', ['9'], { expires_at: '1' }],
      ];
      let n = 0;
      for (const [contract, name, topics, data] of rows) {
        const id = ids(++n);
        await db.query(
          `insert into events (id, contract_id, ledger, closed_at, tx_hash, name, topics_xdr, value_xdr, data) values ($1,$2,$3,now(),$4,$5,'{}','',$6)`,
          [id, contract, 1000 + n, `tx${n}`, name, JSON.stringify({ topics, data })],
        );
        for (const t of topics.flat()) if (typeof t === 'string' && /^[GC][A-Z2-7]{55}$/.test(t)) await db.query('insert into event_accounts values ($1,$2) on conflict do nothing', [id, t]);
      }
      expect(await ev.pump()).toBe(5);
      const got = (await db.query(`select type, data from dev_events where app_id = $1 and account = $2 order by created_at`, [appId, address])).rows;
      expect(got.map((g) => g.type)).toEqual(['account.created', 'payments.enabled', 'payment.received', 'account.blocked', 'warrant.filed', 'warrant.approved']);
      expect(got.find((g) => g.type === 'warrant.filed')!.data).toMatchObject({ warrant: '9', authority, authorityKind: 'court', from: '2026-01-01T00:00:00.000Z' });
      expect(got.find((g) => g.type === 'payment.received')!.data).not.toHaveProperty('amount');
      // Read again: nothing twice.
      expect(await ev.pump()).toBe(0);
      const notices = (await req('GET', `/v1/client/accounts/${address}/notices`, { key: pk, origin: SHOP })).json().notices;
      expect(notices.map((x: { type: string }) => x.type)).toEqual(['warrant.approved', 'warrant.filed', 'account.blocked']);
    });
  });

  it('lets Warrant Desk staff suspend an app, which stops its keys', async () => {
    const op = await signUp('staff@warrantdesk.test', 'Sam Staff');
    const org = (await db.query(`insert into organizations (kind, legal_name, country, status) values ('operator','Warrant Desk','GB','active') returning id`)).rows[0];
    await db.query(`insert into memberships (user_id, org_id, role) values ($1,$2,'owner')`, [op.userId, org.id]);
    expect((await req('GET', '/operator/developer-apps', { cookie: owner.cookie })).statusCode).toBe(403);
    const all = (await req('GET', '/operator/developer-apps', { cookie: op.cookie })).json().apps;
    expect(all.find((a: { id: string }) => a.id === appId)).toMatchObject({ owner_email: 'dev@shop.example.com', accounts: 1 });
    expect((await req('POST', `/operator/developer-apps/${appId}/suspend`, { cookie: op.cookie }, {})).statusCode).toBe(400);
    expect((await req('POST', `/operator/developer-apps/${appId}/suspend`, { cookie: op.cookie }, { reason: 'Unlicensed money service' })).statusCode).toBe(200);
    const blocked = await req('GET', '/v1/app', { bearer: sk });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toMatch(/suspended by Warrant Desk: Unlicensed money service/);
    expect((await req('GET', '/v1/client/config', { key: pk, origin: SHOP })).statusCode).toBe(403);
    expect((await req('POST', `/operator/developer-apps/${appId}/resume`, { cookie: op.cookie }, {})).statusCode).toBe(200);
    expect((await req('GET', '/v1/app', { bearer: sk })).statusCode).toBe(200);
  });

  it('closes an app for good: its keys stop working', async () => {
    const made = (await req('POST', '/developer/apps', { cookie: owner.cookie }, { name: 'Short Lived', allowedOrigins: [] })).json();
    expect((await req('POST', `/developer/apps/${made.app.id}/close`, { cookie: owner.cookie })).statusCode).toBe(200);
    expect((await req('GET', '/v1/app', { bearer: made.secretKey })).statusCode).toBe(401);
    expect((await req('POST', `/developer/apps/${made.app.id}/keys`, { cookie: owner.cookie }, { kind: 'secret' })).statusCode).toBe(409);
  });
});

describe('webhooks', () => {
  const local = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: 'http://localhost:5179' });
  let server: http.Server;
  let hookUrl: string;
  const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];
  let answer = 200;
  let appId: string;

  beforeAll(async () => {
    server = http.createServer(async (q, r) => {
      let body = '';
      for await (const c of q) body += c;
      received.push({ headers: q.headers, body });
      r.statusCode = answer;
      r.end(answer === 200 ? 'ok' : 'down');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks`;
    appId = (await db.query(`insert into dev_apps (name) values ('Hooked') returning id`)).rows[0].id;
  });
  afterAll(() => new Promise<void>((done) => server.close(() => done())));

  it('signs every delivery so the product can check it came from Warrant Desk', async () => {
    const ev = new DevEvents(db, local);
    const ep = await ev.addEndpoint(appId, null as never, { url: hookUrl, events: ['payment.received'] });
    expect(ep.secret).toMatch(/^whsec_/);
    await ev.emit(appId, 'payment.received', 'CABC', { account: 'CABC', from: 'CDEF' }, 'chain:1');
    await ev.emit(appId, 'account.created', 'CABC', { address: 'CABC' }, 'api:created:CABC');
    expect(await ev.flush()).toBe(1);
    expect(received).toHaveLength(1);
    const { headers, body } = received[0];
    expect(headers['wd-event-type']).toBe('payment.received');
    expect(verifySignature(ep.secret, body, String(headers['wd-signature']))).toBe(true);
    expect(verifySignature(ep.secret, body.replace('CDEF', 'CXXX'), String(headers['wd-signature']))).toBe(false);
    expect(verifySignature('whsec_other', body, String(headers['wd-signature']))).toBe(false);
    // An old signature is refused even when it is genuine.
    expect(verifySignature(ep.secret, body, signature(ep.secret, body, Math.floor(Date.now() / 1000) - 3600))).toBe(false);
    expect(JSON.parse(body)).toMatchObject({ type: 'payment.received', app: appId, livemode: false, data: { account: 'CABC', from: 'CDEF' } });
  });

  it('retries with growing pauses, and gives up after eight attempts', async () => {
    const ev = new DevEvents(db, local);
    answer = 500;
    const ep = (await ev.endpoints(appId))[0];
    const r = await ev.test(appId, ep.id);
    expect(r).toMatchObject({ status: 'pending', responseStatus: 500, error: 'answered 500' });
    const d = (await db.query(`select id, attempts, next_attempt_at - now() as wait from dev_webhook_deliveries where status = 'pending'`)).rows[0];
    expect(d.attempts).toBe(1);
    for (let i = 0; i < 7; i++) await ev.deliver(d.id);
    expect((await db.query('select status, attempts from dev_webhook_deliveries where id = $1', [d.id])).rows[0]).toEqual({ status: 'failed', attempts: 8 });
    answer = 200;
    expect((await ev.retry(appId, d.id)).status).toBe('succeeded');
  });

  it('refuses private addresses on a public server', async () => {
    const pub = new DevEvents(db, cfg);
    await expect(pub.checkUrl('http://example.com/hook')).rejects.toThrow(/https/);
    await expect(pub.checkUrl('https://127.0.0.1/hook')).rejects.toThrow(/private network/);
    await expect(pub.checkUrl('https://[::1]/hook')).rejects.toThrow(/private network/);
    await expect(pub.checkUrl('https://169.254.169.254/latest')).rejects.toThrow(/private network/);
    await expect(pub.checkUrl('https://user:pw@example.com/')).rejects.toThrow(/user name/);
  });
});

describe('deriving events', () => {
  const contracts = { token: 'CTOKEN', policy: 'CPOLICY', registry: 'CREG' };
  const A = `C${'A'.repeat(55)}`;
  const B = `C${'B'.repeat(55)}`;
  const row = (contract_id: string, name: string, topics: unknown[], data: Record<string, unknown> = {}) =>
    ({ id: 'x', contract_id, name, ledger: 5, tx_hash: 'h', closed_at: '2026-12-21T00:00:00Z', data: { topics, data } });

  it('gives a payment to both sides, without an amount', () => {
    const out = derive(row('CTOKEN', 'transfer', [A, B]), contracts);
    expect(out.map((o) => [o.type, o.account])).toEqual([['payment.sent', A], ['payment.received', B]]);
    expect(out[0].data).toEqual({ account: A, to: B, ledger: 5, tx: 'h', at: '2026-12-21T00:00:00.000Z' });
  });
  it('keeps public amounts public', () => {
    expect(derive(row('CTOKEN', 'withdraw', [A, B], { amount: '25000000' }), contracts)[0]).toMatchObject({ type: 'withdrawal.completed', data: { amount: '25000000', to: B } });
    expect(derive(row('CTOKEN', 'deposit', [B, A], { amount: '10' }), contracts)[0]).toMatchObject({ type: 'deposit.completed', account: A, data: { from: B } });
    expect(derive(row('CTOKEN', 'merge', [A]), contracts)).toEqual([]);
  });
  it('tells the holder about warrants only when they are named', () => {
    expect(derive(row('CREG', 'warrant_filed', ['3', ['Sealed', 'ab']]), contracts)).toEqual([]);
    expect(derive(row('CREG', 'warrant_disclosed', ['3']), contracts)).toEqual([]);
    expect(derive(row('CREG', 'warrant_disclosed', ['3']), contracts, A)[0]).toMatchObject({ type: 'warrant.disclosed', account: A, data: { warrant: '3' } });
    expect(derive(row('CREG', 'subject_revealed', ['3', A]), contracts)[0].type).toBe('warrant.revealed');
  });
});
