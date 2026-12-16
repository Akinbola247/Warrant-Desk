import { Keypair } from '@stellar/stellar-base';
import { describe, expect, it } from 'vitest';
import { edPublicToX25519, edSeedToX25519, open, seal, x25519Keypair } from './box.js';

const aad = new TextEncoder().encode('warrant:7|seat:2');

describe('sealed boxes', () => {
  it('opens only with the recipient key and the same context', () => {
    const r = x25519Keypair();
    const box = seal(r.publicKey, new TextEncoder().encode('partials'), aad);
    expect(new TextDecoder().decode(open(r.secretKey, box, aad))).toBe('partials');
    expect(() => open(x25519Keypair().secretKey, box, aad)).toThrow();
    expect(() => open(r.secretKey, box, new TextEncoder().encode('warrant:8|seat:2'))).toThrow();
  });

  it('reaches a Stellar node key through its ed25519 → X25519 conversion', () => {
    const node = Keypair.random();
    const box = seal(edPublicToX25519(node.rawPublicKey()), new Uint8Array([1, 2, 3]), aad);
    expect(open(edSeedToX25519(node.rawSecretKey()), box, aad)).toEqual(new Uint8Array([1, 2, 3]));
  });
});
