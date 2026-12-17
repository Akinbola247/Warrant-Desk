/**
 * Files only named people can open. Each file is encrypted with its own random
 * key (AES-256-GCM), and that key is sealed to the sealing key of every
 * passkey allowed to open it (see `sealingKeypair`). Whoever stores the result
 * sees its size and fingerprint, and neither the contents nor the file's name.
 *
 * Everything is bound to the fingerprint, the SHA-256 of the file itself, so
 * opening a file also proves it is the one the fingerprint names.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { type Sealed, open, seal } from './box.js';
import { sealingKeypair } from './keys.js';

export interface FileInfo {
  name: string;
  type: string;
}

/** What encryption adds to a file: the nonce and the tag. */
export const FILE_OVERHEAD = 12 + 16;
/** File names are padded to a multiple of this, so their length says little. */
const PAD = 128;

const enc = new TextEncoder();
const aad = (part: string, fingerprint: string) => enc.encode(`warrant-desk/file/v1/${part}/${fingerprint}`);

function encrypt(key: Uint8Array, plain: Uint8Array, context: Uint8Array): Uint8Array {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const sealed = gcm(key, nonce, context).encrypt(plain);
  const out = new Uint8Array(12 + sealed.length);
  out.set(nonce);
  out.set(sealed, 12);
  return out;
}

const decrypt = (key: Uint8Array, sealed: Uint8Array, context: Uint8Array) => gcm(key, sealed.subarray(0, 12), context).decrypt(sealed.subarray(12));

export const fingerprintOf = (bytes: Uint8Array) => bytesToHex(sha256(bytes));

export function encryptFile(bytes: Uint8Array, info: FileInfo): { key: Uint8Array; fingerprint: string; info: Uint8Array; content: Uint8Array } {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const fingerprint = fingerprintOf(bytes);
  const json = enc.encode(JSON.stringify(info));
  const padded = new Uint8Array(Math.ceil(json.length / PAD) * PAD).fill(0x20);
  padded.set(json);
  return { key, fingerprint, info: encrypt(key, padded, aad('info', fingerprint)), content: encrypt(key, bytes, aad('content', fingerprint)) };
}

export const openFileInfo = (key: Uint8Array, fingerprint: string, info: Uint8Array): FileInfo => JSON.parse(new TextDecoder().decode(decrypt(key, info, aad('info', fingerprint))));

/** Throws unless the contents are exactly the file the fingerprint names. */
export function openFile(key: Uint8Array, fingerprint: string, content: Uint8Array): Uint8Array {
  const bytes = decrypt(key, content, aad('content', fingerprint));
  if (fingerprintOf(bytes) !== fingerprint) throw new Error('the file does not match its fingerprint');
  return bytes;
}

const keyAad = (fingerprint: string, credentialId: string) => enc.encode(`warrant-desk/file-key/v1/${fingerprint}/${credentialId}`);

/** Lets the passkey `credentialId`, whose sealing key is `recipient`, open the file. */
export const shareFileKey = (key: Uint8Array, fingerprint: string, recipient: Uint8Array, credentialId: string): Sealed => seal(recipient, key, keyAad(fingerprint, credentialId));

/** The file's key, opened with the passkey's own root secret. Throws if it was not shared with it. */
export const openFileKey = (rootSecret: Uint8Array, box: Sealed, fingerprint: string, credentialId: string): Uint8Array =>
  open(sealingKeypair(rootSecret).secretKey, box, keyAad(fingerprint, credentialId));

export { sealingKeypair };
