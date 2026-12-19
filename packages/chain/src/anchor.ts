/**
 * Bank transfers through a Stellar anchor, for passkey (contract) accounts.
 *
 *  - SEP-1: the anchor's `stellar.toml` names its endpoints and keys.
 *  - SEP-45: the account proves it is in control by signing a Soroban
 *    authorization entry for the anchor's `web_auth_verify`; the anchor
 *    simulates it, which runs the account's own `__check_auth`, and returns
 *    a token for the `C…` address.
 *  - SEP-24: the anchor's own page collects the amount and bank details.
 *    A deposit arrives as a USDC transfer to the account. For a withdrawal,
 *    the account sends USDC to a muxed address (CAP-67): the anchor's
 *    account plus the transaction's memo id, which the anchor reads from the
 *    transfer event.
 *
 * Everything here is pure or plain `fetch`, so the browser and the API share it.
 */
import { Account, Address, Keypair, MuxedAccount, StrKey, hash, scValToNative, xdr } from '@stellar/stellar-sdk';

import { type AnchorConfig } from './deployment.js';

export { type AnchorConfig, anchorFor } from './deployment.js';

// ------------------------------------------------------------------ SEP-1

export interface AnchorToml {
  networkPassphrase?: string;
  signingKey: string;
  webAuthEndpoint: string;
  webAuthContract: string;
  transferServer: string;
}

/** The top-level `KEY = "value"` lines of a stellar.toml. Tables and arrays are skipped. */
export function parseTomlStrings(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) break; // the first table ends the top level
    const m = /^([A-Z0-9_]+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*(#.*)?$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/\\(.)/g, '$1');
  }
  return out;
}

export async function fetchToml(domain: string, f: typeof fetch = fetch): Promise<AnchorToml> {
  const res = await f(`https://${domain}/.well-known/stellar.toml`);
  if (!res.ok) throw new Error(`${domain} did not answer (${res.status})`);
  const t = parseTomlStrings(await res.text());
  const need = ['SIGNING_KEY', 'WEB_AUTH_FOR_CONTRACTS_ENDPOINT', 'WEB_AUTH_CONTRACT_ID', 'TRANSFER_SERVER_SEP0024'] as const;
  for (const k of need) if (!t[k]) throw new Error(`${domain} does not support bank transfers for this kind of account (no ${k})`);
  for (const k of ['WEB_AUTH_FOR_CONTRACTS_ENDPOINT', 'TRANSFER_SERVER_SEP0024'] as const) {
    if (!t[k].startsWith('https://')) throw new Error(`${domain} gives an insecure ${k}`);
  }
  return {
    networkPassphrase: t.NETWORK_PASSPHRASE,
    signingKey: t.SIGNING_KEY,
    webAuthEndpoint: t.WEB_AUTH_FOR_CONTRACTS_ENDPOINT,
    webAuthContract: t.WEB_AUTH_CONTRACT_ID,
    transferServer: t.TRANSFER_SERVER_SEP0024.replace(/\/+$/, ''),
  };
}

// ------------------------------------------------------------------ SEP-45

// The challenge is an XDR array of entries: the tail of an InvokeHostFunctionOp
// whose host function is an empty wasm upload (discriminant 2, length 0).
const ARRAY_PREFIX = Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]);

export function decodeEntries(b64: string): xdr.SorobanAuthorizationEntry[] {
  return xdr.InvokeHostFunctionOp.fromXDR(Buffer.concat([ARRAY_PREFIX, Buffer.from(b64, 'base64')])).auth;
}

export function encodeEntries(entries: xdr.SorobanAuthorizationEntry[]): string {
  const op = new xdr.InvokeHostFunctionOp({ hostFunction: xdr.HostFunction.hostFunctionTypeUploadContractWasm(Buffer.alloc(0)), auth: entries });
  return Buffer.from(op.toXDR()).subarray(ARRAY_PREFIX.length).toString('base64');
}

function argsOf(entry: xdr.SorobanAuthorizationEntry): { contract: string; fn: string; args: Record<string, string> } {
  const fn = entry.rootInvocation.function;
  if (fn.type !== 'sorobanAuthorizedFunctionTypeContractFn') throw new Error('the anchor sent a challenge that is not a contract call');
  const call = fn.contractFn;
  if (call.args.length !== 1) throw new Error('the anchor’s challenge has unexpected arguments; refused');
  const native = scValToNative(call.args[0]) as unknown;
  if (!native || typeof native !== 'object' || Array.isArray(native)) throw new Error('the anchor’s challenge has unexpected arguments; refused');
  const args: Record<string, string> = {};
  for (const [k, v] of Object.entries(native as Record<string, unknown>)) {
    if (typeof v !== 'string') throw new Error(`the anchor’s challenge has a ${k} that is not text`);
    args[k] = v;
  }
  return { contract: Address.fromScAddress(call.contractAddress).toString(), fn: call.functionName.toString(), args };
}

/** The address credentials of an entry, in any of their forms (classic, address-bound, with delegates). */
export function addressCredentials(c: xdr.SorobanCredentials): xdr.SorobanAddressCredentials | null {
  switch (c.type) {
    case 'sorobanCredentialsAddress': return c.address;
    case 'sorobanCredentialsAddressV2': return c.addressV2;
    case 'sorobanCredentialsAddressWithDelegates': return c.addressWithDelegates.addressCredentials;
    default: return null;
  }
}

function addressOf(entry: xdr.SorobanAuthorizationEntry): string | null {
  const c = addressCredentials(entry.credentials);
  return c ? Address.fromScAddress(c.address).toString() : null;
}

/**
 * Checks a SEP-45 challenge before anything is signed, as the standard asks
 * of the client: every entry calls only `web_auth_verify` on the anchor's
 * contract with no sub-invocations, with the same arguments naming this
 * account and this anchor, and the anchor's own entry carries a valid
 * signature by its SIGNING_KEY. Returns the entry the account must sign.
 */
export function checkChallenge(
  entries: xdr.SorobanAuthorizationEntry[],
  o: { account: string; homeDomain: string; toml: AnchorToml; networkPassphrase: string },
): xdr.SorobanAuthorizationEntry {
  if (!entries.length) throw new Error('the anchor sent an empty challenge');
  const webAuthDomain = new URL(o.toml.webAuthEndpoint).host;
  let first: Record<string, string> | undefined;
  let mine: xdr.SorobanAuthorizationEntry | undefined;
  let serverSigned = false;
  for (const entry of entries) {
    if (entry.rootInvocation.subInvocations.length) throw new Error('the anchor’s challenge authorizes other calls; refused');
    const { contract, fn, args } = argsOf(entry);
    if (contract !== o.toml.webAuthContract) throw new Error('the anchor’s challenge calls the wrong contract; refused');
    if (fn !== 'web_auth_verify') throw new Error('the anchor’s challenge calls the wrong function; refused');
    if (args.account !== o.account) throw new Error('the anchor’s challenge is for another account; refused');
    if (args.home_domain !== o.homeDomain) throw new Error('the anchor’s challenge is for another anchor; refused');
    if (args.web_auth_domain !== webAuthDomain) throw new Error('the anchor’s challenge names another sign-in server; refused');
    if (args.web_auth_domain_account !== o.toml.signingKey) throw new Error('the anchor’s challenge names another signing key; refused');
    if (!args.nonce) throw new Error('the anchor’s challenge has no nonce; refused');
    if (first) {
      for (const k of new Set([...Object.keys(first), ...Object.keys(args)])) {
        if (first[k] !== args[k]) throw new Error('the anchor’s challenge entries disagree; refused');
      }
    } else first = args;
    const who = addressOf(entry);
    if (who === o.account) mine = entry;
    else if (who === o.toml.signingKey && entry.credentials.type === 'sorobanCredentialsAddress') {
      const c = entry.credentials.address;
      const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
        new xdr.HashIdPreimageSorobanAuthorization({
          networkId: hash(Buffer.from(o.networkPassphrase)),
          nonce: c.nonce,
          signatureExpirationLedger: c.signatureExpirationLedger,
          invocation: entry.rootInvocation,
        }),
      );
      const sigs = scValToNative(c.signature) as { signature?: Uint8Array }[] | null;
      const sig = Array.isArray(sigs) ? sigs[0]?.signature : undefined;
      serverSigned = sig instanceof Uint8Array && Keypair.fromPublicKey(o.toml.signingKey).verify(Buffer.from(hash(Buffer.from(preimage.toXDR()))), Buffer.from(sig));
    }
  }
  if (!serverSigned) throw new Error('the anchor’s challenge is not signed by the anchor; refused');
  if (!mine) throw new Error('the anchor’s challenge has nothing for this account to sign');
  return mine;
}

/** The `sub` and expiry of an anchor's token, without checking it (the anchor does). */
export function tokenClaims(token: string): { sub: string; exp: number } {
  const part = (token.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/');
  const body = JSON.parse(Buffer.from(part + '='.repeat((4 - (part.length % 4)) % 4), 'base64').toString('utf8')) as { sub?: unknown; exp?: unknown };
  if (typeof body.sub !== 'string' || typeof body.exp !== 'number') throw new Error('the anchor returned an unexpected token');
  return { sub: body.sub, exp: body.exp };
}

// ------------------------------------------------------------------ SEP-24

export type TransferKind = 'deposit' | 'withdrawal';

/** The fields of a SEP-24 transaction this app uses. */
export interface AnchorTransaction {
  id: string;
  kind: TransferKind;
  status: string;
  message?: string | null;
  more_info_url?: string | null;
  amount_in?: string | null;
  amount_out?: string | null;
  amount_fee?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  stellar_transaction_id?: string | null;
  to?: string | null;
  from?: string | null;
  withdraw_anchor_account?: string | null;
  withdraw_memo?: string | null;
  withdraw_memo_type?: string | null;
}

export const FINAL_STATUSES = new Set(['completed', 'refunded', 'expired', 'error', 'no_market', 'too_small', 'too_large']);

/**
 * Where a withdrawal's USDC goes: the anchor's account, muxed with the memo
 * id when there is one. A contract account's transfer cannot carry a text or
 * hash memo, so those are refused rather than sent unmatched.
 */
export function withdrawDestination(t: Pick<AnchorTransaction, 'withdraw_anchor_account' | 'withdraw_memo' | 'withdraw_memo_type'>): string {
  const base = t.withdraw_anchor_account;
  if (!base || !StrKey.isValidEd25519PublicKey(base)) throw new Error('the anchor has not said where to send the money yet');
  if (t.withdraw_memo == null || t.withdraw_memo === '') return base;
  if (t.withdraw_memo_type !== 'id' || !/^\d{1,20}$/.test(t.withdraw_memo)) {
    throw new Error('the anchor asks for a kind of memo this account cannot attach, so it could not match the payment');
  }
  return new MuxedAccount(new Account(base, '0'), t.withdraw_memo).accountId();
}

/** USDC amounts as the anchor writes them ("2", "2.5000000") to stroops. */
export function stroopsOf(amount: string): bigint {
  const m = /^(\d{1,12})(?:\.(\d{1,7}))?$/.exec(amount.trim());
  if (!m) throw new Error(`unexpected amount ${amount}`);
  return BigInt(m[1]) * 10_000_000n + BigInt((m[2] ?? '').padEnd(7, '0') || '0');
}

export class AnchorClient {
  constructor(
    readonly config: AnchorConfig,
    readonly toml: AnchorToml,
    private readonly f: typeof fetch = (...a) => fetch(...a),
  ) {}

  static async connect(config: AnchorConfig, f: typeof fetch = (...a) => fetch(...a)) {
    return new AnchorClient(config, await fetchToml(config.domain, f), f);
  }

  private async json<T>(res: Response): Promise<T> {
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new AnchorError(res.status, body.error ?? `${this.config.name} answered ${res.status}`);
    return body;
  }

  /** The SEP-45 challenge for `account`, checked; returns all entries and the one to sign. */
  async challenge(account: string, networkPassphrase: string) {
    if (this.toml.networkPassphrase && this.toml.networkPassphrase !== networkPassphrase) throw new Error(`${this.config.name} is on another network`);
    const url = `${this.toml.webAuthEndpoint}?${new URLSearchParams({ account, home_domain: this.config.domain })}`;
    const { authorization_entries: b64 } = await this.json<{ authorization_entries: string }>(await this.f(url));
    const entries = decodeEntries(b64);
    const mine = checkChallenge(entries, { account, homeDomain: this.config.domain, toml: this.toml, networkPassphrase });
    return { entries, mine };
  }

  /** Sends the signed challenge back for a token. */
  async token(entries: xdr.SorobanAuthorizationEntry[]): Promise<string> {
    const res = await this.f(this.toml.webAuthEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ authorization_entries: encodeEntries(entries) }),
    });
    return (await this.json<{ token: string }>(res)).token;
  }

  /** Starts a deposit or withdrawal of USDC; the person continues on the returned page. */
  async start(kind: 'deposit' | 'withdraw', token: string, account: string): Promise<{ id: string; url: string }> {
    const res = await this.f(`${this.toml.transferServer}/transactions/${kind}/interactive`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ asset_code: 'USDC', asset_issuer: this.config.usdcIssuer, account, lang: 'en' }),
    });
    const r = await this.json<{ type: string; id: string; url: string }>(res);
    if (!r.url || !r.id || !r.url.startsWith('https://')) throw new Error(`${this.config.name} did not return its form`);
    return { id: r.id, url: r.url };
  }

  /** Whether USDC deposits or withdrawals are on, and the anchor's limits per transfer, from SEP-24 `/info`. */
  async limits(kind: 'deposit' | 'withdraw'): Promise<{ enabled: boolean; min?: number; max?: number }> {
    const info = await this.json<Record<string, Record<string, { enabled?: boolean; min_amount?: number; max_amount?: number }>>>(await this.f(`${this.toml.transferServer}/info`));
    const usdc = info[kind]?.USDC;
    return { enabled: Boolean(usdc?.enabled), min: usdc?.min_amount, max: usdc?.max_amount };
  }

  async transaction(token: string, id: string): Promise<AnchorTransaction> {
    const res = await this.f(`${this.toml.transferServer}/transaction?${new URLSearchParams({ id })}`, { headers: { authorization: `Bearer ${token}` } });
    return (await this.json<{ transaction: AnchorTransaction }>(res)).transaction;
  }

  async transactions(token: string, limit = 20): Promise<AnchorTransaction[]> {
    const res = await this.f(`${this.toml.transferServer}/transactions?${new URLSearchParams({ asset_code: 'USDC', limit: String(limit) })}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    return (await this.json<{ transactions: AnchorTransaction[] }>(res)).transactions;
  }
}

export class AnchorError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
