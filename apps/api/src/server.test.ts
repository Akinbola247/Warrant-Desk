import { Keypair } from '@stellar/stellar-sdk';
import type { ChainEvent } from '@warrant-desk/chain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { jsonSafe } from './archive.js';
import { newToken, sha256 } from './auth.js';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import type { Mail, Mailer } from './mailer.js';
import { Notifier } from './notifier.js';
import { signWebhook } from './self.js';
import { Faucet } from './faucet.js';
import { buildServer } from './server.js';
import { SoftAuthenticator } from './test/authenticator.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const ORIGIN = 'https://app.warrantdesk.test';
const FLOW = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d';
const WHSEC = `whsec_${Buffer.from('a webhook signing secret for tests').toString('base64')}`;
const db = connect(url);
const cfg = loadConfig({
  DATABASE_URL: url, PUBLIC_ORIGIN: ORIGIN,
  SELF_API_KEY: 'sk_test_x', SELF_FLOW_ID: FLOW, SELF_WEBHOOK_SECRET: WHSEC,
});
const sent: Mail[] = [];
const mailer: Mailer = { configured: true, send: async (m) => void sent.push(m) };
class TestFaucet extends Faucet {
  fail = false;
  readonly sent: string[] = [];
  protected override async deliver(account: string): Promise<string> {
    if (this.fail) throw new Error('dex down');
    this.sent.push(account);
    return 'faucet-tx';
  }
}
const testFaucet = new TestFaucet(db, cfg);
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
  app = await buildServer({ db, cfg, mailer, faucet: testFaucet });
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const cookieOf = (res: { cookies: { name: string; value: string }[] }) => {
  const c = res.cookies.find((c) => c.name === 'wd_session');
  return c ? `wd_session=${c.value}` : '';
};
const post = (path: string, payload?: object, cookie = '') =>
  app.inject({ method: 'POST', url: path, payload: payload ?? {}, headers: cookie ? { cookie } : {} });
const put = (path: string, payload: object, cookie = '') =>
  app.inject({ method: 'PUT', url: path, payload, headers: cookie ? { cookie } : {} });
const get = (path: string, cookie = '') => app.inject({ method: 'GET', url: path, headers: cookie ? { cookie } : {} });

let people = 0;
async function signUp(email: string, name: string) {
  const device = new SoftAuthenticator('app.warrantdesk.test', ORIGIN);
  // Each person signs up from their own address: codes are limited per address.
  const from = `10.0.0.${++people}`;
  expect((await app.inject({ method: 'POST', url: '/auth/email-code', payload: { email }, remoteAddress: from })).statusCode).toBe(200);
  const code = /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1];
  const opts = (await app.inject({ method: 'POST', url: '/auth/register/options', payload: { email, name, code }, remoteAddress: from })).json();
  expect(opts.options.extensions).toMatchObject({ prf: {} });
  // Anything else could sign in but never control an account.
  expect(opts.options.pubKeyCredParams.map((c: { alg: number }) => c.alg)).toEqual([-7]);
  const res = await post('/auth/register', { challengeId: opts.challengeId, response: device.create(opts.options) });
  expect(res.statusCode).toBe(200);
  return { device, cookie: cookieOf(res), userId: res.json().userId as string };
}

describe('passkey accounts', () => {
  it('signs up with an email code and a passkey, then signs back in', async () => {
    const { device, cookie } = await signUp('ada@example.org', 'Ada Obi');
    const me = (await get('/me', cookie)).json();
    expect(me.user.email).toBe('ada@example.org');
    expect(me.passkeys).toHaveLength(1);
    expect(me.verification.status).toBe('not_started');

    await post('/auth/logout', {}, cookie);
    expect((await get('/me', cookie)).statusCode).toBe(401);

    const opts = (await post('/auth/login/options')).json();
    const res = await post('/auth/login', { challengeId: opts.challengeId, response: device.get(opts.options) });
    expect(res.statusCode).toBe(200);
    expect((await get('/me', cookieOf(res))).json().user.name).toBe('Ada Obi');
  });

  it('rejects a wrong email code and a second account for the same email', async () => {
    await post('/auth/email-code', { email: 'ada@example.org' });
    const wrong = await post('/auth/register/options', { email: 'ada@example.org', name: 'X', code: '000000' });
    expect(wrong.statusCode).toBe(400);
    const code = /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1];
    const dup = await post('/auth/register/options', { email: 'ada@example.org', name: 'X', code });
    expect([400, 409]).toContain(dup.statusCode);
  });

  it('asks for a discoverable passkey without revealing which passkeys exist', async () => {
    // Earlier tests have registered passkeys; none of them may be named here.
    const { options } = (await post('/auth/login/options')).json();
    expect(options.allowCredentials ?? []).toEqual([]);
    expect(options.userVerification).toBe('required');
  });

  it('names the passkeys of a typed email, and a steady decoy for an unknown one', async () => {
    // Ada signed up in the first test; her passkey goes straight to biometrics.
    const ada = (await db.query("select credential_id from passkeys p join users u on u.id = p.user_id where u.email = 'ada@example.org'")).rows;
    const known = (await post('/auth/login/options', { email: 'ADA@example.org ' })).json().options.allowCredentials;
    expect(known.map((c: { id: string }) => c.id)).toEqual(ada.map((r) => r.credential_id));

    const a = (await post('/auth/login/options', { email: 'nobody@example.org' })).json().options.allowCredentials;
    const b = (await post('/auth/login/options', { email: 'Nobody@example.org' })).json().options.allowCredentials;
    expect(a).toHaveLength(1);
    expect(a).toEqual(b);
    expect(a[0].id).toMatch(/^[A-Za-z0-9_-]{27}$/);
    expect(Object.keys(a[0]).sort()).toEqual(Object.keys(known[0]).sort());
    expect((await post('/auth/login/options', { email: 'not an email' })).statusCode).toBe(400);
  });

  it('names only the passkey the device remembers, known or not', async () => {
    const id = 'AAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const { options } = (await post('/auth/login/options', { credentialId: id })).json();
    expect(options.allowCredentials).toEqual([{ id, type: 'public-key' }]);
    expect((await post('/auth/login/options', { credentialId: 'not a credential!' })).statusCode).toBe(400);
    const local = (await post('/auth/login/options', { credentialId: id, transports: ['internal', 'hybrid'] })).json();
    expect(local.options.allowCredentials).toEqual([{ id, type: 'public-key', transports: ['internal', 'hybrid'] }]);
    expect((await post('/auth/login/options', { credentialId: id, transports: ['carrier-pigeon'] })).statusCode).toBe(400);
  });

  it('refuses a replayed sign-in challenge', async () => {
    const { device } = await signUp('bola@example.org', 'Bola');
    const opts = (await post('/auth/login/options')).json();
    const response = device.get(opts.options);
    expect((await post('/auth/login', { challengeId: opts.challengeId, response })).statusCode).toBe(200);
    expect((await post('/auth/login', { challengeId: opts.challengeId, response })).statusCode).toBe(400);
  });
});

describe('legal names', () => {
  it('lets a person change their name until identity verification is approved', async () => {
    const { cookie, userId } = await signUp('nola@example.org', 'Nola Ade');
    expect((await put('/me/name', { name: 'Nola Adeyemi' }, cookie)).json()).toEqual({ name: 'Nola Adeyemi' });
    expect((await get('/me', cookie)).json().user.name).toBe('Nola Adeyemi');
    expect((await put('/me/name', { name: '  ' }, cookie)).statusCode).toBe(400);

    await db.query(
      `insert into verifications (user_id, external_user_id, provider, status, tier, country) values ($1, $2, 'self', 'approved', 'basic', 'NG')`,
      [userId, `user-${userId}`],
    );
    const locked = await put('/me/name', { name: 'Someone Else' }, cookie);
    expect(locked.statusCode).toBe(409);
    expect((await get('/me', cookie)).json().user.name).toBe('Nola Adeyemi');
  });

  it('lets an owner rename an organization until its verification is finished', async () => {
    const { cookie, userId } = await signUp('firm@example.org', 'Firm Owner');
    const business = (await db.query(`insert into organizations (kind, legal_name, country) values ('business', 'Old Books Ltd', 'GB') returning id`)).rows[0];
    const authority = (await db.query(`insert into organizations (kind, legal_name, country, authority_kind) values ('authority', 'Old Revenue', 'GB', 'tax_authority') returning id`)).rows[0];
    await db.query(`insert into memberships (user_id, org_id, role) values ($1, $2, 'owner'), ($1, $3, 'admin')`, [userId, business.id, authority.id]);
    const member = await signUp('clerk@example.org', 'Clerk');
    await db.query(`insert into memberships (user_id, org_id, role) values ($1, $2, 'member')`, [member.userId, business.id]);

    expect((await put(`/orgs/${business.id}/name`, { legalName: 'New Books Ltd' }, cookie)).json()).toEqual({ legalName: 'New Books Ltd' });
    expect((await get(`/orgs/${business.id}`, cookie)).json()).toMatchObject({ organization: { legal_name: 'New Books Ltd' }, nameLocked: false });
    expect((await put(`/orgs/${business.id}/name`, { legalName: 'Clerk Books' }, member.cookie)).statusCode).toBe(403);

    await db.query(
      `insert into verifications (org_id, external_user_id, provider, status, tier, country) values ($1, $2, 'desk', 'approved', 'full', 'GB')`,
      [business.id, `org-${business.id}`],
    );
    expect((await get(`/orgs/${business.id}`, cookie)).json().nameLocked).toBe(true);
    expect((await put(`/orgs/${business.id}/name`, { legalName: 'After Ltd' }, cookie)).statusCode).toBe(409);
    expect((await db.query('select legal_name from organizations where id = $1', [business.id])).rows[0].legal_name).toBe('New Books Ltd');

    const address = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
    await db.query(`insert into accounts (address, org_id, label, status) values ($1, $2, 'Old Revenue', 'deployed')`, [address, authority.id]);
    await db.query(
      `insert into events (id, contract_id, ledger, closed_at, tx_hash, name, topics_xdr, value_xdr, data)
       values ('acct-1', $1, 1, now(), 'tx', 'requester_accredited', '{}', '', '{}')`,
      [cfg.chain.contracts.registry],
    );
    await db.query(`insert into event_accounts (event_id, account) values ('acct-1', $1)`, [address]);
    expect((await get(`/orgs/${authority.id}`, cookie)).json().nameLocked).toBe(true);
    expect((await put(`/orgs/${authority.id}/name`, { legalName: 'New Revenue' }, cookie)).statusCode).toBe(409);
  });
});

describe('operator onboarding', () => {
  it('bootstraps an operator admin, who onboards an authority by invitation', async () => {
    const org = (await db.query(`insert into organizations (kind, legal_name, country, status) values ('operator','Warrant Desk Ltd','GB','active') returning id`)).rows[0];
    const token = newToken();
    await db.query(`insert into invitations (email, org_id, role, token_hash, expires_at) values ('ops@example.org',$1,'owner',$2, now() + interval '1 day')`, [org.id, sha256(token)]);
    const device = new SoftAuthenticator('app.warrantdesk.test', ORIGIN);
    const opts = (await post('/auth/register/options', { name: 'Ops Lead', invitation: token })).json();
    const ops = await post('/auth/register', { challengeId: opts.challengeId, response: device.create(opts.options) });
    const cookie = cookieOf(ops);
    expect((await get('/me', cookie)).json().organizations[0]).toMatchObject({ kind: 'operator', role: 'owner' });
    // The invitation is single use.
    expect((await post('/auth/register/options', { name: 'Again', invitation: token })).statusCode).toBe(404);

    const firs = await post('/operator/organizations', { kind: 'authority', legalName: 'Federal Inland Revenue Service', country: 'NG', authorityKind: 'tax_authority' }, cookie);
    expect(firs.statusCode).toBe(200);
    const inv = await post('/operator/invitations', { email: 'officer@firs.gov.ng', orgId: firs.json().id, role: 'officer' }, cookie);
    expect(inv.statusCode).toBe(200);
    expect(inv.json()).toMatchObject({ emailed: true });
    const link = /(https:\/\/\S+\/join\/(\S+))/.exec(sent.at(-1)!.text)!;
    // The inviter gets the same link, to deliver it themselves if need be.
    expect(inv.json().link).toBe(link[1]);
    expect(sent.at(-1)!.to).toBe('officer@firs.gov.ng');

    const officerDevice = new SoftAuthenticator('app.warrantdesk.test', ORIGIN);
    const o = (await post('/auth/register/options', { name: 'Officer Musa', invitation: link[2] })).json();
    const officer = await post('/auth/register', { challengeId: o.challengeId, response: officerDevice.create(o.options) });
    expect((await get('/me', cookieOf(officer))).json().organizations[0]).toMatchObject({ kind: 'authority', role: 'officer', authority_kind: 'tax_authority' });

    // Not operator staff: refused.
    expect((await get('/operator/organizations', cookieOf(officer))).statusCode).toBe(403);
    // Rules may leave a kind of authority out: it then cannot file. (503: this server holds no signing key.)
    const rules = { court: { max_window_days: 365, max_embargo_days: 0, expiry_days: 30 } };
    expect((await post('/operator/proposals', { type: 'setProfile', name: 'eu_strict', rules }, cookie)).statusCode).toBe(503);
    expect((await get('/operator/audit', cookie)).json().entries.map((e: { action: string }) => e.action)).toContain('invitation.created');
  });
});

describe('Self webhook', () => {
  it('approves a person only on a correctly signed result', async () => {
    const { userId } = await signUp('kofi@example.org', 'Kofi');
    await db.query(`insert into verifications (user_id, external_user_id, provider) values ($1, $2, 'self')`, [userId, `user-${userId}`]);
    const body = JSON.stringify({
      type: 'verification.completed', verification_id: 'ver_1', external_uuid: `user-${userId}`, flow_id: FLOW, flow_version_id: 'fv', environment: 'test',
      status: 'valid', proof_attributes: { minimumAge: 18, ofac: true, issuingState: 'GHA' }, proof: null, nullifier: '0xk0f1', verified_at: new Date().toISOString(),
      storage_state: 'skipped', storage_uri: null,
    });
    const ts = Math.floor(Date.now() / 1000);
    const post = (signature: string) =>
      app.inject({ method: 'POST', url: '/webhooks/self', payload: body, headers: { 'content-type': 'application/json', 'svix-id': 'msg_1', 'svix-timestamp': String(ts), 'svix-signature': signature } });

    expect((await post('v1,bm90IHRoZSBzaWduYXR1cmU=')).statusCode).toBe(400);
    expect((await db.query('select status from verifications where user_id = $1', [userId])).rows[0].status).toBe('not_started');

    expect((await post(signWebhook(WHSEC, 'msg_1', ts, body))).statusCode).toBe(200);
    // No account deployed yet: approved now, written on-chain once the account is live.
    expect((await db.query('select status, country, nullifier from verifications where user_id = $1', [userId])).rows[0]).toEqual({ status: 'approved', country: 'GH', nullifier: '0xk0f1' });
  });
});

describe('holder notices', () => {
  it('tells the account owner when a warrant names them, and stays silent for sealed ones', async () => {
    const { cookie, userId } = await signUp('chidi@example.org', 'Chidi');
    const account = Keypair.random().publicKey();
    await db.query('insert into accounts (address, user_id) values ($1,$2)', [account, userId]);
    const reg = cfg.chain.contracts.registry;
    const ev = (id: string, name: string, topics: unknown[], data: Record<string, unknown>): ChainEvent => ({
      id, ledger: 1, closedAt: new Date().toISOString(), txHash: 'h', contractId: reg, name,
      topics: topics as never, data: data as never, raw: { topics: [], value: '' },
    });
    const filed = ev('0000000001-0000000001', 'warrant_filed', [7n, ['Named', account]], {
      requester: Keypair.random().publicKey(), kind: 0, from: 1_764_547_200n, to: 1_796_083_200n, embargo_until: 0n,
      doc_hash: new Uint8Array(32), reference: 'FIRS/2026/0412',
    });
    const sealed = ev('0000000001-0000000002', 'warrant_filed', [8n, ['Sealed', new Uint8Array(32)]], { kind: 1, from: 0n, to: 1n });
    const approved = ev('0000000002-0000000001', 'warrant_approved', [7n], { expires_at: 1_799_000_000n });
    for (const e of [filed, sealed, approved]) {
      await db.query(
        `insert into events (id, contract_id, ledger, closed_at, tx_hash, name, topics_xdr, value_xdr, data) values ($1,$2,1,now(),'h',$3,'{}','',$4)`,
        [e.id, reg, e.name, JSON.stringify(jsonSafe({ topics: e.topics, data: e.data }))],
      );
    }
    const before = sent.length;
    await new Notifier(db, mailer, reg, cfg.chain.contracts.token, ORIGIN).onEvents([filed, sealed, approved]);
    const notes = (await get('/me/notifications', cookie)).json().notifications;
    expect(notes.map((n: { kind: string }) => n.kind).sort()).toEqual(['warrant_approved', 'warrant_filed']);
    expect(notes.find((n: { kind: string }) => n.kind === 'warrant_filed').body).toContain('a tax authority');
    expect(notes.find((n: { kind: string }) => n.kind === 'warrant_filed').body).toContain('1 Dec 2025 to 30 Nov 2026');
    expect(sent.length - before).toBe(2);
    // Delivered once, even if the archive replays the events.
    await new Notifier(db, mailer, reg, cfg.chain.contracts.token, ORIGIN).onEvents([filed, approved]);
    expect((await get('/me/notifications', cookie)).json().notifications).toHaveLength(2);
  });

  it('emails deposits with the amount, confidential payments without one, and custodians about a warrant', async () => {
    const userId = (await db.query(`insert into users (email, name, email_verified_at) values ('ada.pay@example.org','Ada Pay', now()) returning id`)).rows[0].id as string;
    const bobId = (await db.query(`insert into users (email, name, email_verified_at) values ('bob.pay@example.org','Bob Pay', now()) returning id`)).rows[0].id as string;
    const alice = Keypair.random().publicKey();
    const bob = Keypair.random().publicKey();
    await db.query('insert into accounts (address, user_id) values ($1,$2), ($3,$4)', [alice, userId, bob, bobId]);
    const org = (await db.query(`insert into organizations (kind, legal_name, country, status) values ('custodian','Pay Custody','GB','active') returning id`)).rows[0];
    await db.query('insert into memberships (user_id, org_id, role) values ($1,$2,$3)', [userId, org.id, 'owner']);
    const token = cfg.chain.contracts.token;
    const reg = cfg.chain.contracts.registry;
    const ev = (id: string, contractId: string, name: string, topics: unknown[], data: Record<string, unknown> = {}): ChainEvent => ({
      id, ledger: 2, closedAt: new Date().toISOString(), txHash: 'p', contractId, name,
      topics: topics as never, data: data as never, raw: { topics: [], value: '' },
    });
    const deposit = ev('0000000003-0000000001', token, 'deposit', [Keypair.random().publicKey(), alice], { amount: 15_000_000n });
    const transfer = ev('0000000003-0000000002', token, 'transfer', [alice, bob]);
    const sealed = ev('0000000003-0000000003', reg, 'warrant_filed', [9n, ['Sealed', new Uint8Array(32)]], { kind: 1, from: 0n, to: 1n });
    for (const e of [deposit, transfer, sealed]) {
      await db.query(
        `insert into events (id, contract_id, ledger, closed_at, tx_hash, name, topics_xdr, value_xdr, data) values ($1,$2,2,now(),'p',$3,'{}','',$4)`,
        [e.id, e.contractId, e.name, JSON.stringify(jsonSafe({ topics: e.topics, data: e.data }))],
      );
    }
    const before = sent.length;
    await new Notifier(db, mailer, reg, token, ORIGIN).onEvents([deposit, transfer, sealed]);
    const mine = (await db.query('select kind, title, body from notifications where user_id = $1 order by kind', [userId])).rows as { kind: string; title: string; body: string }[];
    expect(mine.map((n) => n.kind).sort()).toEqual(['deposit', 'payment_sent', 'warrant_to_review']);
    expect(mine.find((n) => n.kind === 'deposit')?.title).toContain('1.5 USDC');
    expect(mine.find((n) => n.kind === 'payment_sent')?.body).toContain('not in this email');
    const bobNotes = (await db.query('select kind, body from notifications where user_id = $1', [bobId])).rows;
    expect(bobNotes.map((n) => n.kind)).toEqual(['payment_received']);
    expect(bobNotes[0].body).not.toMatch(/\d+(\.\d+)? USDC/);
    expect(sent.length - before).toBe(4);
  });
});

describe('testnet faucet', () => {
  it('sends test USDC once a day to your own deployed account', async () => {
    const { cookie, userId } = await signUp('drip@example.org', 'Drip User');
    const other = await signUp('other-drip@example.org', 'Other');
    const address = cfg.chain.contracts.token;
    await db.query(`insert into accounts (address, user_id, label, status) values ($1, $2, 'Personal account', 'pending')`, [address, userId]);

    expect((await post(`/accounts/${address}/faucet`, {}, cookie)).statusCode).toBe(409);
    expect(testFaucet.sent).toEqual([]);

    await db.query(`update accounts set status = 'deployed' where address = $1`, [address]);
    expect((await get(`/accounts/${address}/faucet`, cookie)).json()).toMatchObject({ amount: '100000000', state: 'ready', nextAt: null });
    expect((await post(`/accounts/${address}/faucet`, {}, other.cookie)).statusCode).toBe(403);

    testFaucet.fail = true;
    expect((await post(`/accounts/${address}/faucet`, {}, cookie)).statusCode).toBe(502);
    expect(testFaucet.sent).toEqual([]);
    testFaucet.fail = false;

    const sent = await post(`/accounts/${address}/faucet`, {}, cookie);
    expect(sent.statusCode).toBe(200);
    expect(sent.json()).toMatchObject({ hash: 'faucet-tx', amount: '100000000' });
    expect(testFaucet.sent).toEqual([address]);
    expect((await get(`/accounts/${address}/faucet`, cookie)).json().state).toBe('cooling');
    expect((await post(`/accounts/${address}/faucet`, {}, cookie)).statusCode).toBe(429);
    expect(testFaucet.sent).toEqual([address]);

    const org = (await db.query(`insert into organizations (kind, legal_name, country) values ('business', 'Faucet Books', 'GB') returning id`)).rows[0];
    const orgAccount = cfg.chain.contracts.registry;
    await db.query(`insert into accounts (address, org_id, label, status) values ($1, $2, 'Faucet Books', 'deployed')`, [orgAccount, org.id]);
    await db.query(`insert into memberships (user_id, org_id, role) values ($1, $2, 'member')`, [userId, org.id]);
    expect((await post(`/accounts/${orgAccount}/faucet`, {}, cookie)).statusCode).toBe(200);
    expect((await post(`/accounts/${orgAccount}/faucet`, {}, other.cookie)).statusCode).toBe(403);
  });
});

describe('public views', () => {
  it('shows the testnet council', async () => {
    const c = (await get('/public/council')).json();
    expect(['forming', 'active']).toContain(c.phase);
    expect(c.seats).toHaveLength(3);
    expect(c.delays.scopeChange).toBe(7 * 86_400);
    expect(c.delays.custodianChange).toBe(7 * 86_400);
    expect([0, 2 * 86_400]).toContain(c.delays.accreditation);
  }, 60_000);
});

describe('repeated decisions', () => {
  it('tells a business every time it is sent back, and a person after every identity check, once each', async () => {
    const userId = (await db.query(`insert into users (email, name, email_verified_at) values ('again@example.org','Again', now()) returning id`)).rows[0].id as string;
    const orgId = (await db.query(`insert into organizations (kind, legal_name, country, status) values ('business','Again Ltd','GB','active') returning id`)).rows[0].id as string;
    await db.query('insert into memberships (user_id, org_id, role) values ($1,$2,$3)', [userId, orgId, 'owner']);
    const n = new Notifier(db, mailer, cfg.chain.contracts.registry, cfg.chain.contracts.token, ORIGIN);
    await n.businessDecision(orgId, false, 'Wrong address', new Date(1));
    await n.businessDecision(orgId, false, 'Wrong number', new Date(2));
    const result = (id: string) => db.query(
      `insert into verifications (user_id, external_user_id, provider, status, review) values ($1, $2, 'self', 'retry', $3)
       on conflict (external_user_id) do update set review = excluded.review`,
      [userId, `user-${userId}`, JSON.stringify({ verification_id: id })],
    );
    await result('v1');
    await n.identityResult(userId);
    await n.identityResult(userId); // Self redelivers
    await result('v2');
    await n.identityResult(userId);
    const kinds = (await db.query('select kind, body from notifications where user_id = $1 order by created_at', [userId])).rows;
    expect(kinds.map((k) => k.kind).sort()).toEqual(['business_returned', 'business_returned', 'identity_retry', 'identity_retry']);
    expect(kinds.some((k) => k.body.includes('Wrong number'))).toBe(true);
  });
});
