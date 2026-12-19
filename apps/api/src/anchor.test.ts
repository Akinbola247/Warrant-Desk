/**
 * On testnet, end to end, against SDF's test anchor: a person's passkey
 * account signs in to the anchor (SEP-45), takes a bank deposit (SEP-24)
 * that arrives as USDC, then withdraws to a bank: the relayer pays for the
 * USDC transfer to the anchor's muxed address only after the anchor confirms
 * it is waiting for exactly that payment, and the anchor completes it.
 *
 * The test anchor's own page is a form; here its two calls are made
 * directly, playing the person's part in that form.
 */
import { execFileSync } from 'node:child_process';
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { AnchorClient, type Assertion, anchorFor, signWithPasskey, simulate, stroopsOf, withdrawDestination } from '@warrant-desk/chain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import type { Mail, Mailer } from './mailer.js';
import { buildServer } from './server.js';
import { SoftAuthenticator } from './test/authenticator.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const ORIGIN = 'https://app.warrantdesk.test';
/** The test anchor's reference server: what its form page calls. */
const FORM_SERVER = 'https://anchor-reference-server-testanchor.stellar.org';
const relayerSecrets = (() => {
  try {
    return [1, 2, 3].map((i) => execFileSync('/usr/local/bin/stellar', ['keys', 'secret', `wd-relay-${i}`]).toString().trim()).join(',');
  } catch {
    return '';
  }
})();

const db = connect(url);
const cfg = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: ORIGIN, RELAYER_SECRETS: relayerSecrets });
const sent: Mail[] = [];
const mailer: Mailer = { configured: true, send: async (m) => void sent.push(m) };
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
  app = await buildServer({ db, cfg, mailer });
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const cookieOf = (res: { cookies: { name: string; value: string }[] }) => {
  const c = res.cookies.find((c) => c.name === 'wd_session');
  return c ? `wd_session=${c.value}` : '';
};
const post = (path: string, payload?: object, cookie = '') => app.inject({ method: 'POST', url: path, payload: payload ?? {}, headers: cookie ? { cookie } : {} });
const get = (path: string, cookie = '') => app.inject({ method: 'GET', url: path, headers: cookie ? { cookie } : {} });

const assertWith = (device: SoftAuthenticator) => async (challenge: Uint8Array): Promise<Assertion> => {
  const r = device.get({ challenge: Buffer.from(challenge).toString('base64url') }).response;
  return {
    authenticatorData: Buffer.from(r.authenticatorData, 'base64url'),
    clientDataJSON: Buffer.from(r.clientDataJSON, 'base64url'),
    signature: Buffer.from(r.signature, 'base64url'),
  };
};

async function until<T>(f: () => Promise<T | undefined>, ms = 120_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/** Fills in the test anchor's form for a transaction, as the person would. */
async function fillForm(formUrl: string, fields: Record<string, string>) {
  const interactive = new URL(formUrl).searchParams.get('token')!;
  const start = await fetch(`${FORM_SERVER}/start`, { method: 'POST', headers: { authorization: `Bearer ${interactive}` } });
  const { sessionId } = (await start.json()) as { sessionId: string };
  const submit = await fetch(`${FORM_SERVER}/submit`, {
    method: 'POST',
    headers: { authorization: `Bearer ${sessionId}`, 'content-type': 'application/json' },
    body: JSON.stringify(fields),
  });
  expect(submit.status).toBe(200);
}

const usdcOf = async (address: string) => {
  const v = await simulate(cfg.chain, cfg.chain.contracts.usdc, 'balance', [new Address(address).toScVal()]);
  return v ? BigInt(scValToNative(v) as bigint) : 0n;
};

const config = anchorFor(cfg.chain.networkPassphrase);

describe.skipIf(!relayerSecrets || !config)('bank transfers through the test anchor', () => {
  const device = new SoftAuthenticator('app.warrantdesk.test', ORIGIN);
  let cookie: string;
  let account: { address: string; key_data: string };
  let anchor: AnchorClient;
  let token: string;
  const signer = () => ({ account: account.address, verifier: cfg.chain.contracts.webauthnVerifier, keyData: Buffer.from(account.key_data, 'base64') });

  it('signs up and gets a passkey account', async () => {
    const email = `bank-${Date.now()}@example.org`;
    await post('/auth/email-code', { email });
    const code = /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1];
    const opts = (await post('/auth/register/options', { email, name: 'Ada Obi', code })).json();
    const res = await post('/auth/register', { challengeId: opts.challengeId, response: device.create(opts.options) });
    cookie = cookieOf(res);
    const predicted = res.json().account as string;
    account = await until(async () => {
      const a = (await get('/me', cookie)).json().accounts.find((x: { address: string; status: string }) => x.address === predicted);
      return a?.status === 'deployed' ? a : undefined;
    });
  }, 180_000);

  it('signs in to the anchor with the passkey (SEP-45), after checking the challenge', async () => {
    anchor = await AnchorClient.connect(config!);
    const { entries, mine } = await anchor.challenge(account.address, cfg.chain.networkPassphrase);
    const latest = (await (await import('@warrant-desk/chain')).rpcServer(cfg.chain).getLatestLedger()).sequence;
    const signed = await signWithPasskey(mine, signer(), assertWith(device), latest + 60, cfg.chain.networkPassphrase);
    token = await anchor.token(entries.map((e) => (e === mine ? signed : e)));
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    expect(claims.sub).toBe(account.address);
  }, 60_000);

  it('refuses a sign-in signed by another passkey', async () => {
    const { entries, mine } = await anchor.challenge(account.address, cfg.chain.networkPassphrase);
    const latest = (await (await import('@warrant-desk/chain')).rpcServer(cfg.chain).getLatestLedger()).sequence;
    const stranger = new SoftAuthenticator('app.warrantdesk.test', ORIGIN);
    const forged = await signWithPasskey(mine, signer(), assertWith(stranger), latest + 60, cfg.chain.networkPassphrase);
    await expect(anchor.token(entries.map((e) => (e === mine ? forged : e)))).rejects.toThrow();
  }, 60_000);

  it('takes a bank deposit, which arrives in the account as USDC', async () => {
    const { id, url: form } = await anchor.start('deposit', token, account.address);
    await fillForm(form, { amount: '3', name: 'Ada', surname: 'Obi', email: 'ada@example.org' });
    const done = await until(async () => {
      const t = await anchor.transaction(token, id);
      expect(['error', 'expired', 'refunded']).not.toContain(t.status);
      return t.status === 'completed' ? t : undefined;
    });
    expect(done.kind).toBe('deposit');
    expect(done.to).toBe(account.address);
    expect(await usdcOf(account.address)).toBe(stroopsOf(done.amount_out!));
  }, 180_000);

  it('withdraws to a bank: the relayer pays the anchor only what the anchor is waiting for', async () => {
    const before = await usdcOf(account.address);
    const { id, url: form } = await anchor.start('withdraw', token, account.address);
    await fillForm(form, { amount: '1', name: 'Ada', surname: 'Obi', email: 'ada@example.org', bank: 'Test Bank', account: '0123456789' });
    const waiting = await until(async () => {
      const t = await anchor.transaction(token, id);
      return t.status === 'pending_user_transfer_start' ? t : undefined;
    });
    const dest = withdrawDestination(waiting);
    expect(dest).toMatch(/^M/);
    const amount = stroopsOf(waiting.amount_in!);
    const call = (to: string, value: bigint) => ({
      contract: cfg.chain.contracts.usdc,
      fn: 'transfer',
      args: [new Address(account.address).toScVal(), new Address(to).toScVal(), nativeToScVal(value, { type: 'i128' })].map((v) => Buffer.from(v.toXDR()).toString('base64')),
      anchor: { id, token },
    });

    // Anything else is refused before a passkey is even asked.
    expect((await post('/relay/prepare', call(dest, amount + 1n), cookie)).statusCode).toBe(403);
    expect((await post('/relay/prepare', call(waiting.withdraw_anchor_account!, amount), cookie)).statusCode).toBe(403);

    const prep = (await post('/relay/prepare', call(dest, amount), cookie)).json();
    expect(prep.auth).toHaveLength(1);
    const auth = await Promise.all(
      prep.auth.map(async (a: string) => (await signWithPasskey(xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64'), signer(), assertWith(device), prep.validUntilLedger, cfg.chain.networkPassphrase)).toXDR('base64')),
    );
    const res = await post('/relay/submit', { ...call(dest, amount), auth }, cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(await usdcOf(account.address)).toBe(before - amount);

    const done = await until(async () => {
      const t = await anchor.transaction(token, id);
      expect(['error', 'expired', 'refunded']).not.toContain(t.status);
      return t.status === 'completed' ? t : undefined;
    });
    expect(done.stellar_transaction_id).toBe(res.json().hash);
  }, 240_000);
});
