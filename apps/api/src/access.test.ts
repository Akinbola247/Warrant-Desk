/**
 * On testnet, end to end: an officer of a business is given access to its
 * account by the officer who created it, and then runs the account with
 * their own passkey.
 *
 *  - The creator adds two rules to the account, scoped to the token and to
 *    USDC, each holding only the officer's passkey, and seals the account's
 *    spending key to the officer's sealing key.
 *  - The API records the access only after checking the rules on-chain.
 *  - The officer opens the sealed key and registers the business's
 *    confidential balance with a real proof, signing under their rules.
 *  - The officer cannot manage the account itself.
 *  - Removing the rules on-chain lets the API forget the access.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { type Assertion, anchorFor, invoke, read, scopedRules, signWithPasskey, tokenCalls } from '@warrant-desk/chain';
import {
  Prover, box, initCrypto, keysFromPasskey, openAccountKey, registerInputs, registerPayload, sealingKeypair, shareAccountKey,
} from '@warrant-desk/sdk';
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
const kycSecret = secret('wd-kyc');
const cfg = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: ORIGIN, RELAYER_SECRETS: relayerSecrets, KYC_SERVICE_SECRET: kycSecret });
const active = await read<number>(cfg.chain, cfg.chain.contracts.registry, 'phase').then((p) => p === 1).catch(() => false);
const TOKEN = cfg.chain.contracts.token;
const USDC = cfg.chain.contracts.usdc;

const db = connect(url);
const sent: Mail[] = [];
const mailer: Mailer = { configured: true, send: async (m) => void sent.push(m) };
let app: Awaited<ReturnType<typeof buildServer>>;
let prover: Prover;
const req = createRequire(import.meta.url);
const circuit = (n: string) => JSON.parse(readFileSync(req.resolve(`@warrant-desk/sdk/circuits/${n}.json`), 'utf8'));

beforeAll(async () => {
  if (!active || !relayerSecrets || !kycSecret) return;
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
  app = await buildServer({ db, cfg, mailer });
  await initCrypto();
  prover = new Prover({ register: circuit('register'), withdraw: circuit('withdraw'), transfer: circuit('transfer') });
});
afterAll(async () => {
  await app?.close();
  await prover?.destroy();
  await db.end();
});

const inject = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, cookie: string, payload?: object) =>
  app.inject({ method, url: path, payload, headers: { cookie } });

async function until<T>(f: () => Promise<T | undefined>, ms = 120_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 2000));
  }
}

interface Person {
  userId: string;
  device: SoftAuthenticator;
  cookie: string;
  credentialId: string;
}

async function signUp(name: string): Promise<Person> {
  const device = new SoftAuthenticator('app.warrantdesk.test', ORIGIN);
  const email = `${name.toLowerCase()}-${Date.now()}@example.org`;
  await app.inject({ method: 'POST', url: '/auth/email-code', payload: { email } });
  const code = /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1];
  const opts = (await app.inject({ method: 'POST', url: '/auth/register/options', payload: { email, name, code } })).json();
  const res = await app.inject({ method: 'POST', url: '/auth/register', payload: { challengeId: opts.challengeId, response: device.create(opts.options) } });
  const c = res.cookies.find((x) => x.name === 'wd_session')!;
  return { userId: res.json().userId, device, cookie: `wd_session=${c.value}`, credentialId: device.credentialId.toString('base64url') };
}

interface AccountView {
  address: string;
  status: string;
  key_data: string;
  credential_id: string;
  rules?: Record<string, number> | null;
  sealed_key?: box.Sealed | null;
}

const orgAccount = async (p: Person, orgId: string): Promise<AccountView> =>
  (await inject('GET', '/me', p.cookie)).json().accounts.find((a: { org_id: string }) => a.org_id === orgId);

/** What `relay()` does in the browser, as `by`, with `account` as /me shows it to them. */
async function relay(by: Person, account: AccountView, call: { contract: string; fn: string; args: xdr.ScVal[] }) {
  const body = { contract: call.contract, fn: call.fn, args: call.args.map((a) => a.toXDR('base64')) };
  const prep = await inject('POST', '/relay/prepare', by.cookie, body);
  if (prep.statusCode !== 200) return prep;
  const { auth, validUntilLedger } = prep.json();
  const signer = { account: account.address, verifier: cfg.chain.contracts.webauthnVerifier, keyData: Buffer.from(account.key_data, 'base64') };
  const assert = async (challenge: Uint8Array): Promise<Assertion> => {
    const r = by.device.get({ challenge: Buffer.from(challenge).toString('base64url') }).response;
    return { authenticatorData: Buffer.from(r.authenticatorData, 'base64url'), clientDataJSON: Buffer.from(r.clientDataJSON, 'base64url'), signature: Buffer.from(r.signature, 'base64url') };
  };
  const ruleFor = account.rules ? scopedRules(account.rules) : undefined;
  const signed = [];
  for (const a of auth as string[]) {
    signed.push((await signWithPasskey(xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64'), signer, assert, validUntilLedger, cfg.chain.networkPassphrase, ruleFor)).toXDR('base64'));
  }
  return inject('POST', '/relay/submit', by.cookie, { ...body, auth: signed });
}

const officerRule = (contract: string, keyData: Buffer, name: string) => ({
  contract: '', // the account itself; set by the caller
  fn: 'add_context_rule',
  args: [
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('CallContract'), new Address(contract).toScVal()]),
    nativeToScVal(name, { type: 'string' }),
    xdr.ScVal.scvVoid(),
    xdr.ScVal.scvVec([xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('External'), new Address(cfg.chain.contracts.webauthnVerifier).toScVal(), xdr.ScVal.scvBytes(keyData)])]),
    xdr.ScVal.scvMap([]),
  ],
});

describe.skipIf(!active || !relayerSecrets || !kycSecret)("officers' access to a business account on testnet", () => {
  let founder: Person;
  let officer: Person;
  let orgId: string;
  let account: AccountView;
  const founderKeys = () => keysFromPasskey(new Uint8Array(32).fill(7), TOKEN, account.address);
  const officerRoot = crypto.getRandomValues(new Uint8Array(32));
  const rules: Record<string, number> = {};

  it('sets up a verified business whose account its founder created', async () => {
    founder = await signUp('Founder');
    officer = await signUp('Officer');
    orgId = (await db.query(`insert into organizations (kind, legal_name, country, status) values ('business', 'Access Test Ltd', 'GB', 'active') returning id`)).rows[0].id;
    await db.query(`insert into memberships (user_id, org_id, role) values ($1, $3, 'owner'), ($2, $3, 'officer')`, [founder.userId, officer.userId, orgId]);
    expect((await inject('POST', `/orgs/${orgId}/account`, founder.cookie, {})).statusCode).toBe(200);
    account = await until(async () => {
      const a = await orgAccount(founder, orgId);
      return a?.status === 'deployed' ? a : undefined;
    });
    const kyc = (await import('@stellar/stellar-sdk')).Keypair.fromSecret(kycSecret);
    await invoke(cfg.chain, cfg.chain.contracts.policy, kyc, 'set_verified', { account: account.address, kind: 1, tier: 1, country: 'GB', operator: kyc.publicKey() });
  }, 300_000);

  it('lets the officer publish a sealing key for their passkey, once', async () => {
    const pub = Buffer.from(sealingKeypair(officerRoot).publicKey).toString('base64');
    const path = `/me/passkeys/${officer.credentialId}/sealing-key`;
    expect((await inject('PUT', path, officer.cookie, { publicKey: pub })).statusCode).toBe(200);
    expect((await inject('PUT', path, officer.cookie, { publicKey: pub })).statusCode).toBe(200);
    expect((await inject('PUT', path, officer.cookie, { publicKey: Buffer.alloc(32, 1).toString('base64') })).statusCode).toBe(409);
    expect((await inject('PUT', `/me/passkeys/${founder.credentialId}/sealing-key`, officer.cookie, { publicKey: pub })).statusCode).toBe(404);
  });

  it('records access only once the rules on the account hold the officer\'s passkey', async () => {
    const access = (await inject('GET', `/orgs/${orgId}/access`, founder.cookie)).json();
    const me = access.members.find((m: { userId: string }) => m.userId === officer.userId);
    const keyData = Buffer.from(me.passkeys[0].keyData, 'base64');
    const bank = anchorFor(cfg.chain.networkPassphrase)?.webAuthContract;
    expect(access.scope.sort()).toEqual([TOKEN, USDC, ...(bank ? [bank] : [])].sort());

    // Claiming rules before adding them is refused.
    const early = await inject('POST', `/orgs/${orgId}/access`, founder.cookie, { userId: officer.userId, credentialId: officer.credentialId, rules: { [TOKEN]: 1, [USDC]: 2 }, sealedKey: { epk: 'a', nonce: 'b', ciphertext: 'c' } });
    expect(early.statusCode, early.body).toBe(400);

    for (const [contract, name] of [[TOKEN, 'officer pay'], [USDC, 'officer usdc'], ...(bank ? [[bank, 'officer bank']] : [])] as [string, string][]) {
      const res = await relay(founder, account, { ...officerRule(contract, keyData, name), contract: account.address });
      expect(res.statusCode, res.body).toBe(200);
      rules[contract] = (scValToNative(xdr.ScVal.fromXDR(res.json().returnValue, 'base64')) as { id: number }).id;
    }
    const sealedKey = shareAccountKey(founderKeys(), Buffer.from(me.sealingKey ?? Buffer.from(sealingKeypair(officerRoot).publicKey).toString('base64'), 'base64'), account.address, officer.credentialId);
    const res = await inject('POST', `/orgs/${orgId}/access`, founder.cookie, { userId: officer.userId, credentialId: officer.credentialId, rules, sealedKey });
    expect(res.statusCode, res.body).toBe(200);

    const seen = await orgAccount(officer, orgId);
    expect(seen.credential_id).toBe(officer.credentialId);
    expect(Buffer.from(seen.key_data, 'base64').equals(keyData)).toBe(true);
    expect(seen.rules).toEqual(rules);
    expect(openAccountKey(officerRoot, seen.sealed_key!, account.address, officer.credentialId, TOKEN).sk).toBe(founderKeys().sk);
  }, 300_000);

  it('lets the officer register the business balance with the shared key and their own passkey', async () => {
    const seen = await orgAccount(officer, orgId);
    const keys = openAccountKey(officerRoot, seen.sealed_key!, account.address, officer.credentialId, TOKEN);
    const proof = await prover.prove('register', registerInputs(keys, account.address));
    const res = await relay(officer, seen, tokenCalls(TOKEN).register(account.address, cfg.chain.auditorId, registerPayload(keys), proof));
    expect(res.statusCode, res.body).toBe(200);
    // The balance the token now holds for the business is under the key the officer opened.
    const onChain = await read<Record<string, unknown>>(cfg.chain, TOKEN, 'confidential_balance', { account: account.address });
    expect(onChain).toBeTruthy();
  }, 300_000);

  it('does not let the officer manage the account itself', async () => {
    const seen = await orgAccount(officer, orgId);
    const rename = { contract: account.address, fn: 'update_context_rule_name', args: [nativeToScVal(0, { type: 'u32' }), nativeToScVal('mine', { type: 'string' })] };
    // Officers may not even have the call sponsored; were it signed, no rule of theirs covers the account.
    const res = await relay(officer, seen, rename).catch((e: Error) => ({ statusCode: 0, body: e.message }));
    expect(res.statusCode).not.toBe(200);
    expect((await read<{ name: string }>(cfg.chain, account.address, 'get_context_rule', { context_rule_id: 0 })).name).toBe('owner');
  }, 120_000);

  it('forgets the access only after the rules are removed on-chain', async () => {
    expect((await inject('DELETE', `/orgs/${orgId}/access/${officer.userId}`, founder.cookie)).statusCode).toBe(409);
    // The API finds the officer's rules on the account itself.
    const found = (await inject('GET', `/orgs/${orgId}/access/${officer.userId}/rules`, founder.cookie)).json().rules;
    expect(Object.fromEntries(found.map((r: { contract: string; id: number }) => [r.contract, r.id]))).toEqual(rules);
    for (const id of Object.values(rules)) {
      const res = await relay(founder, account, { contract: account.address, fn: 'remove_context_rule', args: [nativeToScVal(id, { type: 'u32' })] });
      expect(res.statusCode, res.body).toBe(200);
    }
    expect((await inject('DELETE', `/orgs/${orgId}/access/${officer.userId}`, founder.cookie)).statusCode).toBe(200);
    const seen = await orgAccount(officer, orgId);
    expect(seen.rules ?? null).toBeNull();
    expect(seen.credential_id).toBe(founder.credentialId);
  }, 300_000);
});
