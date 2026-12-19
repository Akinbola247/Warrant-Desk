/// <reference types="vite/client" />
/**
 * The browser side of Warrant Desk: talks to the API (same origin, under
 * `/api`), runs WebAuthn, and signs on-chain calls with the person's passkey.
 *
 * One passkey does three jobs:
 *  - signs in to the API (WebAuthn assertion over a server challenge);
 *  - controls the person's smart account (assertion over a Soroban auth digest);
 *  - yields the root secret of their confidential-token keys (PRF), which
 *    never leaves the device.
 */
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { Assertion } from '@warrant-desk/chain';
import type { xdr } from '@stellar/stellar-sdk';
// Only the deployment's addresses here: the SDK and the signing code load when
// something is first signed, keeping them out of every page's first load.
import { deployment } from '@warrant-desk/chain/deployment';

const BASE = '/api';
/** Which deployment this build talks to, fixed at build time (VITE_WD_DEPLOYMENT). */
export const chain = deployment((import.meta.env.VITE_WD_DEPLOYMENT as string | undefined) ?? 'testnet');
const NETWORK_PASSPHRASE = chain.networkPassphrase;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    credentials: 'include',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? res.statusText, data.code);
  return data as T;
}

export async function apiBytes(path: string): Promise<Uint8Array> {
  const res = await fetch(`${BASE}${path}`, { credentials: 'include' });
  if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
  return new Uint8Array(await res.arrayBuffer());
}

// ------------------------------------------------------------ sessions

export type OrgKind = 'business' | 'authority' | 'custodian' | 'operator';

export interface Membership {
  id: string;
  kind: OrgKind;
  legal_name: string;
  country: string;
  authority_kind: string | null;
  status: string;
  role: 'owner' | 'admin' | 'officer' | 'member';
}

export interface AccountRow {
  address: string;
  label: string;
  org_id: string | null;
  status: 'pending' | 'deployed' | 'failed';
  deploy_tx: string | null;
  /** Classic G deposit address for public USDC (Circle, employers). Null until provisioned. */
  deposit_g?: string | null;
  /** Key data of the passkey this person signs with: the creator's, or their own when given access. */
  key_data: string;
  credential_id: string;
  /**
   * For an officer given access: the account's rule for each contract they may
   * call with their passkey. For a team member, only the narrow ones (the bank
   * anchor's sign-in); everything else they sign through `member`.
   */
  rules?: Record<string, number> | null;
  /** For a team member: their own passkey account, a delegated signer on the account's owner rule. */
  member?: string | null;
  /** For a team member whose access ends: its last ledger. */
  valid_until?: number | string | null;
  /** For an officer given access to a balance: the account's spending key, sealed to their passkey. */
  sealed_key?: { epk: string; nonce: string; ciphertext: string } | null;
  /** The passkey that created the account and holds its owner rule. */
  creator_credential_id?: string;
}

export interface BusinessDetails {
  registrationNumber: string;
  registry: string;
  address: string;
  website?: string;
}

export interface Verification {
  status: 'not_started' | 'pending' | 'on_hold' | 'approved' | 'retry' | 'rejected';
  tier?: 'basic' | 'full';
  country?: string;
  /** Why it did not succeed, in words the person can act on. */
  reason?: string | null;
  onchain_tx?: string;
  onchain_at?: string;
  /** For a business: the registration under review or approved. */
  business?: BusinessDetails | null;
  /** For a person: how this server verifies people. Self, or its compliance desk when Self is not set up. */
  method?: 'self' | 'desk';
  /** For a person: who made this record. */
  by?: 'self' | 'desk';
}

export interface Me {
  user: { id: string; email: string; name: string; created_at: string };
  organizations: Membership[];
  accounts: AccountRow[];
  passkeys: { credential_id: string; label: string | null; device_type: string; backed_up: boolean; created_at: string; last_used_at: string | null; can_receive: boolean }[];
  verification: Verification;
  chain: { network: string; verifier: string; factory: string };
}

export const sendEmailCode = (email: string) => api<{ sent: boolean }>('/auth/email-code', { email });

// The passkey this browser last used, so the next sign-in can name it and go
// straight to the fingerprint or face prompt instead of a list of passkeys.
// Only its public id and the person's name are kept: neither is a secret.
const REMEMBERED = 'wd_passkey';

export interface RememberedPasskey {
  id: string;
  name: string;
  /** How the browser reaches it; 'internal' means on this device. */
  transports?: string[];
}

export function rememberedPasskey(): RememberedPasskey | null {
  try {
    const v = JSON.parse(localStorage.getItem(REMEMBERED) ?? 'null');
    if (!v || typeof v.id !== 'string' || typeof v.name !== 'string') return null;
    return { id: v.id, name: v.name, transports: Array.isArray(v.transports) ? v.transports.filter((t: unknown) => typeof t === 'string') : undefined };
  } catch {
    return null;
  }
}

function remember(p: RememberedPasskey) {
  try {
    localStorage.setItem(REMEMBERED, JSON.stringify(p));
  } catch {
    // Storage may be off (private mode); sign-in then shows the browser's list.
  }
}

export function forgetPasskey() {
  clearRoot();
  try {
    localStorage.removeItem(REMEMBERED);
  } catch {
    // nothing to forget
  }
}

export interface SignUpStart {
  name: string;
  challengeId: string;
  options: never;
}

/**
 * The first half of signing up: proves the email, with its code or with an
 * invitation, and gets what the passkey is made from. Kept apart from making
 * the passkey so a wrong code is known at once, and a closed passkey prompt
 * can be tried again without a new code.
 */
export async function startSignUp(input: { name: string; email: string; code: string } | { name: string; invitation: string }): Promise<SignUpStart> {
  return { name: input.name, ...(await api<{ challengeId: string; options: never }>('/auth/register/options', input)) };
}

/** Creates the passkey and the person; their account is deployed behind the scenes. */
export async function finishSignUp(start: SignUpStart) {
  const response = await startRegistration({ optionsJSON: start.options, overrideCreateOptions: withPrf });
  keepPrf(response.id, response.clientExtensionResults);
  const out = await api<{ userId: string; account: string }>('/auth/register', { challengeId: start.challengeId, response: withoutSecret(response) });
  remember({ id: response.id, name: start.name, transports: response.response.transports });
  return out;
}

/**
 * Signs in with a passkey, always naming which one so the device goes straight
 * to its fingerprint or face prompt: the one given by `email`, else the one
 * remembered from this browser. With neither, the browser lists its passkeys.
 */
export async function signIn(by: { email?: string } = {}) {
  const hint = by.email ? null : rememberedPasskey();
  const { challengeId, options } = await api<{ challengeId: string; options: never }>(
    '/auth/login/options',
    by.email ? { email: by.email } : hint ? { credentialId: hint.id, transports: hint.transports } : {},
  );
  const response = await startAuthentication({ optionsJSON: options, overrideGetOptions: withPrf });
  keepPrf(response.id, response.clientExtensionResults);
  try {
    const out = await api<{ userId: string; name: string; transports: string[] }>('/auth/login', { challengeId, response: withoutSecret(response) });
    remember({ id: response.id, name: out.name, transports: out.transports });
    return out;
  } catch (err) {
    // The server no longer knows this passkey: stop asking for it.
    if (err instanceof ApiError && err.status === 401 && hint?.id === response.id) forgetPasskey();
    throw err;
  }
}

export const signOut = () => {
  clearRoot();
  return api('/auth/logout', {});
};
export const me = () => api<Me>('/me');

// ------------------------------------------------------------ passkey operations

const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const PRF_SALT = new TextEncoder().encode('warrant-desk/root-secret/v1');
const ROOT_STORE = 'wd_root';

function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Same ceremony as sign-in or sign-up, also deriving the wallet keys. */
function withPrf<T extends { publicKey?: { extensions?: object } }>(options: T): T {
  const pk = options.publicKey;
  if (pk) pk.extensions = { ...pk.extensions, prf: { eval: { first: PRF_SALT } } };
  return options;
}

let memoryRoot: { id: string; root: Uint8Array } | null = null;

function persistRoot(id: string, root: Uint8Array) {
  memoryRoot = { id, root };
  try {
    sessionStorage.setItem(ROOT_STORE, JSON.stringify({ id, root: btoa(String.fromCharCode(...root)) }));
  } catch {
    // Private mode: the keys last until this page is closed.
  }
}

function keepPrf(id: string, results: { prf?: { results?: { first?: unknown } } } | undefined) {
  const first = results?.prf?.results?.first;
  const bytes = first instanceof ArrayBuffer
    ? new Uint8Array(first)
    : ArrayBuffer.isView(first)
      ? new Uint8Array(first.buffer, first.byteOffset, first.byteLength)
      : null;
  if (bytes?.byteLength === 32) persistRoot(id, bytes);
}

/** The root secret stays in this tab. The server only needs the signature. */
function withoutSecret<T extends { clientExtensionResults: { prf?: unknown } }>(response: T): T {
  const { prf: _drop, ...rest } = response.clientExtensionResults;
  return { ...response, clientExtensionResults: rest };
}

/** The sign-in passkey already derived this. Null until that ceremony, or after sign-out. */
export function cachedRoot(credentialId?: string): Uint8Array | null {
  if (memoryRoot && (!credentialId || memoryRoot.id === credentialId)) return memoryRoot.root;
  try {
    const v = JSON.parse(sessionStorage.getItem(ROOT_STORE) ?? 'null') as { id?: string; root?: string } | null;
    if (!v || typeof v.id !== 'string' || typeof v.root !== 'string') return null;
    if (credentialId && v.id !== credentialId) return memoryRoot?.root ?? null;
    const root = fromB64(v.root);
    memoryRoot = { id: v.id, root };
    return root;
  } catch {
    return null;
  }
}

export function clearRoot() {
  memoryRoot = null;
  try {
    sessionStorage.removeItem(ROOT_STORE);
  } catch {
    // nothing stored
  }
}

/** A WebAuthn assertion over `challenge` from one credential, with user verification. */
async function assert(credentialId: Uint8Array, challenge: Uint8Array, prf = false) {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: new Uint8Array(challenge),
      allowCredentials: [{ type: 'public-key', id: new Uint8Array(credentialId) }],
      userVerification: 'required',
      timeout: 120_000,
      ...(prf ? { extensions: { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs } : {}),
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('The passkey prompt was dismissed');
  return cred;
}

/**
 * The 32-byte root secret of the confidential-token keys, from the passkey's
 * PRF. Throws on authenticators without PRF: those cannot hold a balance.
 */
export async function rootSecret(credentialId: Uint8Array): Promise<Uint8Array> {
  const id = b64url(credentialId);
  const known = cachedRoot();
  if (known) return known;
  const cred = await assert(credentialId, crypto.getRandomValues(new Uint8Array(32)), true);
  const out = (cred.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf?.results?.first;
  if (!out) throw new Error('This passkey cannot open a private balance. Use a passkey from a recent phone, laptop or security key.');
  const root = new Uint8Array(out);
  persistRoot(id, root);
  return root;
}

/** The passkey whose root secret this tab already holds, from signing in. */
export function heldPasskey(): { id: string; root: Uint8Array } | null {
  cachedRoot();
  return memoryRoot;
}

/** The root secret of one of these passkeys: the one in use, else whichever the person confirms with. */
export async function passkeyRoot(credentialIds: string[]): Promise<{ id: string; root: Uint8Array }> {
  const held = heldPasskey();
  if (held && credentialIds.includes(held.id)) return held;
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: credentialIds.map((id) => ({ type: 'public-key' as const, id: new Uint8Array(fromB64(id.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (id.length % 4)) % 4))) })),
      userVerification: 'required',
      timeout: 120_000,
      extensions: { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('The passkey prompt was dismissed');
  const out = (cred.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf?.results?.first;
  if (!out) throw new Error('This passkey cannot open private documents. Use a passkey from a recent phone, laptop or security key.');
  const root = new Uint8Array(out);
  const id = b64url(new Uint8Array(cred.rawId));
  persistRoot(id, root);
  return { id, root };
}

export interface ContractCall {
  contract: string;
  fn: string;
  args: xdr.ScVal[];
}

export interface Relayed {
  hash: string;
  ledger: number;
  returnValue?: string;
  feeCharged: number;
}

/**
 * Runs a contract call from `account`, signed with this person's passkey and
 * paid by the operator's relayer: under the owner rule for the account's
 * creator, under their own rules for an officer given access. One passkey
 * prompt per authorization entry.
 *
 * The verifier is the one stored with this passkey on the account, not the
 * deployment's current verifier. Those differ for an account created before
 * the contracts were redeployed, and the account rejects the other one.
 */
const signerVerifiers = new Map<string, Promise<string>>();

function verifierFor(account: Pick<AccountRow, 'address' | 'key_data'>, keyData: Uint8Array): Promise<string> {
  const cacheKey = `${account.address}:${account.key_data}`;
  const cached = signerVerifiers.get(cacheKey);
  if (cached) return cached;
  const pending = import('@warrant-desk/chain').then(({ signerVerifier }) => signerVerifier(chain, account.address, keyData));
  pending.catch(() => signerVerifiers.delete(cacheKey));
  signerVerifiers.set(cacheKey, pending);
  return pending;
}

type Signer = Pick<AccountRow, 'address' | 'key_data' | 'rules' | 'member' | 'valid_until'>;

/** Said when a team member's access to an account has ended. */
export const ACCESS_ENDED = 'Your access to this account has ended. Ask the person who created it to renew it.';

/**
 * Signs one authorization entry for `account` with this person's passkey, in
 * one prompt. The account's creator signs under the owner rule; an officer
 * given access under their own rules; a team member through their own
 * account, which adds a second entry approving for them (or, for the few
 * contracts they hold a rule for, such as a bank anchor's sign-in, under that
 * rule). An entry for another address is returned unchanged.
 */
export async function signEntries(account: Signer, entry: xdr.SorobanAuthorizationEntry, validUntilLedger: number, latestLedger = validUntilLedger - 60): Promise<xdr.SorobanAuthorizationEntry[]> {
  const { Address } = await import('@stellar/stellar-sdk');
  const { addressCredentials, contextContracts, signAsMember, signWithPasskey, scopedRules } = await import('@warrant-desk/chain');
  const creds = addressCredentials(entry.credentials);
  if (!creds || Address.fromScAddress(creds.address).toString() !== account.address) return [entry];
  const keyData = fromB64(account.key_data);
  const credentialId = keyData.slice(65);
  const getAssertion = async (challenge: Uint8Array): Promise<Assertion> => {
    const r = (await assert(credentialId, challenge)).response as AuthenticatorAssertionResponse;
    return {
      authenticatorData: new Uint8Array(r.authenticatorData),
      clientDataJSON: new Uint8Array(r.clientDataJSON),
      signature: new Uint8Array(r.signature),
    };
  };
  if (account.member) {
    if (account.valid_until != null && Number(account.valid_until) < latestLedger) throw new Error(ACCESS_ENDED);
    const rules = account.rules ?? {};
    if (!contextContracts(entry.rootInvocation).every((c) => c && rules[c] !== undefined)) {
      const verifier = await verifierFor({ address: account.member, key_data: account.key_data }, keyData);
      const s = await signAsMember(entry, { account: account.member, verifier, keyData }, getAssertion, validUntilLedger, NETWORK_PASSPHRASE);
      return [s.entry, s.delegate];
    }
  }
  const verifier = await verifierFor(account, keyData);
  const ruleFor = account.rules ? scopedRules(account.rules) : undefined;
  return [await signWithPasskey(entry, { account: account.address, verifier, keyData }, getAssertion, validUntilLedger, NETWORK_PASSPHRASE, ruleFor)];
}

/** The same, for an entry that must stay a single entry (a bank anchor's sign-in). */
export async function signEntry(account: Signer, entry: xdr.SorobanAuthorizationEntry, validUntilLedger: number): Promise<xdr.SorobanAuthorizationEntry> {
  const out = await signEntries(account, entry, validUntilLedger);
  if (out.length !== 1) throw new Error('your access to this account does not cover this sign-in');
  return out[0];
}

/** What the account's team needs before a call can be sent: more than one person. */
export interface NeedsApproval {
  people: number;
  /** The account's creator must be one of them (a change to the account itself). */
  admin: boolean;
}

/** A call signed by this person, ready to send, or to wait for the others' approval. */
export interface SignedCall {
  contract: string;
  fn: string;
  args: string[];
  auth: string[];
  anchor?: { id: string; token: string };
  /** Set when one person is not enough: the call has to wait for approval. */
  approval?: NeedsApproval;
}

/** What a request for approval is, in a few words, for the people asked to approve it. */
export interface Ask {
  kind: 'pay' | 'withdraw' | 'bank' | 'payroll' | 'team';
  title: string;
}

/** Said in place of a result when a call now waits for other officers to approve it. */
export class SentForApproval extends Error {
  constructor(
    readonly id: string,
    readonly need: NeedsApproval,
  ) {
    super(need.admin ? 'This change now waits for another officer to approve it.' : `This now waits for ${need.people - 1 === 1 ? 'another officer' : `${need.people - 1} more officers`} to approve it.`);
  }
}

/** What the relayer asks to be signed for a call, before anyone signs it. */
export interface Prepared {
  auth: string[];
  latestLedger: number;
  validUntilLedger: number;
  approval?: NeedsApproval;
}

/**
 * The entry to sign for `call`, shaped like `like`'s: the same account and
 * expiry, a fresh nonce. For the payments of a list waiting for approval
 * after the first: each is proved against the balance the one before
 * leaves, which the chain will hold only once that one is sent, so it cannot
 * be simulated now. It is simulated, with every signature, when it is sent.
 */
async function preparedLike(like: Prepared, call: ContractCall): Promise<Prepared> {
  const [{ Address, xdr: X }, { addressCredentials }] = await Promise.all([import('@stellar/stellar-sdk'), import('@warrant-desk/chain')]);
  if (like.auth.length !== 1) throw new Error('only a call with one signature can follow another in a list');
  const t = X.SorobanAuthorizationEntry.fromXDR(like.auth[0], 'base64');
  const c = addressCredentials(t.credentials);
  if (!c || t.rootInvocation.subInvocations.length) throw new Error('this call cannot follow another in a list');
  const nonce = new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigInt64(0);
  const creds = new X.SorobanAddressCredentials({ address: c.address, nonce, signatureExpirationLedger: 0, signature: X.ScVal.scvVoid() });
  const entry = new X.SorobanAuthorizationEntry({
    credentials: t.credentials.type === 'sorobanCredentialsAddress' ? X.SorobanCredentials.sorobanCredentialsAddress(creds) : X.SorobanCredentials.sorobanCredentialsAddressV2(creds),
    rootInvocation: new X.SorobanAuthorizedInvocation({
      function: X.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new X.InvokeContractArgs({ contractAddress: new Address(call.contract).toScAddress(), functionName: call.fn, args: call.args }),
      ),
      subInvocations: [],
    }),
  });
  return { ...like, auth: [entry.toXDR('base64')] };
}

/**
 * Prepares a call from `account` and signs it with this person's passkey
 * (one prompt), without sending it. `like`: the call before it in a list
 * waiting for approval, whose shape this one takes (see `preparedLike`).
 */
export async function signCall(account: Signer, call: ContractCall, anchor?: { id: string; token: string }, like?: Prepared): Promise<SignedCall & { prepared: Prepared }> {
  const body = { contract: call.contract, fn: call.fn, args: call.args.map((a) => a.toXDR('base64')), ...(anchor ? { anchor } : {}) };
  const prep = like?.approval ? await preparedLike(like, call) : await api<Prepared>('/relay/prepare', body);
  const { xdr: X } = await import('@stellar/stellar-sdk');
  const auth: string[] = [];
  for (const entry of prep.auth) {
    for (const signed of await signEntries(account, X.SorobanAuthorizationEntry.fromXDR(entry, 'base64'), prep.validUntilLedger, prep.latestLedger)) auth.push(signed.toXDR('base64'));
  }
  return { ...body, auth, prepared: prep, ...(prep.approval ? { approval: prep.approval } : {}) };
}

/** Only what the API takes for a signed call. */
const wire = ({ contract, fn, args, auth, anchor }: SignedCall) => ({ contract, fn, args, auth, ...(anchor ? { anchor } : {}) });

/** Sends a signed call; the relayer pays the fee. */
export const submitSigned = (signed: SignedCall) => api<Relayed>('/relay/submit', wire(signed));

/** Asks the account's team to approve calls this person has signed. */
export async function askApproval(account: string, ask: Ask, calls: SignedCall[], after?: unknown): Promise<string> {
  const items = calls.map(wire);
  const r = await api<{ id: string }>('/approvals', { account, ...ask, items, ...(after ? { after } : {}) });
  return r.id;
}

/**
 * Runs a contract call from `account`, signed with this person's passkey and
 * paid by the operator's relayer. `anchor` names the bank anchor's
 * transaction when the call is the payment that anchor is waiting for.
 *
 * When the account's team needs more than one person for it, the call is
 * not sent: it waits for the others' approval, and this throws
 * `SentForApproval`. `ask` says what it is, for them.
 */
export async function relay(account: Signer, call: ContractCall, anchor?: { id: string; token: string }, ask?: Ask): Promise<Relayed> {
  const signed = await signCall(account, call, anchor);
  if (signed.approval) {
    const id = await askApproval(account.address, ask ?? { kind: 'team', title: 'A change to the account' }, [signed]);
    throw new SentForApproval(id, signed.approval);
  }
  return submitSigned(signed);
}
