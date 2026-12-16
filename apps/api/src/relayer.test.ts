/**
 * On testnet, end to end: a person signs up with a passkey, the relayer
 * deploys their smart account, and a call signed by that passkey (and only
 * that passkey) goes through with the relayer paying the fee.
 */
import { execFileSync } from 'node:child_process';
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { PERSONAL_SALT, type Assertion, read, signWithPasskey } from '@warrant-desk/chain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import type { Mail, Mailer } from './mailer.js';
import { buildServer } from './server.js';
import { SoftAuthenticator } from './test/authenticator.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const ORIGIN = 'https://app.warrantdesk.test';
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
const post = (path: string, payload?: object, cookie = '') =>
  app.inject({ method: 'POST', url: path, payload: payload ?? {}, headers: cookie ? { cookie } : {} });
const get = (path: string, cookie = '') => app.inject({ method: 'GET', url: path, headers: cookie ? { cookie } : {} });

/** What the browser does: WebAuthn over the challenge, decoded for signing. */
const assertWith = (device: SoftAuthenticator) => async (challenge: Uint8Array): Promise<Assertion> => {
  const r = device.get({ challenge: Buffer.from(challenge).toString('base64url') }).response;
  return {
    authenticatorData: Buffer.from(r.authenticatorData, 'base64url'),
    clientDataJSON: Buffer.from(r.clientDataJSON, 'base64url'),
    signature: Buffer.from(r.signature, 'base64url'),
  };
};

async function until<T>(f: () => Promise<T | undefined>, ms = 90_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 2000));
  }
}

describe.skipIf(!relayerSecrets)('passkey accounts on testnet', () => {
  let device: SoftAuthenticator;
  let cookie: string;
  let account: { address: string; key_data: string };

  it('deploys the account a passkey implies, at the address the API predicted', async () => {
    device = new SoftAuthenticator('app.warrantdesk.test', ORIGIN);
    const email = `holder-${Date.now()}@example.org`;
    await post('/auth/email-code', { email });
    const code = /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1];
    const opts = (await post('/auth/register/options', { email, name: 'Ada Obi', code })).json();
    const res = await post('/auth/register', { challengeId: opts.challengeId, response: device.create(opts.options) });
    expect(res.statusCode).toBe(200);
    cookie = cookieOf(res);
    const predicted = res.json().account as string;
    expect(predicted).toMatch(/^C[A-Z2-7]{55}$/);

    account = await until(async () => {
      const me = (await get('/me', cookie)).json();
      const a = me.accounts.find((x: { address: string; status: string }) => x.address === predicted);
      return a?.status === 'deployed' ? a : undefined;
    });
    const onChain = await read<string>(cfg.chain, cfg.chain.contracts.accountFactory, 'address_of', {
      salt: Buffer.from(PERSONAL_SALT),
      key: Buffer.from(account.key_data, 'base64'),
    });
    expect(onChain).toBe(predicted);
    expect(Number(await read(cfg.chain, predicted, 'get_context_rules_count'))).toBe(1);
  }, 180_000);

  const rename = (name: string) => ({
    contract: account.address,
    fn: 'update_context_rule_name',
    args: [nativeToScVal(0, { type: 'u32' }).toXDR('base64'), nativeToScVal(name, { type: 'string' }).toXDR('base64')],
  });

  async function signed(call: ReturnType<typeof rename>, by: SoftAuthenticator) {
    const prep = (await post('/relay/prepare', call, cookie)).json();
    expect(prep.auth).toHaveLength(1);
    const signer = { account: account.address, verifier: cfg.chain.contracts.webauthnVerifier, keyData: Buffer.from(account.key_data, 'base64') };
    const auth = await Promise.all(
      prep.auth.map(async (a: string) =>
        (await signWithPasskey(xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64'), signer, assertWith(by), prep.validUntilLedger, cfg.chain.networkPassphrase)).toXDR('base64'),
      ),
    );
    return post('/relay/submit', { ...call, auth }, cookie);
  }

  it('relays a call the passkey signed, paying the fee', async () => {
    const res = await signed(rename('phone'), device);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().hash).toMatch(/^[0-9a-f]{64}$/);
    const rule = await read<{ name: string }>(cfg.chain, account.address, 'get_context_rule', { context_rule_id: 0 });
    expect(rule.name).toBe('phone');
    const logged = await db.query(`select status, fee_charged from relayed_transactions where tx_hash = $1`, [res.json().hash]);
    expect(logged.rows[0].status).toBe('success');
  }, 120_000);

  it('refuses a call signed by another passkey', async () => {
    const res = await signed(rename('stolen'), new SoftAuthenticator('app.warrantdesk.test', ORIGIN));
    expect(res.statusCode).toBe(400);
  }, 120_000);

  it('does not sponsor calls outside Warrant Desk', async () => {
    const res = await post(
      '/relay/prepare',
      {
        contract: cfg.chain.contracts.usdc,
        fn: 'transfer',
        args: [new Address(account.address).toScVal().toXDR('base64'), new Address(account.address).toScVal().toXDR('base64'), nativeToScVal(1n, { type: 'i128' }).toXDR('base64')],
      },
      cookie,
    );
    expect(res.statusCode).toBe(403);
  });
});
