/**
 * Passkeys on the product's own site. The passkey's public key controls the
 * account on-chain; its PRF output is the root of the account's private keys,
 * which never leave the page.
 */
import { WarrantDeskError } from './errors.js';

/** Fixed: the same passkey always gives the same keys. */
export const PRF_SALT = new TextEncoder().encode('warrant-desk/root-secret/v1');

export const b64url = (bytes: Uint8Array) => {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const fromB64url = (s: string) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

function closed(err: unknown): never {
  const name = (err as Error)?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') throw new WarrantDeskError('passkey_dismissed', 'The passkey prompt was closed before it finished.');
  if (name === 'InvalidStateError') throw new WarrantDeskError('passkey_exists', 'This device already has a passkey for this account.');
  if (name === 'SecurityError') throw new WarrantDeskError('passkey_origin', 'Passkeys need a secure page (https, or localhost while developing).');
  throw err;
}

function prfOf(cred: PublicKeyCredential): Uint8Array | null {
  const first = (cred.getClientExtensionResults() as { prf?: { results?: { first?: BufferSource } } }).prf?.results?.first;
  if (!first) return null;
  const bytes = first instanceof ArrayBuffer ? new Uint8Array(first) : new Uint8Array(first.buffer, first.byteOffset, first.byteLength);
  return bytes.byteLength === 32 ? new Uint8Array(bytes) : null;
}

/** Whether this browser can make passkeys at all, and whether it says it supports PRF. */
export async function capabilities(): Promise<{ passkeys: boolean; prf: boolean | null }> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) return { passkeys: false, prf: false };
  const caps = (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> }).getClientCapabilities;
  if (!caps) return { passkeys: true, prf: null };
  try {
    const c = await caps.call(PublicKeyCredential);
    return { passkeys: true, prf: 'extension:prf' in c ? Boolean(c['extension:prf']) : null };
  } catch {
    return { passkeys: true, prf: null };
  }
}

export interface NewPasskey {
  credentialId: Uint8Array;
  /** 65-byte uncompressed P-256 public key. */
  publicKey: Uint8Array;
  /** The PRF output, when the authenticator gave it while creating the passkey. */
  root: Uint8Array | null;
}

/** Makes a passkey for this site. `name` is what the person's device shows for it. */
export async function createPasskey(rpName: string, name: string, displayName: string): Promise<NewPasskey> {
  let cred: PublicKeyCredential | null;
  try {
    cred = (await navigator.credentials.create({
      publicKey: {
        rp: { name: rpName },
        user: { id: random(16), name, displayName },
        challenge: random(32),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        timeout: 120_000,
        extensions: { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch (err) {
    closed(err);
  }
  if (!cred) throw new WarrantDeskError('passkey_dismissed', 'The passkey prompt was closed before it finished.');
  const ext = cred.getClientExtensionResults() as { prf?: { enabled?: boolean } };
  if (ext.prf?.enabled === false) {
    throw new WarrantDeskError('prf_unsupported', 'This passkey cannot hold a private balance. Use a passkey from a recent phone, laptop or security key.');
  }
  const r = cred.response as AuthenticatorAttestationResponse;
  if (typeof r.getPublicKey !== 'function' || r.getPublicKeyAlgorithm?.() !== -7) {
    throw new WarrantDeskError('passkey_unsupported', 'This browser did not give a P-256 passkey. Use a current Chrome, Edge, Safari or Firefox.');
  }
  const spki = r.getPublicKey();
  if (!spki) throw new WarrantDeskError('passkey_unsupported', 'This browser did not return the passkey’s public key.');
  // A P-256 SubjectPublicKeyInfo ends with the 65-byte uncompressed point.
  const publicKey = new Uint8Array(spki).slice(-65);
  if (publicKey[0] !== 4) throw new WarrantDeskError('passkey_unsupported', 'The passkey is not a P-256 key.');
  return { credentialId: new Uint8Array(cred.rawId), publicKey, root: prfOf(cred) };
}

/**
 * Asks for a passkey with user verification, also evaluating the PRF. With
 * `credentialIds` empty, the device offers every passkey it has for this site.
 */
export async function usePasskey(challenge: Uint8Array, credentialIds: Uint8Array[] = [], prf = true): Promise<{ credentialId: Uint8Array; root: Uint8Array | null; response: AuthenticatorAssertionResponse }> {
  let cred: PublicKeyCredential | null;
  try {
    cred = (await navigator.credentials.get({
      publicKey: {
        challenge: new Uint8Array(challenge),
        allowCredentials: credentialIds.map((id) => ({ type: 'public-key' as const, id: new Uint8Array(id) })),
        userVerification: 'required',
        timeout: 120_000,
        ...(prf ? { extensions: { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs } : {}),
      },
    })) as PublicKeyCredential | null;
  } catch (err) {
    closed(err);
  }
  if (!cred) throw new WarrantDeskError('passkey_dismissed', 'The passkey prompt was closed before it finished.');
  return { credentialId: new Uint8Array(cred.rawId), root: prf ? prfOf(cred) : null, response: cred.response as AuthenticatorAssertionResponse };
}

export const randomChallenge = () => random(32);
