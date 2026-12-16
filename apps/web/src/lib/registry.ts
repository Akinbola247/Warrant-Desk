/**
 * Registry calls a person signs with their passkey, as the arguments the
 * contract expects. The relayer pays; the call's `require_auth` is the
 * person's (or their organization's) smart account.
 */
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { type AccountRow, type ContractCall, chain, relay, rootSecret } from './client';

const REGISTRY = chain.contracts.registry;
const u64 = (n: number | bigint) => nativeToScVal(BigInt(n), { type: 'u64' });
const u32 = (n: number) => nativeToScVal(n, { type: 'u32' });
const str = (s: string) => nativeToScVal(s, { type: 'string' });
const bool = (b: boolean) => xdr.ScVal.scvBool(b);
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(b as never);
const addr = (a: string) => new Address(a).toScVal();
const call = (fn: string, args: xdr.ScVal[]): ContractCall => ({ contract: REGISTRY, fn, args });

export const hexToBytes = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
export const bytesToHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** `sha256(xdr(ScVal::Address(subject)) || salt)`: what a sealed warrant publishes. */
export function sealSubject(subject: string, salt: Uint8Array): Uint8Array {
  const pre = new Address(subject).toScVal().toXDR();
  const buf = new Uint8Array(pre.length + salt.length);
  buf.set(pre);
  buf.set(salt, pre.length);
  return sha256(buf);
}

/**
 * Per-warrant secrets of the filing officer, from their passkey (PRF): the
 * X25519 key the custodians seal the disclosure to, and the salt of a sealed
 * subject. Both follow from the legal instrument's hash, so nothing has to be
 * stored and only that passkey can open what the custodians send.
 */
export function warrantSecrets(root: Uint8Array, docHashHex: string) {
  const enc = new TextEncoder();
  const deliverySecret = hkdf(sha256, root, undefined, enc.encode(`warrant-desk/delivery/v1/${docHashHex}`), 32);
  const salt = hkdf(sha256, root, undefined, enc.encode(`warrant-desk/seal/v1/${docHashHex}`), 32);
  return { deliverySecret, deliveryKey: x25519.getPublicKey(deliverySecret), salt };
}

export const credentialOf = (a: Pick<AccountRow, 'key_data'>) => Uint8Array.from(atob(a.key_data), (c) => c.charCodeAt(0)).slice(65);

export interface FilingInput {
  subject: string;
  sealed: boolean;
  /** Unix seconds; `to` is exclusive and not in the future. */
  from: number;
  to: number;
  embargoDays: number;
  docHashHex: string;
  reference: string;
}

/** Files a warrant from an authority's account. Two passkey prompts: keys, then the signature. */
export async function fileWarrant(account: AccountRow, f: FilingInput): Promise<{ filed?: number; refused?: number; hash: string }> {
  const root = await rootSecret(credentialOf(account));
  const s = warrantSecrets(root, f.docHashHex);
  const subject = f.sealed
    ? xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Sealed'), bytes(sealSubject(f.subject, s.salt))])
    : xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Named'), addr(f.subject)]);
  const r = await relay(account, call('file_warrant', [
    addr(account.address), subject, u64(f.from), u64(f.to), u32(f.embargoDays),
    bytes(hexToBytes(f.docHashHex)), str(f.reference), bytes(s.deliveryKey),
  ]));
  const out = r.returnValue ? (scValToNative(xdr.ScVal.fromXDR(r.returnValue, 'base64')) as [string, bigint]) : undefined;
  return out?.[0] === 'Filed' ? { filed: Number(out[1]), hash: r.hash } : { refused: out ? Number(out[1]) : undefined, hash: r.hash };
}

export const withdrawWarrant = (account: AccountRow, id: number) => relay(account, call('withdraw_warrant', [u64(id)]));

/** Opens a sealed warrant's subject on the public log, from the officer's passkey-derived salt. */
export async function revealSubject(account: AccountRow, id: number, subject: string, docHashHex: string) {
  const { salt } = warrantSecrets(await rootSecret(credentialOf(account)), docHashHex);
  return relay(account, call('reveal_subject', [u64(id), addr(subject), bytes(salt)]));
}

export const voteWarrant = (account: AccountRow, id: number, seat: number, approve: boolean, note: string) =>
  relay(account, call('vote_warrant', [u64(id), u32(seat), bool(approve), str(note)]));

export const voteProposal = (account: AccountRow, id: number, seat: number, approve: boolean, note: string) =>
  relay(account, call('vote', [u64(id), u32(seat), bool(approve), str(note)]));

export const acceptSeat = (account: AccountRow, seat: number) => relay(account, call('accept_seat', [u32(seat)]));

export const acceptNomination = (account: AccountRow, id: number) => relay(account, call('accept_nomination', [u64(id)]));
