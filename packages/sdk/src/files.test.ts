import { describe, expect, it } from 'vitest';
import { FILE_OVERHEAD, encryptFile, fingerprintOf, openFile, openFileInfo, openFileKey, shareFileKey } from './files.js';
import { sealingKeypair } from './keys.js';

const bytes = new TextEncoder().encode('%PDF-1.7 the signed order');
const info = { name: 'Order about a person.pdf', type: 'application/pdf' };
const root = (n: number) => new Uint8Array(32).fill(n);

describe('encrypted files', () => {
  it('opens for a passkey it was shared with, name and contents', () => {
    const f = encryptFile(bytes, info);
    expect(f.fingerprint).toBe(fingerprintOf(bytes));
    expect(f.content).toHaveLength(bytes.length + FILE_OVERHEAD);
    const box = shareFileKey(f.key, f.fingerprint, sealingKeypair(root(1)).publicKey, 'passkey-one');
    const key = openFileKey(root(1), box, f.fingerprint, 'passkey-one');
    expect(openFileInfo(key, f.fingerprint, f.info)).toEqual(info);
    expect(openFile(key, f.fingerprint, f.content)).toEqual(bytes);
  });

  it('stays closed to any other passkey, and to another file’s key', () => {
    const f = encryptFile(bytes, info);
    const box = shareFileKey(f.key, f.fingerprint, sealingKeypair(root(1)).publicKey, 'passkey-one');
    expect(() => openFileKey(root(2), box, f.fingerprint, 'passkey-one')).toThrow();
    expect(() => openFileKey(root(1), box, f.fingerprint, 'passkey-two')).toThrow();
    expect(() => openFileKey(root(1), box, 'ab'.repeat(32), 'passkey-one')).toThrow();
    expect(() => openFile(encryptFile(bytes, info).key, f.fingerprint, f.content)).toThrow();
  });

  it('refuses contents that were changed or do not match the fingerprint', () => {
    const f = encryptFile(bytes, info);
    const changed = f.content.slice();
    changed[20] ^= 1;
    expect(() => openFile(f.key, f.fingerprint, changed)).toThrow();
    expect(() => openFile(f.key, fingerprintOf(new Uint8Array([1])), f.content)).toThrow();
  });

  it('does not show the name, nor much about its length', () => {
    const short = encryptFile(bytes, { name: 'a.pdf', type: 'application/pdf' });
    const long = encryptFile(bytes, info);
    expect(short.info.length).toBe(long.info.length);
    expect(new TextDecoder().decode(long.info)).not.toContain('Order');
  });
});
