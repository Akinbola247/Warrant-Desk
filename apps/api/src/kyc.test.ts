import { randomBytes, randomUUID } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import { read } from '@warrant-desk/chain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import { Kyc, KycError } from './kyc.js';
import { Self, SelfApiError, type VerificationCompleted, WebhookSignatureError, documentCountry, signWebhook, subjectKeys } from './self.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const db = connect(url);
const cfg = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: 'https://app.example.org' });
const FLOW = randomUUID();
const SECRET = `whsec_${randomBytes(24).toString('base64')}`;
const selfCfg = { apiKey: 'sk_test_abc', flowId: FLOW, webhookSecret: SECRET, baseUrl: 'https://edge.dashboard.self.xyz' };
cfg.self = selfCfg;

beforeAll(async () => {
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
});
afterAll(() => db.end());

/** Self's REST API, answered from a session table, recording each request. */
function selfApi() {
  const calls: { method: string; url: string; auth: string; body?: Record<string, unknown> }[] = [];
  const sessions = new Map<string, { status: string; externalUuid: string }>();
  const fetchFn = (async (u: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method: init.method!, url: u, auth: (init.headers as Record<string, string>).Authorization, body });
    if (init.method === 'POST' && u.endsWith('/v1/sessions')) {
      const id = randomUUID();
      sessions.set(id, { status: 'pending', externalUuid: body.externalUuid });
      return Response.json({
        id, externalUuid: body.externalUuid, status: 'pending', flowVersionId: randomUUID(), verificationToken: 'verify_test_x',
        verificationUrl: `https://verify.self.xyz/s/${id}`, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600e3).toISOString(), completedAt: null,
      });
    }
    const s = sessions.get(u.split('/').pop()!);
    if (!s) return Response.json({ error: { code: 'not_found', message: 'session not found' } }, { status: 404 });
    return Response.json({ id: u.split('/').pop(), status: s.status, externalUuid: s.externalUuid, completedAt: null, expiresAt: new Date().toISOString() });
  }) as typeof fetch;
  return { calls, sessions, client: new Self(selfCfg, fetchFn) };
}

const completed = (externalUuid: string, over: Partial<VerificationCompleted> = {}): VerificationCompleted => ({
  type: 'verification.completed',
  verification_id: randomUUID(),
  external_uuid: externalUuid,
  flow_id: FLOW,
  environment: 'test',
  status: 'valid',
  proof_attributes: { minimumAge: 18, ofac: true, issuingState: 'GBR', nationality: 'GBR' },
  nullifier: `0x${randomBytes(16).toString('hex')}`,
  verified_at: new Date().toISOString(),
  ...over,
});

async function person(email: string) {
  const user = (await db.query(`insert into users (email, name) values ($1, 'Holder') returning id`, [email])).rows[0].id as string;
  const account = Keypair.random().publicKey();
  await db.query(`insert into accounts (address, user_id, status) values ($1, $2, 'deployed')`, [account, user]);
  return { user, account };
}

describe('Self client', () => {
  it('opens a session for the configured flow with a bearer key', async () => {
    const api = selfApi();
    const s = await api.client.createSession({ externalUuid: 'user-1', successUrl: 'https://a/ok', failureUrl: 'https://a/no' });
    expect(s.verificationUrl).toMatch(/^https:\/\/verify\.self\.xyz\//);
    expect(api.calls[0]).toMatchObject({ method: 'POST', url: 'https://edge.dashboard.self.xyz/v1/sessions', auth: 'Bearer sk_test_abc' });
    expect(api.calls[0].body).toMatchObject({ flowId: FLOW, externalUuid: 'user-1', successUrl: 'https://a/ok', failureUrl: 'https://a/no' });
    await expect(api.client.session(randomUUID())).rejects.toMatchObject({ status: 404 } satisfies Partial<SelfApiError>);
  });

  it('accepts only webhooks signed with the secret, within five minutes', () => {
    const c = new Self(selfCfg);
    const raw = JSON.stringify(completed('user-1'));
    const now = Date.now();
    const ts = Math.floor(now / 1000);
    const headers = { 'svix-id': 'msg_1', 'svix-timestamp': String(ts), 'svix-signature': `v1,AAAA ${signWebhook(SECRET, 'msg_1', ts, raw)}` };
    expect(c.verifyWebhook(Buffer.from(raw), headers, now)?.external_uuid).toBe('user-1');
    expect(() => c.verifyWebhook(Buffer.from(raw.replace('user-1', 'user-2')), headers, now)).toThrow(WebhookSignatureError);
    expect(() => c.verifyWebhook(Buffer.from(raw), { ...headers, 'svix-id': 'msg_2' }, now)).toThrow(WebhookSignatureError);
    expect(() => c.verifyWebhook(Buffer.from(raw), headers, now + 6 * 60_000)).toThrow(/tolerance/);
    const other = JSON.stringify({ type: 'verification.storage_committed', verification_id: 'v' });
    expect(c.verifyWebhook(Buffer.from(other), { ...headers, 'svix-signature': signWebhook(SECRET, 'msg_1', ts, other) }, now)).toBeUndefined();
  });

  it('treats a bare user id and the earlier user- prefix as the same subject', () => {
    const id = 'af716e9f-fa5c-4fe9-b4ad-0d8e49b43136';
    expect(subjectKeys(id)).toEqual([id, `user-${id}`]);
    expect(subjectKeys(`user-${id}`)).toEqual([`user-${id}`]);
  });

  it('records the issuing country, else nationality, as ISO alpha-2', () => {
    expect(documentCountry({ issuingState: 'NGA', nationality: 'GBR' })).toBe('NG');
    expect(documentCountry({ issuingState: 'D<<' })).toBe('DE');
    expect(documentCountry({ nationality: 'KEN' })).toBe('KE');
    expect(documentCountry({ issuingState: 'UNO' })).toBeUndefined();
    expect(documentCountry({})).toBeUndefined();
  });
});

describe('people, through Self', () => {
  it('approves on the signed result and records kind, tier and country on-chain', async () => {
    const { user, account } = await person('ada@example.org');
    const api = selfApi();
    const writes: { args: Record<string, unknown>; result: unknown }[] = [];
    const kyc = new Kyc(db, cfg, {
      self: api.client,
      // Simulate against the deployed policy: real encoding and auth checks, nothing submitted.
      writePolicy: async (method, args) => {
        writes.push({ args, result: await read(cfg.chain, cfg.chain.contracts.policy, method, args) });
        return 'simulated';
      },
    });

    const { url } = await kyc.start(user);
    expect(url).toMatch(/^https:\/\/verify\.self\.xyz\//);
    expect(api.calls[0].body).toMatchObject({ externalUuid: user, successUrl: 'https://app.example.org/verify?result=done' });

    // The session completes; until the webhook lands the person shows as pending.
    for (const s of api.sessions.values()) s.status = 'valid';
    await kyc.refreshOpen();
    expect((await kyc.status({ userId: user })).status).toBe('pending');

    const e = completed(user, { proof_attributes: { minimumAge: 18, ofac: true, issuingState: 'NGA', nationality: 'NGA' } });
    await kyc.handleWebhook(e);
    expect(await kyc.status({ userId: user })).toMatchObject({ status: 'approved', tier: 'full', country: 'NG', account, onchain_tx: 'simulated' });
    expect(writes).toHaveLength(1);
    expect(writes[0].args).toMatchObject({ account, kind: 0, tier: 1, country: 'NG' });

    // Redelivery changes nothing; a verified person cannot start again.
    await kyc.handleWebhook(e);
    expect(writes).toHaveLength(1);
    await expect(kyc.start(user)).rejects.toMatchObject({ status: 409 } satisfies Partial<KycError>);
  }, 120_000);

  it('asks again when Self no longer knows a session, without holding up anyone else', async () => {
    const stale = await person('stale@example.org');
    const fresh = await person('fresh@example.org');
    const api = selfApi();
    const kyc = new Kyc(db, cfg, { self: api.client, writePolicy: async () => 'unused' });
    await kyc.start(stale.user);
    await kyc.start(fresh.user);
    const [first, second] = [...api.sessions.keys()];
    // The first was opened with another key (Self answers 404); the second has finished.
    api.sessions.delete(first);
    api.sessions.get(second)!.status = 'valid';

    await kyc.refreshOpen();
    expect(await kyc.status({ userId: stale.user })).toMatchObject({ status: 'retry', reason: expect.stringMatching(/ran out of time/) });
    expect((await kyc.status({ userId: fresh.user })).status).toBe('pending');
    // Asking again opens a new session.
    expect((await kyc.start(stale.user)).url).toMatch(/^https:\/\/verify\.self\.xyz\//);
  });

  it('moves people verified at the basic tier to the full tier, and retries one whose write failed', async () => {
    const { user, account } = await person('basic@example.org');
    await db.query(
      `insert into verifications (user_id, external_user_id, provider, status, tier, country, account, onchain_at) values ($1, $2, 'self', 'approved', 'basic', 'GH', $3, now())`,
      [user, `user-${user}`, account],
    );
    const down = new Kyc(db, cfg, { writePolicy: async () => { throw new Error('network down'); } });
    expect(await down.raiseBasic()).toEqual({ raised: 0, failed: 1 });
    expect((await down.status({ userId: user })).tier).toBe('basic');

    const writes: Record<string, unknown>[] = [];
    const kyc = new Kyc(db, cfg, { writePolicy: async (_m, args) => (writes.push(args), 'tx-up') });
    expect(await kyc.raiseBasic()).toEqual({ raised: 1, failed: 0 });
    expect(writes).toEqual([expect.objectContaining({ account, kind: 0, tier: 1, country: 'GH' })]);
    expect(await kyc.status({ userId: user })).toMatchObject({ tier: 'full', onchain_tx: 'tx-up' });
    expect(await kyc.raiseBasic()).toEqual({ raised: 0, failed: 0 });
  });

  it('lets one document verify one account', async () => {
    const a = await person('first@example.org');
    const b = await person('second@example.org');
    const kyc = new Kyc(db, cfg, { self: selfApi().client, writePolicy: async () => 'tx' });
    await kyc.start(a.user);
    await kyc.start(b.user);
    const nullifier = '0xsame';
    await kyc.handleWebhook(completed(`user-${a.user}`, { nullifier }));
    await kyc.handleWebhook(completed(`user-${b.user}`, { nullifier }));
    expect((await kyc.status({ userId: a.user })).status).toBe('approved');
    expect(await kyc.status({ userId: b.user })).toMatchObject({ status: 'rejected', reason: expect.stringMatching(/already been used to verify another/) });
  });

  it('asks for another try on a failed check, and ignores other flows and environments', async () => {
    const { user } = await person('retry@example.org');
    const kyc = new Kyc(db, cfg, { self: selfApi().client, writePolicy: async () => 'tx' });
    await kyc.start(user);
    await kyc.handleWebhook(completed(`user-${user}`, { status: 'invalid', nullifier: null, reason: 'ofac' }));
    expect(await kyc.status({ userId: user })).toMatchObject({ status: 'retry', reason: expect.stringMatching(/sanctions list/) });

    await kyc.handleWebhook(completed(`user-${user}`, { flow_id: randomUUID() }));
    await kyc.handleWebhook(completed(`user-${user}`, { environment: 'live' }));
    expect((await kyc.status({ userId: user })).status).toBe('retry');

    // A document whose country Self did not reveal waits for the operator.
    await kyc.start(user);
    await kyc.handleWebhook(completed(`user-${user}`, { proof_attributes: { minimumAge: 18, ofac: true } }));
    expect((await kyc.status({ userId: user })).status).toBe('on_hold');
  });

  it('ignores webhooks for people who are not ours', async () => {
    const kyc = new Kyc(db, cfg, { self: selfApi().client, writePolicy: async () => 'x' });
    await expect(kyc.handleWebhook(completed('someone-else'))).resolves.toBeUndefined();
  });
});

describe('businesses, through the compliance desk', () => {
  it('reviews a registration submitted by a verified officer, and records the business on-chain', async () => {
    const owner = await person('owner@acme.example');
    const desk = await person('desk@operator.example');
    const org = (await db.query(`insert into organizations (kind, legal_name, country) values ('business', 'Acme Payroll Ltd', 'KE') returning id`)).rows[0].id as string;
    const orgAccount = Keypair.random().publicKey();
    await db.query(`insert into accounts (address, org_id, status) values ($1, $2, 'deployed')`, [orgAccount, org]);
    const writes: Record<string, unknown>[] = [];
    const kyc = new Kyc(db, cfg, { self: selfApi().client, writePolicy: async (_m, args) => (writes.push(args), 'tx-biz') });
    const details = { registrationNumber: 'PVT-2026-118', registry: 'Business Registration Service, Kenya', address: '12 Moi Avenue, Nairobi' };

    // Someone who has not verified themselves may send a business too; the desk is told.
    const founder = await person('founder@brightwater.example');
    const other = (await db.query(`insert into organizations (kind, legal_name, country) values ('business', 'Brightwater Ltd', 'KE') returning id`)).rows[0].id as string;
    await kyc.submitBusiness(other, founder.user, details);
    expect(await kyc.pendingBusinesses()).toEqual([expect.objectContaining({ org_id: other, submitter_verified: false, submitter_country: null })]);
    await db.query('delete from verifications where org_id = $1', [other]);

    await kyc.start(owner.user);
    await kyc.handleWebhook(completed(`user-${owner.user}`));

    await kyc.submitBusiness(org, owner.user, details);
    await expect(kyc.submitBusiness(org, owner.user, details)).rejects.toThrow(/already verified or under review/);
    expect(await kyc.pendingBusinesses()).toEqual([expect.objectContaining({ org_id: org, legal_name: 'Acme Payroll Ltd', submitter_verified: true, submitter_country: 'GB' })]);

    await expect(kyc.reviewBusiness(org, desk.user, false)).rejects.toThrow(/must correct/);
    await kyc.reviewBusiness(org, desk.user, false, 'The registration number does not match the registry extract.');
    expect(await kyc.status({ orgId: org })).toMatchObject({ status: 'retry', reason: expect.stringMatching(/does not match/) });

    await kyc.submitBusiness(org, owner.user, { ...details, registrationNumber: 'PVT-2026-119' });
    expect(await kyc.reviewBusiness(org, desk.user, true)).toBe('tx-biz');
    expect(await kyc.status({ orgId: org })).toMatchObject({ status: 'approved', tier: 'full', country: 'KE', account: orgAccount });
    expect(writes.at(-1)).toMatchObject({ account: orgAccount, kind: 1, tier: 1, country: 'KE' });
    expect(await kyc.pendingBusinesses()).toEqual([]);
  });
});

describe('people, through the compliance desk when Self is not set up', () => {
  it('takes requests only without Self, and records an approval on-chain like Self does', async () => {
    const ada = await person('ada.desk@example.org');
    const desk = await person('checker@operator.example');
    const writes: { args: Record<string, unknown>; result: unknown }[] = [];
    const noSelf = { ...cfg, self: undefined };
    const kyc = new Kyc(db, noSelf, {
      writePolicy: async (method, args) => {
        writes.push({ args, result: await read(cfg.chain, cfg.chain.contracts.policy, method, args) });
        return 'tx-desk';
      },
    });
    expect(kyc.personMethod).toBe('desk');
    expect(await kyc.status({ userId: ada.user })).toMatchObject({ status: 'not_started', method: 'desk' });
    // A server with Self never takes desk requests.
    await expect(new Kyc(db, cfg, { self: selfApi().client }).requestDesk(ada.user, 'NG')).rejects.toMatchObject({ status: 409 });

    await kyc.requestDesk(ada.user, 'NG');
    await expect(kyc.requestDesk(ada.user, 'NG')).rejects.toThrow(/already verified or waiting/);
    expect(await kyc.pendingPeople()).toEqual([expect.objectContaining({ user_id: ada.user, email: 'ada.desk@example.org', country: 'NG' })]);

    await expect(kyc.reviewPerson(ada.user, ada.user, true)).rejects.toMatchObject({ status: 403 });
    await expect(kyc.reviewPerson(ada.user, desk.user, false)).rejects.toThrow(/must do/);
    await kyc.reviewPerson(ada.user, desk.user, false, 'Reply to our email to book a video call.');
    expect(await kyc.status({ userId: ada.user })).toMatchObject({ status: 'retry', reason: expect.stringMatching(/video call/), by: 'desk' });
    expect(writes).toHaveLength(0);

    await kyc.requestDesk(ada.user, 'GH');
    expect(await kyc.reviewPerson(ada.user, desk.user, true)).toBe('tx-desk');
    expect(await kyc.status({ userId: ada.user })).toMatchObject({ status: 'approved', tier: 'full', country: 'GH', account: ada.account, by: 'desk' });
    expect(writes[0].args).toMatchObject({ account: ada.account, kind: 0, tier: 1, country: 'GH' });
    expect(await kyc.pendingPeople()).toEqual([]);
    await expect(kyc.reviewPerson(ada.user, desk.user, true)).rejects.toMatchObject({ status: 404 });
  }, 120_000);
});
