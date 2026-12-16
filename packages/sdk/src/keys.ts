/**
 * Account keys. The root secret is 32 bytes from the holder's passkey (the
 * WebAuthn PRF extension), so keys are re-derived on every device the
 * passkey syncs to and never stored. Each token contract gets its own keys.
 */
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { type Sealed, open, seal } from './box.js';
import { FR, H, type Point, addressToField, bigintToBytes32, bytesToBigint, mul, pointToBytes, pvkFromVk, vkFromSk } from './crypto.js';

export interface AccountKeys {
  /** Spending secret `sk`. Never leaves the device. */
  sk: bigint;
  /** Viewing key `vk = Poseidon2(VK, sk, addr_f)`: decrypts own balances and incoming amounts. */
  vk: bigint;
  /** `Y = sk·H`, registered on-chain. */
  Y: Point;
  /** `PVK = vk·H`, registered on-chain: senders encrypt to it. */
  PVK: Point;
  /** `address_to_field(token)`. */
  addrF: bigint;
}

const enc = new TextEncoder();

/**
 * `sk` from the passkey secret, uniform in `[1, r)`. Bound to the account as
 * well as the token: one person's personal and organization accounts must not
 * register the same `Y`, or they would be publicly linkable.
 */
export function deriveSpendingKey(rootSecret: Uint8Array, token: string, account: string): bigint {
  if (rootSecret.length !== 32) throw new Error('root secret must be 32 bytes');
  for (let counter = 0; ; counter++) {
    const okm = hkdf(sha256, rootSecret, enc.encode('warrant-desk'), enc.encode(`spending-key/v2/${token}/${account}/${counter}`), 48);
    const sk = bytesToBigint(okm) % FR;
    if (sk !== 0n) return sk;
  }
}

export function accountKeys(sk: bigint, token: string): AccountKeys {
  const addrF = addressToField(token);
  const vk = vkFromSk(sk, addrF);
  if (vk === 0n) throw new Error('degenerate viewing key');
  return { sk, vk, Y: mul(H, sk), PVK: pvkFromVk(vk), addrF };
}

export const keysFromPasskey = (rootSecret: Uint8Array, token: string, account: string) =>
  accountKeys(deriveSpendingKey(rootSecret, token, account), token);

/** The `RegisterPayload` the token stores: `{ y, pvk }` as 64-byte points. */
export function registerPayload(k: AccountKeys): { y: Uint8Array; pvk: Uint8Array } {
  return { y: pointToBytes(k.Y), pvk: pointToBytes(k.PVK) };
}

// ---------------------------------------------------------------- sharing an account's keys

/**
 * Officers of an organization share its account. The account's spending key
 * comes from the passkey of the officer who created it; to let another
 * officer hold the balance, the creator seals the key to that officer. Each
 * passkey has a sealing key pair, from its own root secret, whose public half
 * the officer publishes. The box is bound to the account and to the
 * recipient's passkey, so it cannot be replayed to another of either.
 */
export function sealingKeypair(rootSecret: Uint8Array): { secretKey: Uint8Array; publicKey: Uint8Array } {
  if (rootSecret.length !== 32) throw new Error('root secret must be 32 bytes');
  const secretKey = hkdf(sha256, rootSecret, enc.encode('warrant-desk'), enc.encode('sealing-key/v1'), 32);
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

const shareAad = (account: string, credentialId: string) => enc.encode(`warrant-desk/account-key/v1/${account}/${credentialId}`);

/** Seals `keys.sk` to the officer whose passkey `credentialId` published `recipient`. */
export function shareAccountKey(keys: AccountKeys, recipient: Uint8Array, account: string, credentialId: string): Sealed {
  return seal(recipient, bigintToBytes32(keys.sk), shareAad(account, credentialId));
}

/** Opens a shared account key with the recipient's own root secret. Throws if it is not theirs. */
export function openAccountKey(rootSecret: Uint8Array, box: Sealed, account: string, credentialId: string, token: string): AccountKeys {
  const sk = bytesToBigint(open(sealingKeypair(rootSecret).secretKey, box, shareAad(account, credentialId)));
  if (sk === 0n || sk >= FR) throw new Error('the shared key is not a valid spending key');
  return accountKeys(sk, token);
}
