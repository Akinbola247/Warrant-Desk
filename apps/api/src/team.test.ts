/**
 * On testnet, end to end: a business's team.
 *
 *  - The founder installs the team policy on the account's owner rule and
 *    adds two officers to that rule as delegated signers (their own passkey
 *    accounts), one of them with an end to their access.
 *  - The API records each officer's access only after checking the team on-chain.
 *  - An officer cannot change the account alone.
 *  - At a threshold of two, the founder cannot either; the founder and an
 *    officer, each signing the same entry with their own passkey, can.
 *  - An officer signs in to the bank anchor for the business (SEP-45) with
 *    the one narrow rule a member holds with their own passkey, which ends
 *    with their access: an anchor takes only the account's own entry, so the
 *    approval of the officer's own account cannot travel with it.
 *  - Taking an officer off the team lets the API forget their access.
 */
import { execFileSync } from 'node:child_process';
import { Address, scValToNative, xdr } from '@stellar/stellar-sdk';
import {
  AnchorClient, type Assertion, NO_END, anchorFor, delegatedSigner, mergeSigned, read, readTeam, rpcServer, signAsMember, signWithPasskey,
  signedBy, simulate, teamParams, teamSetup,
} from '@warrant-desk/chain';
import { box, initCrypto, sealingKeypair, shareAccountKey, keysFromPasskey } from '@warrant-desk/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import type { Mail, Mailer } from './mailer.js';
import { buildServer } from './server.js';
import { SoftAuthenticator } from './test/authenticator.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const ORIGIN = 'https://app.warrantdesk.test';
const secret = (name: string) => {
  try {
    return execFileSync('/usr/local/bin/stellar', ['keys', 'secret', name]).toString().trim();
  } catch {
    return '';
  }
};
const relayerSecrets = [1, 2, 3].map((i) => secret(`wd-relay-${i}`)).filter(Boolean).join(',');
const cfg = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: ORIGIN, RELAYER_SECRETS: relayerSecrets });
const TEAM = cfg.chain.contracts.team;
const anchorConfig = anchorFor(cfg.chain.networkPassphrase);

const db = connect(url);
const sent: Mail[] = [];
const mailer: Mailer = { configured: true, send: async (m) => void sent.push(m) };
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  if (!relayerSecrets || !TEAM) return;
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
  app = await buildServer({ db, cfg, mailer });
  await initCrypto();
});
afterAll(async () => {
  await app?.close();
  await db.end();
});

const inject = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, cookie: string, payload?: object) =>
  app.inject({ method, url: path, payload, headers: { cookie } });

async function until<T>(f: () => Promise<T | undefined>, ms = 180_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 2000));
  }
}

interface AccountView {
  address: string;
  status: string;
  org_id: string | null;
  key_data: string;
  credential_id: string;
  member?: string | null;
  valid_until?: string | number | null;
}

interface Person {
  userId: string;
  device: SoftAuthenticator;
  cookie: string;
  credentialId: string;
  root: Uint8Array;
  own: AccountView;
}

const accountsOf = async (p: Pick<Person, 'cookie'>): Promise<AccountView[]> => (await inject('GET', '/me', p.cookie)).json().accounts;

async function signUp(name: string): Promise<Person> {
  const device = new SoftAuthenticator('app.warrantdesk.test', ORIGIN);
  const email = `${name.toLowerCase()}-${Date.now()}@example.org`;
  await app.inject({ method: 'POST', url: '/auth/email-code', payload: { email } });
  const code = /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1];
  const opts = (await app.inject({ method: 'POST', url: '/auth/register/options', payload: { email, name, code } })).json();
  const res = await app.inject({ method: 'POST', url: '/auth/register', payload: { challengeId: opts.challengeId, response: device.create(opts.options) } });
  const c = res.cookies.find((x) => x.name === 'wd_session')!;
  const cookie = `wd_session=${c.value}`;
  const own = await until(async () => (await accountsOf({ cookie })).find((a) => !a.org_id && a.status === 'deployed'));
  return { userId: res.json().userId, device, cookie, credentialId: device.credentialId.toString('base64url'), root: crypto.getRandomValues(new Uint8Array(32)), own };
}

const assertWith = (p: Person) => async (challenge: Uint8Array): Promise<Assertion> => {
  const r = p.device.get({ challenge: Buffer.from(challenge).toString('base64url') }).response;
  return { authenticatorData: Buffer.from(r.authenticatorData, 'base64url'), clientDataJSON: Buffer.from(r.clientDataJSON, 'base64url'), signature: Buffer.from(r.signature, 'base64url') };
};
const passkeyOf = (p: Person, account: string) => ({ account, verifier: cfg.chain.contracts.webauthnVerifier, keyData: Buffer.from(p.own.key_data, 'base64') });

type Call = { contract: string; fn: string; args: xdr.ScVal[] };
const body = (call: Call) => ({ contract: call.contract, fn: call.fn, args: call.args.map((a) => a.toXDR('base64')) });

async function prepare(by: Person, call: Call) {
  const res = await inject('POST', '/relay/prepare', by.cookie, body(call));
  expect(res.statusCode, res.body).toBe(200);
  const { auth, validUntilLedger } = res.json() as { auth: string[]; validUntilLedger: number };
  expect(auth).toHaveLength(1);
  return { entry: xdr.SorobanAuthorizationEntry.fromXDR(auth[0], 'base64'), validUntilLedger };
}
const submit = (by: Person, call: Call, entries: xdr.SorobanAuthorizationEntry[]) =>
  inject('POST', '/relay/submit', by.cookie, { ...body(call), auth: entries.map((e) => e.toXDR('base64')) });

/** The founder alone, with the passkey on the owner rule. */
async function asFounder(founder: Person, account: string, call: Call) {
  const { entry, validUntilLedger } = await prepare(founder, call);
  const signed = await signWithPasskey(entry, passkeyOf(founder, account), assertWith(founder), validUntilLedger, cfg.chain.networkPassphrase);
  return submit(founder, call, [signed]);
}

/** An officer alone, through their own account. */
async function asMember(officer: Person, call: Call) {
  const { entry, validUntilLedger } = await prepare(officer, call);
  const s = await signAsMember(entry, passkeyOf(officer, officer.own.address), assertWith(officer), validUntilLedger, cfg.chain.networkPassphrase);
  return submit(officer, call, [s.entry, s.delegate]);
}

const u32 = (n: number) => xdr.ScVal.scvU32(n);
const addr = (a: string) => new Address(a).toScVal();
const latestLedger = async () => (await rpcServer(cfg.chain).getLatestLedger()).sequence;

describe.skipIf(!relayerSecrets || !TEAM)("a business's team on testnet", () => {
  let founder: Person;
  let alice: Person;
  let bob: Person;
  let orgId: string;
  let business: string;
  let bobUntil: number;
  const bankRules: Record<string, Record<string, number>> = {};
  // Through the account's `execute`: the account calls the policy itself, so the policy is not
  // re-entered while the account checks who signed.
  const teamCall = (fn: string, args: xdr.ScVal[]): Call => ({
    contract: business,
    fn: 'execute',
    args: [addr(TEAM!), xdr.ScVal.scvSymbol(fn), xdr.ScVal.scvVec([addr(business), u32(0), ...args])],
  });

  it('sets up a business whose founder created its account', async () => {
    [founder, alice, bob] = await Promise.all([signUp('Founder'), signUp('Alice'), signUp('Bob')]);
    orgId = (await db.query(`insert into organizations (kind, legal_name, country, status) values ('business', 'Team Test Ltd', 'GB', 'active') returning id`)).rows[0].id;
    await db.query(`insert into memberships (user_id, org_id, role) values ($1, $4, 'owner'), ($2, $4, 'officer'), ($3, $4, 'officer')`, [founder.userId, alice.userId, bob.userId, orgId]);
    expect((await inject('POST', `/orgs/${orgId}/account`, founder.cookie, {})).statusCode).toBe(200);
    business = (await until(async () => (await accountsOf(founder)).find((a) => a.org_id === orgId && a.status === 'deployed'))).address;
  }, 400_000);

  it('installs the team policy on the owner rule', async () => {
    const setup = teamSetup('business', business, cfg.chain.contracts, anchorConfig?.webAuthContract);
    const res = await asFounder(founder, business, { contract: business, fn: 'add_policy', args: [u32(0), addr(TEAM!), teamParams(setup)] });
    expect(res.statusCode, res.body).toBe(200);
    const team = await readTeam(cfg.chain, TEAM!, business);
    expect(team).toMatchObject({ threshold: 1, members: [] });
    expect(team!.scope).toContain(cfg.chain.contracts.token);
    const access = (await inject('GET', `/orgs/${orgId}/access`, founder.cookie)).json();
    expect(access.teams).toBe(true);
    expect(access.team.threshold).toBe(1);
  }, 120_000);

  it('records an officer only once the team on the account holds their own account', async () => {
    // Each officer publishes a sealing key for the passkey that opens their account.
    for (const p of [alice, bob]) {
      const res = await inject('PUT', `/me/passkeys/${p.credentialId}/sealing-key`, p.cookie, { publicKey: Buffer.from(sealingKeypair(p.root).publicKey).toString('base64') });
      expect(res.statusCode).toBe(200);
    }
    const founderKeys = keysFromPasskey(new Uint8Array(32).fill(7), cfg.chain.contracts.token, business);
    const sealed = (p: Person): box.Sealed => shareAccountKey(founderKeys, sealingKeypair(p.root).publicKey, business, p.credentialId);
    const grant = (p: Person, validUntil: number | null) =>
      inject('POST', `/orgs/${orgId}/access`, founder.cookie, {
        userId: p.userId, credentialId: p.credentialId, member: p.own.address, validUntil, sealedKey: sealed(p), rules: bankRules[p.userId] ?? {},
      });
    const bankRule = async (p: Person, validUntil: number | null) => {
      if (!anchorConfig) return;
      const r = await asFounder(founder, business, {
        contract: business,
        fn: 'add_context_rule',
        args: [
          xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('CallContract'), addr(anchorConfig.webAuthContract)]),
          xdr.ScVal.scvString(`m-${p.credentialId.slice(0, 6)}-bank`),
          validUntil === null ? xdr.ScVal.scvVoid() : u32(validUntil),
          xdr.ScVal.scvVec([xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('External'), addr(cfg.chain.contracts.webauthnVerifier), xdr.ScVal.scvBytes(Buffer.from(p.own.key_data, 'base64'))])]),
          xdr.ScVal.scvMap([]),
        ],
      });
      expect(r.statusCode, r.body).toBe(200);
      const id = Number((scValToNative(xdr.ScVal.fromXDR(r.json().returnValue, 'base64')) as { id: number }).id);
      bankRules[p.userId] = { [anchorConfig.webAuthContract]: id };
    };

    expect((await grant(alice, null)).statusCode).toBe(400);
    const addSigner = (p: Person): Call => ({ contract: business, fn: 'add_signer', args: [u32(0), delegatedSigner(p.own.address)] });
    let res = await asFounder(founder, business, addSigner(alice));
    expect(res.statusCode, res.body).toBe(200);
    // Bob's access ends: the end is set first, so it applies from the start.
    bobUntil = (await latestLedger()) + 3 * 17_280;
    res = await asFounder(founder, business, teamCall('set_end', [delegatedSigner(bob.own.address), u32(bobUntil)]));
    expect(res.statusCode, res.body).toBe(200);
    res = await asFounder(founder, business, addSigner(bob));
    expect(res.statusCode, res.body).toBe(200);
    await bankRule(alice, null);
    await bankRule(bob, bobUntil);

    // A different end than the account's is refused; the right one is recorded.
    expect((await grant(bob, bobUntil + 1)).statusCode).toBe(400);
    expect((await grant(bob, bobUntil)).statusCode).toBe(200);
    res = await grant(alice, null);
    expect(res.statusCode, res.body).toBe(200);

    const team = await readTeam(cfg.chain, TEAM!, business);
    expect(team!.members).toEqual(expect.arrayContaining([{ address: alice.own.address, validUntil: NO_END }, { address: bob.own.address, validUntil: bobUntil }]));
    const seen = (await accountsOf(alice)).find((a) => a.org_id === orgId)!;
    expect(seen.member).toBe(alice.own.address);
    expect(seen.credential_id).toBe(alice.credentialId);
  }, 300_000);

  it('does not let an officer change the account alone', async () => {
    const res = await asMember(alice, teamCall('set_threshold', [u32(1)])).catch((e: Error) => ({ statusCode: 0, body: e.message }));
    expect(res.statusCode).not.toBe(200);
  }, 120_000);

  it('at a threshold of two, takes the founder and an officer signing the same entry', async () => {
    let res = await asFounder(founder, business, teamCall('set_threshold', [u32(2)]));
    expect(res.statusCode, res.body).toBe(200);
    expect((await readTeam(cfg.chain, TEAM!, business))!.threshold).toBe(2);

    // The founder alone no longer can.
    res = await asFounder(founder, business, teamCall('set_threshold', [u32(1)])).catch((e: Error) => ({ statusCode: 0, body: e.message }) as never);
    expect(res.statusCode).not.toBe(200);

    // Each signs the same prepared entry on their own device; the signatures are put together.
    const call = teamCall('set_threshold', [u32(1)]);
    const { entry, validUntilLedger } = await prepare(founder, call);
    const byFounder = await signWithPasskey(entry, passkeyOf(founder, business), assertWith(founder), validUntilLedger, cfg.chain.networkPassphrase);
    const byAlice = await signAsMember(entry, passkeyOf(alice, alice.own.address), assertWith(alice), validUntilLedger, cfg.chain.networkPassphrase);
    const both = mergeSigned(byFounder, byAlice.entry);
    expect(signedBy(both)).toEqual({ admin: true, members: [alice.own.address] });
    res = await submit(alice, call, [both, byAlice.delegate]);
    expect(res.statusCode, res.body).toBe(200);
    expect((await readTeam(cfg.chain, TEAM!, business))!.threshold).toBe(1);
  }, 300_000);

  it.skipIf(!anchorConfig)('lets an officer sign in to the bank anchor for the business', async () => {
    const anchor = await AnchorClient.connect(anchorConfig!);
    const { entries, mine } = await anchor.challenge(business, cfg.chain.networkPassphrase);
    const rule = bankRules[bob.userId][anchorConfig!.webAuthContract];
    const signed = await signWithPasskey(mine, passkeyOf(bob, business), assertWith(bob), (await latestLedger()) + 60, cfg.chain.networkPassphrase, () => rule);
    const token = await anchor.token(entries.map((e) => (e === mine ? signed : e)));
    expect(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub).toBe(business);
  }, 120_000);

  it('forgets an officer only after they are off the team', async () => {
    expect((await inject('DELETE', `/orgs/${orgId}/access/${bob.userId}`, founder.cookie)).statusCode).toBe(409);
    const id = await read<number>(cfg.chain, business, 'get_signer_id', { signer: { tag: 'Delegated', values: [bob.own.address] } }).catch(async () =>
      Number(scValToNative((await simulate(cfg.chain, business, 'get_signer_id', [delegatedSigner(bob.own.address)]))!)),
    );
    let res = await asFounder(founder, business, { contract: business, fn: 'remove_signer', args: [u32(0), u32(id)] });
    expect(res.statusCode, res.body).toBe(200);
    // Still holding the bank rule: not forgotten yet.
    expect((await inject('DELETE', `/orgs/${orgId}/access/${bob.userId}`, founder.cookie)).statusCode).toBe(anchorConfig ? 409 : 200);
    for (const rule of Object.values(bankRules[bob.userId] ?? {})) {
      res = await asFounder(founder, business, { contract: business, fn: 'remove_context_rule', args: [u32(rule)] });
      expect(res.statusCode, res.body).toBe(200);
    }
    expect((await inject('DELETE', `/orgs/${orgId}/access/${bob.userId}`, founder.cookie)).statusCode).toBe(200);
    const rule = await read<{ signers: { tag: string; values: unknown[] }[] }>(cfg.chain, business, 'get_context_rule', { context_rule_id: 0 });
    expect(rule.signers.some((x) => x.tag === 'Delegated' && x.values[0] === bob.own.address)).toBe(false);
    expect(rule.signers.some((x) => x.tag === 'Delegated' && x.values[0] === alice.own.address)).toBe(true);
  }, 300_000);
});
