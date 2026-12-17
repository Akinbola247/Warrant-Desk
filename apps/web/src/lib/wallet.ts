/**
 * The confidential wallet, in the browser. Keys come from the passkey (PRF)
 * and stay in memory for the session; proofs are generated here; the state
 * is rebuilt from public events with the viewing key, so there is nothing
 * to back up besides the passkey.
 */
import { Address, scValToNative } from '@stellar/stellar-sdk';
import {
  type AccountKeys,
  type Prover,
  type WalletState,
  buildTransfer,
  buildWithdraw,
  consistent,
  initCrypto,
  keysFromPasskey,
  openAccountKey,
  pointFromBytes,
  registerInputs,
  registerPayload,
} from '@warrant-desk/sdk';
import { type ArchiveRow, ChainError, read, simulate, tokenCalls, walletFromEvents, type WalletView } from '@warrant-desk/chain';
import { ApiError, type AccountRow, api, cachedRoot, chain, relay, rootSecret } from './client';
import { credentialOf, hexToBytes } from './registry';

const TOKEN = chain.contracts.token;
const calls = tokenCalls(TOKEN);

/** null when the policy could not be read. The token still enforces the check. */
async function authorized(address: string): Promise<boolean | null> {
  try {
    return Boolean(await read<boolean>(chain, chain.contracts.policy, 'is_authorized', { account: address, token: TOKEN }));
  } catch {
    return null;
  }
}

function guardSpendable(amount: bigint, spendable: bigint) {
  if (amount <= 0n || amount > spendable) throw new Error('That is more than the spendable balance.');
}
const keys = new Map<string, AccountKeys>();

export type Progress = (step: string) => void;

/** The account's confidential keys: one passkey prompt per session. */
export async function walletKeys(account: AccountRow): Promise<AccountKeys> {
  const cached = keys.get(account.address);
  if (cached) return cached;
  await initCrypto();
  const root = cachedRoot() ?? (await rootSecret(credentialOf(account)));
  // An officer given access holds the account's key sealed to their passkey;
  // the creator derives it from theirs.
  const k = account.sealed_key
    ? openAccountKey(root, account.sealed_key, account.address, account.credential_id, TOKEN)
    : keysFromPasskey(root, TOKEN, account.address);
  keys.set(account.address, k);
  return k;
}

export const isUnlocked = (address: string) => keys.has(address);
export const lock = () => keys.clear();

let prover: Promise<Prover> | undefined;
/** Loads the circuits and the proving backend once, on first use. */
function getProver(): Promise<Prover> {
  prover ??= (async () => {
    const [{ Prover }, r, w, t] = await Promise.all([
      import('@warrant-desk/sdk'),
      import('@warrant-desk/sdk/circuits/register.json'),
      import('@warrant-desk/sdk/circuits/withdraw.json'),
      import('@warrant-desk/sdk/circuits/transfer.json'),
    ]);
    const threads = globalThis.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 1, 8) : 1;
    return new Prover({ register: r.default as never, withdraw: w.default as never, transfer: t.default as never }, threads);
  })();
  prover.catch(() => (prover = undefined));
  return prover;
}

export interface OnChainAccount {
  spendable: Uint8Array;
  receiving: Uint8Array;
  pvk: Uint8Array;
}

/** The account's confidential record on-chain, or `null` before it registers. */
export async function onChainAccount(address: string): Promise<OnChainAccount | null> {
  try {
    const a = await read<{ spendable_commitment: Uint8Array; receiving_commitment: Uint8Array; viewing_public_key: Uint8Array }>(
      chain, TOKEN, 'confidential_balance', { account: address },
    );
    return { spendable: new Uint8Array(a.spendable_commitment), receiving: new Uint8Array(a.receiving_commitment), pvk: new Uint8Array(a.viewing_public_key) };
  } catch (e) {
    if (e instanceof ChainError) return null;
    throw e;
  }
}

/** Public (non-confidential) USDC held by the account, in stroops. */
export async function publicUsdc(address: string): Promise<bigint> {
  const v = await simulate(chain, chain.contracts.usdc, 'balance', [new Address(address).toScVal()]);
  return v ? BigInt(scValToNative(v) as bigint) : 0n;
}

async function archive(address: string): Promise<ArchiveRow[]> {
  const out: ArchiveRow[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await api<{ events: ArchiveRow[] }>(`/archive/accounts/${address}/events?limit=500${after ? `&after=${after}` : ''}`);
    out.push(...page.events);
    if (page.events.length < 500) return out;
    after = page.events[page.events.length - 1].id;
  }
}

export interface Wallet extends WalletView {
  /** The rebuilt state matches the commitments on-chain. */
  inSync: boolean;
  onChain: OnChainAccount | null;
}

/**
 * Rebuilds the wallet from the archive and checks it against the chain. Out
 * of sync means the archive has not caught up with a recent transaction yet.
 */
export async function loadWallet(address: string, k: AccountKeys): Promise<Wallet> {
  const [rows, onChain] = await Promise.all([archive(address), onChainAccount(address)]);
  const view = walletFromEvents(rows, TOKEN, address, k.vk);
  const inSync = onChain
    ? consistent(view.state, { spendable: pointFromBytes(onChain.spendable), receiving: pointFromBytes(onChain.receiving) })
    : !view.registered;
  return { ...view, inSync, onChain };
}

const auditorKey = (hex: string) => pointFromBytes(hexToBytes(hex));

export async function register(account: AccountRow, progress: Progress) {
  const k = await walletKeys(account);
  progress('Proving your keys (this takes a few seconds)');
  const proof = await (await getProver()).prove('register', registerInputs(k, account.address));
  progress('Confirm with your passkey');
  return relay(account, calls.register(account.address, chain.auditorId, registerPayload(k), proof));
}

export const deposit = (account: AccountRow, amount: bigint) => relay(account, calls.deposit(account.address, account.address, amount));

/** Tells the rest of the app that this account can now be paid privately. */
export const PAYMENTS_OPEN = 'wd-payments-open';
export function notePaymentsOpen(address: string) {
  window.dispatchEvent(new CustomEvent<string>(PAYMENTS_OPEN, { detail: address }));
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A faucet refusal that means the USDC is already sent or on its way. */
function faucetAlreadySent(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 429 || err.status === 409);
}

async function waitForPublic(address: string, above: bigint): Promise<bigint> {
  let latest = 0n;
  for (let i = 0; i < 15; i++) {
    latest = await publicUsdc(address);
    if (latest > above) return latest;
    await pause(2000);
  }
  return latest;
}

export interface Activation {
  /** Public USDC moved into the spendable confidential balance during this step. */
  funded: bigint;
}

/**
 * Turns on private payments for an account that has just been created.
 * Registration publishes the holder's encryption key, which is all a sender
 * needs in order to pay them. On testnet the same step also claims the daily
 * test USDC and moves it into the spendable balance, so they can send too.
 */
export async function activatePayments(account: AccountRow, progress: Progress): Promise<Activation> {
  progress('Checking the account');
  if (!(await onChainAccount(account.address))) await register(account, progress);
  let pub = await publicUsdc(account.address);
  if (chain.network === 'testnet' && pub === 0n) {
    progress('Adding 10 test USDC');
    let wait = false;
    try {
      await api(`/accounts/${account.address}/faucet`, {});
      wait = true;
    } catch (err) {
      // 409: a payment is already on its way. 429: this account already took today's USDC.
      if (err instanceof ApiError && err.status === 409) wait = true;
      else if (!faucetAlreadySent(err)) throw err;
    }
    if (wait) {
      const arrived = await waitForPublic(account.address, 0n);
      if (arrived === 0n) throw new Error('Test USDC was sent but has not arrived yet. Try again in a moment.');
      pub = arrived;
    }
  }
  if (pub > 0n) {
    progress('Confirm with your passkey to move it into your confidential balance');
    await deposit(account, pub);
    progress('Confirm with your passkey to make it spendable');
    await merge(account);
  }
  return { funded: pub };
}

export const merge = (account: AccountRow) => relay(account, calls.merge(account.address));

/** Sends a confidential payment. The amount is visible only to the two parties (and, under a warrant, to its authority). */
export async function send(account: AccountRow, state: WalletState, to: string, amount: bigint, groupKey: string, progress: Progress) {
  guardSpendable(amount, state.spend.v);
  progress('Checking the accounts');
  const [fromOk, toOk] = await Promise.all([authorized(account.address), authorized(to)]);
  if (fromOk === false) throw new Error('This account is on the deny list, or its verification was removed, so nothing was sent.');
  if (toOk === false) throw new Error('That account is on the deny list, or its verification was removed, so nothing was sent.');
  const k = await walletKeys(account);
  progress('Looking up the recipient');
  const recipient = await onChainAccount(to);
  if (!recipient) throw new Error('that account has not turned on private payments yet. Its holder does that from Home, with their passkey.');
  const key = auditorKey(groupKey);
  const built = buildTransfer(k, state, amount, { pvk: pointFromBytes(recipient.pvk), auditorKey: key }, key);
  progress('Proving the payment (this takes a few seconds)');
  const proof = await (await getProver()).prove('transfer', built.inputs);
  progress('Confirm with your passkey');
  const r = await relay(account, calls.transfer(account.address, to, built.payload, proof));
  return { ...r, next: built.next };
}

/** Moves confidential funds back to a public USDC balance (the amount is public). */
export async function withdraw(account: AccountRow, state: WalletState, to: string, amount: bigint, groupKey: string, progress: Progress) {
  guardSpendable(amount, state.spend.v);
  progress('Checking the accounts');
  const [fromOk, toOk] = await Promise.all([authorized(account.address), authorized(to)]);
  if (fromOk === false) throw new Error('This account is on the deny list, or its verification was removed, so nothing was withdrawn.');
  if (toOk === false) throw new Error('That account is on the deny list, or its verification was removed, so nothing was withdrawn.');
  const k = await walletKeys(account);
  const built = buildWithdraw(k, state, amount, auditorKey(groupKey));
  progress('Proving the withdrawal (this takes a few seconds)');
  const proof = await (await getProver()).prove('withdraw', built.inputs);
  progress('Confirm with your passkey');
  const r = await relay(account, calls.withdraw(account.address, to, amount, built.payload, proof));
  return { ...r, next: built.next };
}
