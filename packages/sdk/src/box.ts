/**
 * Sealed boxes: ephemeral X25519 → HKDF-SHA256 → AES-256-GCM. Used for key
 * shares between custodian nodes (keys derived from their on-chain ed25519
 * node addresses) and for disclosures to an authority (the per-warrant
 * delivery key recorded on-chain). `aad` binds a box to its context.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

export interface Sealed {
  /** Sender's ephemeral X25519 public key, base64. */
  epk: string;
  nonce: string;
  ciphertext: string;
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const enc = new TextEncoder();

function key(shared: Uint8Array, epk: Uint8Array, rpk: Uint8Array): Uint8Array {
  const info = new Uint8Array([...enc.encode('warrant-desk/box/v1'), ...epk, ...rpk]);
  return hkdf(sha256, shared, undefined, info, 32);
}

export function x25519Keypair(): { secretKey: Uint8Array; publicKey: Uint8Array } {
  const secretKey = x25519.utils.randomSecretKey();
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

export function seal(recipient: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Sealed {
  const eph = x25519Keypair();
  const k = key(x25519.getSharedSecret(eph.secretKey, recipient), eph.publicKey, recipient);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = gcm(k, nonce, aad).encrypt(plaintext);
  return { epk: b64(eph.publicKey), nonce: b64(nonce), ciphertext: b64(ciphertext) };
}

export function open(secretKey: Uint8Array, box: Sealed, aad: Uint8Array): Uint8Array {
  const epk = unb64(box.epk);
  const rpk = x25519.getPublicKey(secretKey);
  const k = key(x25519.getSharedSecret(secretKey, epk), epk, rpk);
  return gcm(k, unb64(box.nonce), aad).decrypt(unb64(box.ciphertext));
}

/** X25519 public key of an ed25519 public key (e.g. a Stellar account's raw key). */
export const edPublicToX25519 = (edPublic: Uint8Array) => ed25519.utils.toMontgomery(edPublic);
/** X25519 secret of an ed25519 seed (e.g. a Stellar secret's raw seed). */
export const edSeedToX25519 = (seed: Uint8Array) => ed25519.utils.toMontgomerySecret(seed);
