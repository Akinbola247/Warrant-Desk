/**
 * The confidential wallet on testnet, end to end, the way the browser runs
 * it: two people sign up with passkeys, are verified, open confidential
 * balances with real proofs, and Alice adds USDC, pays Bob, withdraws, and
 * Bob sends part of it back —
 * every call signed by a passkey and paid by the relayer. Both wallets are
 * then rebuilt from the chain's events alone and checked against the
 * commitments on-chain.
 *
 * Needs an active custodian council (the auditor key) and the testnet
 * relayer and KYC keys in the stellar CLI keystore; skips otherwise.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  Address, Asset, BASE_FEE, Contract, Horizon, Keypair, Operation, TransactionBuilder, nativeToScVal, rpc, xdr,
} from '@stellar/stellar-sdk';
import {
  type ArchiveRow, type Assertion, fetchEvents, invoke, read, rpcServer, signWithPasskey, tokenCalls, walletFromEvents,
} from '@warrant-desk/chain';
import {
  Prover, applyEvent, buildTransfer, buildWithdraw, bytesToBigint, consistent, initCrypto, keysFromPasskey, pointFromBytes, registerInputs, registerPayload,
  type AccountKeys, type WalletState,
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

const post = (path: string, payload: object, cookie = '') => app.inject({ method: 'POST', url: path, payload, headers: cookie ? { cookie } : {} });
const get = (path: string, cookie: string) => app.inject({ method: 'GET', url: path, headers: { cookie } });

async function until<T>(f: () => Promise<T | undefined>, ms = 120_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 2000));
  }
}

interface Holder {
  device: SoftAuthenticator;
  cookie: string;
  address: string;
  keyData: Buffer;
  keys: AccountKeys;
  state: WalletState;
}

async function signUp(name: string): Promise<Holder> {
  const device = new SoftAuthenticator('app.warrantdesk.test', ORIGIN);
  const email = `${name.toLowerCase()}-${Date.now()}@example.org`;
  await post('/auth/email-code', { email });
  const code = /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1];
  const opts = (await post('/auth/register/options', { email, name, code })).json();
  const res = await post('/auth/register', { challengeId: opts.challengeId, response: device.create(opts.options) });
  const c = res.cookies.find((x) => x.name === 'wd_session')!;
  const cookie = `wd_session=${c.value}`;
  const account = await until(async () => {
    const a = (await get('/me', cookie)).json().accounts[0];
    return a?.status === 'deployed' ? a : undefined;
  });
  // The browser derives the root from the passkey's PRF; any 32 secret bytes behave the same.
  const keys = keysFromPasskey(crypto.getRandomValues(new Uint8Array(32)), cfg.chain.contracts.token, account.address);
  return { device, cookie, address: account.address, keyData: Buffer.from(account.key_data, 'base64'), keys, state: { spend: { v: 0n, r: 0n }, receive: { v: 0n, r: 0n } } };
}

/** What `relay()` does in the browser: prepare, sign each entry with the passkey, submit. */
async function relay(h: Holder, call: { contract: string; fn: string; args: xdr.ScVal[] }) {
  const body = { contract: call.contract, fn: call.fn, args: call.args.map((a) => a.toXDR('base64')) };
  const prep = (await post('/relay/prepare', body, h.cookie)).json();
  expect(prep.auth, JSON.stringify(prep)).toBeDefined();
  const signer = { account: h.address, verifier: cfg.chain.contracts.webauthnVerifier, keyData: h.keyData };
  const assert = async (challenge: Uint8Array): Promise<Assertion> => {
    const r = h.device.get({ challenge: Buffer.from(challenge).toString('base64url') }).response;
    return { authenticatorData: Buffer.from(r.authenticatorData, 'base64url'), clientDataJSON: Buffer.from(r.clientDataJSON, 'base64url'), signature: Buffer.from(r.signature, 'base64url') };
  };
  const auth = await Promise.all(
    prep.auth.map(async (a: string) => (await signWithPasskey(xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64'), signer, assert, prep.validUntilLedger, cfg.chain.networkPassphrase)).toXDR('base64')),
  );
  const res = await post('/relay/submit', { ...body, auth }, h.cookie);
  expect(res.statusCode, `${call.fn}: ${res.body}`).toBe(200);
  return res.json() as { hash: string; feeCharged: number };
}

/** Buys test USDC on the testnet DEX with friendbot XLM and sends it to a smart account. */
async function fundUsdc(to: string, xlm: string) {
  const horizon = new Horizon.Server('https://horizon-testnet.stellar.org');
  const kp = Keypair.random();
  await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  const usdc = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
  const acct = await horizon.loadAccount(kp.publicKey());
  const classic = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: cfg.chain.networkPassphrase })
    .addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: xlm, destination: kp.publicKey(), destAsset: usdc, destMin: '1' }))
    .setTimeout(60)
    .build();
  classic.sign(kp);
  await horizon.submitTransaction(classic);
  const bal = (await horizon.loadAccount(kp.publicKey())).balances.find((b) => 'asset_code' in b && b.asset_code === 'USDC')!.balance;
  const server = rpcServer(cfg.chain);
  const tx = new TransactionBuilder(await server.getAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: cfg.chain.networkPassphrase })
    .addOperation(new Contract(cfg.chain.contracts.usdc).call('transfer', new Address(kp.publicKey()).toScVal(), new Address(to).toScVal(), nativeToScVal(BigInt(Math.round(Number(bal) * 1e7)), { type: 'i128' })))
    .setTimeout(60)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(kp);
  const s = await server.sendTransaction(prepared);
  await until(async () => ((await server.getTransaction(s.hash)).status === rpc.Api.GetTransactionStatus.SUCCESS ? true : undefined), 60_000);
}

describe.skipIf(!active || !relayerSecrets || !kycSecret)('confidential wallet on testnet', () => {
  const calls = tokenCalls(cfg.chain.contracts.token);
  let alice: Holder;
  let bob: Holder;
  let groupKey: ReturnType<typeof pointFromBytes>;
  const startLedger = { value: 0 };

  it('signs up and verifies two holders', async () => {
    startLedger.value = (await rpcServer(cfg.chain).getLatestLedger()).sequence;
    [alice, bob] = await Promise.all([signUp('Alice'), signUp('Bob')]);
    const kyc = Keypair.fromSecret(kycSecret);
    for (const h of [alice, bob]) {
      await invoke(cfg.chain, cfg.chain.contracts.policy, kyc, 'set_verified', { account: h.address, kind: 0, tier: 1, country: 'GB', operator: kyc.publicKey() });
    }
    groupKey = pointFromBytes(new Uint8Array(await read<Buffer>(cfg.chain, cfg.chain.contracts.registry, 'group_key')));
  }, 300_000);

  it('opens both confidential balances with register proofs', async () => {
    for (const h of [alice, bob]) {
      const proof = await prover.prove('register', registerInputs(h.keys, h.address));
      const r = await relay(h, calls.register(h.address, cfg.chain.auditorId, registerPayload(h.keys), proof));
      console.log(`register ${h.address}: fee ${r.feeCharged}`);
    }
  }, 300_000);

  it('adds USDC, makes it spendable, pays Bob and withdraws', async () => {
    await fundUsdc(alice.address, '20');
    await relay(alice, calls.deposit(alice.address, alice.address, 30_000_000n));
    await relay(alice, calls.merge(alice.address));
    alice.state = { spend: { v: 30_000_000n, r: 0n }, receive: { v: 0n, r: 0n } };

    const t = buildTransfer(alice.keys, alice.state, 12_500_000n, { pvk: bob.keys.PVK, auditorKey: groupKey }, groupKey);
    const tr = await relay(alice, calls.transfer(alice.address, bob.address, t.payload, await prover.prove('transfer', t.inputs)));
    console.log(`transfer ${tr.hash} fee ${tr.feeCharged}`);
    alice.state = t.next;

    const w = buildWithdraw(alice.keys, alice.state, 5_000_000n, groupKey);
    const wr = await relay(alice, calls.withdraw(alice.address, alice.address, 5_000_000n, w.payload, await prover.prove('withdraw', w.inputs)));
    console.log(`withdraw fee ${wr.feeCharged}`);
    alice.state = w.next;
    expect(alice.state.spend.v).toBe(12_500_000n);

    // Bob makes the payment spendable and sends 0.50 USDC back.
    const incoming = {
      type: 'transfer' as const, from: alice.address, to: bob.address,
      R: pointFromBytes(t.payload.r_e_point), vTilde: bytesToBigint(t.payload.v_tilde), sigma: bytesToBigint(t.payload.sigma), bTilde: bytesToBigint(t.payload.b_tilde),
    };
    bob.state = applyEvent(bob.state, incoming, bob.address, bob.keys.vk);
    expect(bob.state.receive.v).toBe(12_500_000n);
    await relay(bob, calls.merge(bob.address));
    bob.state = applyEvent(bob.state, { type: 'merge', account: bob.address }, bob.address, bob.keys.vk);
    const back = buildTransfer(bob.keys, bob.state, 5_000_000n, { pvk: alice.keys.PVK, auditorKey: groupKey }, groupKey);
    const br = await relay(bob, calls.transfer(bob.address, alice.address, back.payload, await prover.prove('transfer', back.inputs)));
    console.log(`return transfer ${br.hash} fee ${br.feeCharged}`);
    bob.state = back.next;
    alice.state = applyEvent(alice.state, {
      type: 'transfer', from: bob.address, to: alice.address,
      R: pointFromBytes(back.payload.r_e_point), vTilde: bytesToBigint(back.payload.v_tilde), sigma: bytesToBigint(back.payload.sigma), bTilde: bytesToBigint(back.payload.b_tilde),
    }, alice.address, alice.keys.vk);
    expect(bob.state.spend.v).toBe(7_500_000n);
    expect(alice.state.receive.v).toBe(5_000_000n);
  }, 900_000);

  it('rebuilds both wallets from public events and matches the chain', async () => {
    const server = rpcServer(cfg.chain);
    const page = await fetchEvents(server, [cfg.chain.contracts.token], { startLedger: startLedger.value }, 200);
    const rows: ArchiveRow[] = page.events.map((e) => ({
      id: e.id, contract_id: e.contractId, ledger: e.ledger, closed_at: e.closedAt, tx_hash: e.txHash, name: e.name, topics_xdr: e.raw.topics, value_xdr: e.raw.value,
    }));
    const a = walletFromEvents(rows, cfg.chain.contracts.token, alice.address, alice.keys.vk);
    const b = walletFromEvents(rows, cfg.chain.contracts.token, bob.address, bob.keys.vk);
    expect(a.state.spend.v).toBe(12_500_000n);
    expect(a.state.receive.v).toBe(5_000_000n);
    expect(b.state.spend.v).toBe(7_500_000n);
    expect(b.state.receive.v).toBe(0n);
    expect(a.history.map((h) => h.kind)).toEqual(['received', 'withdrew', 'sent', 'made_spendable', 'deposited', 'registered']);
    expect(a.history[0]).toMatchObject({ kind: 'received', amount: 5_000_000n, counterparty: bob.address });
    expect(b.history.map((h) => h.kind)).toEqual(['sent', 'made_spendable', 'received', 'registered']);
    expect(b.history[0]).toMatchObject({ kind: 'sent', amount: 5_000_000n, counterparty: alice.address });
    for (const [h, view] of [[alice, a], [bob, b]] as const) {
      const acct = await read<{ spendable_commitment: Buffer; receiving_commitment: Buffer }>(cfg.chain, cfg.chain.contracts.token, 'confidential_balance', { account: h.address });
      expect(consistent(view.state, { spendable: pointFromBytes(new Uint8Array(acct.spendable_commitment)), receiving: pointFromBytes(new Uint8Array(acct.receiving_commitment)) })).toBe(true);
    }
  }, 120_000);
});
