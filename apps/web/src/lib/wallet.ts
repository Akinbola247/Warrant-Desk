/**
 * The confidential wallet, in the browser. Keys come from the passkey (PRF)
 * and stay in memory for the session; proofs are generated here; the state
 * is rebuilt from public events with the viewing key, so there is nothing
 * to back up besides the passkey.
 */
import { Address, nativeToScVal, scValToNative } from '@stellar/stellar-sdk';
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
import { usdc } from './format';
import { onLock } from './wallet-lock';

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
  if (amount <= 0n || amount > spendable) throw new Error('That is more than you have available.');
}
const keys = new Map<string, AccountKeys>();

export type Progress = (step: string) => void;

/** What the person sees while money moves, in order. */
const STEP = {
  checkOwn: 'Checking your account',
  prepare: 'Preparing your account. This takes a few seconds',
  turnOn: 'Confirm with your passkey: turn on private payments',
  drip: 'Adding 10 test USDC',
  moveIn: 'Confirm with your passkey: move the money in',
  add: 'Confirm with your passkey: add it to your balance',
  check: 'Checking both accounts',
  encrypt: 'Encrypting the amount. This takes a few seconds',
  prove: 'Preparing the withdrawal. This takes a few seconds',
  confirm: 'Confirm with your passkey',
  wait: 'Waiting for Stellar to confirm',
  toBank: 'Confirm with your passkey: send it to the anchor',
};
export { STEP };
export const SEND_PLAN = [STEP.check, STEP.encrypt, STEP.confirm, STEP.wait];
export const WITHDRAW_PLAN = [STEP.check, STEP.prove, STEP.confirm, STEP.wait];

export const MOVE_IN_PLAN = [STEP.moveIn, STEP.wait, STEP.add];
export const TURN_ON_PLAN = [STEP.checkOwn, STEP.prepare, STEP.turnOn, ...(chain.network === 'testnet' ? [STEP.drip, STEP.moveIn, STEP.add] : [])];

const OWN_BLOCKED = 'This account is blocked, or its verification was removed. Nothing was sent.';
const THEIRS_BLOCKED = 'That account is blocked, or its verification was removed. Nothing was sent.';
const NOT_ON = 'This person has not turned on private payments yet. Ask them to do it from their Home page.';

/** Why `to` cannot be paid, checked before anything is signed. Undefined when it can, or when it could not be checked. */
export async function payeeProblem(to: string, out: boolean): Promise<string | undefined> {
  if ((await authorized(to)) === false) return 'This account is blocked, so it cannot receive money.';
  if (!out) return (await onChainAccount(to)) ? undefined : NOT_ON;
  if (!to.startsWith('G')) return undefined;
  // An ordinary Stellar account must have agreed to hold USDC before it can be sent any.
  return (await acceptsUsdc(to)) ? undefined : 'This address does not accept USDC on Stellar yet. Its owner has to add USDC in their wallet first.';
}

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
onLock(() => keys.clear());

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

/** Whether an address can be sent ordinary USDC. Only a clear "no" from the USDC contract counts. */
export async function acceptsUsdc(address: string): Promise<boolean> {
  try {
    await publicUsdc(address);
    return true;
  } catch (e) {
    // 6: there is no such account. 13: it has not added USDC.
    return !/#(6|13)\)/.test(String(e));
  }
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
  progress(STEP.prepare);
  const proof = await (await getProver()).prove('register', registerInputs(k, account.address));
  progress(STEP.turnOn);
  return relay(account, calls.register(account.address, chain.auditorId, registerPayload(k), proof));
}

export const deposit = (account: AccountRow, amount: bigint) => relay(account, calls.deposit(account.address, account.address, amount));

/** How much of `amount` this month's limit still lets the account move in. */
export async function movableIn(address: string, amount: bigint): Promise<bigint> {
  const [limit, used] = await Promise.all([
    read<bigint | undefined | null>(chain, chain.contracts.policy, 'monthly_limit', { account: address }),
    read<bigint>(chain, TOKEN, 'month_usage', { account: address, flow: 0 }),
  ]);
  if (limit === undefined || limit === null) return amount;
  const left = BigInt(limit) - BigInt(used);
  return left <= 0n ? 0n : left < amount ? left : amount;
}

/** Whether a payment that seemed to fail did go through: a new line to the same account for the same amount. */
export function settledAs(w: Wallet, before: ReadonlySet<string>, to: string, amount: bigint) {
  return w.history.find((h) => !before.has(h.id) && (h.kind === 'sent' || h.kind === 'withdrew') && h.amount === amount && (!h.counterparty || h.counterparty === to));
}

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
  progress(STEP.checkOwn);
  if (!(await onChainAccount(account.address))) await register(account, progress);
  let pub = await publicUsdc(account.address);
  if (chain.network === 'testnet' && pub === 0n) {
    progress(STEP.drip);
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
  // Anything over the month's limit stays public until it can be moved.
  if (pub > 0n) pub = await movableIn(account.address, pub);
  if (pub > 0n) {
    progress(STEP.moveIn);
    await deposit(account, pub);
    progress(STEP.add);
    await merge(account);
  }
  return { funded: pub };
}

export const merge = (account: AccountRow) => relay(account, calls.merge(account.address));

/**
 * Builds and proves a confidential payment from `state`, without sending it.
 * `next` is the balance once it lands, for the payment after it.
 */
export async function buildSend(account: AccountRow, state: WalletState, to: string, amount: bigint, groupKey: string, progress: Progress) {
  guardSpendable(amount, state.spend.v);
  progress(STEP.check);
  const [fromOk, toOk] = await Promise.all([authorized(account.address), authorized(to)]);
  if (fromOk === false) throw new Error(OWN_BLOCKED);
  if (toOk === false) throw new Error(THEIRS_BLOCKED);
  const k = await walletKeys(account);
  const recipient = await onChainAccount(to);
  if (!recipient) throw new Error(NOT_ON);
  const key = auditorKey(groupKey);
  const built = buildTransfer(k, state, amount, { pvk: pointFromBytes(recipient.pvk), auditorKey: key }, key);
  progress(STEP.encrypt);
  const proof = await (await getProver()).prove('transfer', built.inputs);
  return { call: calls.transfer(account.address, to, built.payload, proof), next: built.next };
}

/** Sends a confidential payment. The amount is visible only to the two parties (and, under a warrant, to its authority). */
export async function send(account: AccountRow, state: WalletState, to: string, amount: bigint, groupKey: string, progress: Progress) {
  const { call, next } = await buildSend(account, state, to, amount, groupKey, progress);
  progress(STEP.confirm);
  // The amount stays out of the request: the officers who approve read it from the payment itself.
  const r = await relay(account, call, undefined, { kind: 'pay', title: 'A private payment' });
  return { ...r, next };
}

/**
 * Sends public USDC from the account to the address a bank anchor gave for a
 * withdrawal. The relayer pays the fee only after the anchor confirms it is
 * waiting for exactly this payment.
 */
export async function payToAnchor(account: AccountRow, to: string, amount: bigint, anchor: { id: string; token: string }) {
  return relay(account, {
    contract: chain.contracts.usdc,
    fn: 'transfer',
    args: [new Address(account.address).toScVal(), new Address(to).toScVal(), nativeToScVal(amount, { type: 'i128' })],
  }, anchor, { kind: 'bank', title: `Send ${usdc(amount)} to a bank` });
}

/** Moves confidential funds back to a public USDC balance (the amount is public). */
export async function withdraw(account: AccountRow, state: WalletState, to: string, amount: bigint, groupKey: string, progress: Progress) {
  guardSpendable(amount, state.spend.v);
  progress(STEP.check);
  const [fromOk, toOk] = await Promise.all([authorized(account.address), authorized(to)]);
  if (fromOk === false) throw new Error(OWN_BLOCKED);
  if (toOk === false) throw new Error(THEIRS_BLOCKED);
  const k = await walletKeys(account);
  const built = buildWithdraw(k, state, amount, auditorKey(groupKey));
  progress(STEP.prove);
  const proof = await (await getProver()).prove('withdraw', built.inputs);
  progress(STEP.confirm);
  const out = to === account.address ? 'Move ' + usdc(amount) + ' out of the private balance' : `Withdraw ${usdc(amount)}`;
  const r = await relay(account, calls.withdraw(account.address, to, amount, built.payload, proof), undefined, { kind: 'withdraw', title: out });
  return { ...r, next: built.next };
}
