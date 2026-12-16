import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BarretenbergSync, Fr as BbFr } from '@aztec/bb.js';
import { beforeAll, describe, expect, it } from 'vitest';
import * as c from './crypto.js';
import { keysFromPasskey, openAccountKey, sealingKeypair, shareAccountKey } from './keys.js';

const VECTORS = join(__dirname, '../../../circuits/oz/lib/testdata');
const vec = (name: string) => JSON.parse(readFileSync(join(VECTORS, `${name}.json`), 'utf8')).vectors[0];
const big = (h: string) => BigInt(h);

// Shared inputs from testdata/README.md.
const sk = 0xdeadn, addrF = 0xbeefn, sigma = 1n, sigmaA = 2n, opI = 0xabcdn;
const v = 1000n, r = 42n, vTransfer = 100n, vA = 500n, rE = 0xfeedfacen;

beforeAll(async () => {
  await c.initCrypto();
});

const pt = (p: c.Point) => {
  const { x, y } = c.xy(p);
  return { x: c.toHex32(x), y: c.toHex32(y) };
};

describe('matches the circuit library test vectors', () => {
  it('poseidon_with_domain', () => {
    const t = vec('poseidon_with_domain');
    const ins = Object.values(t.inputs) as string[];
    expect(c.toHex32(c.poseidonWithDomain(big(ins[0]), (ins.slice(1) as string[]).flat().map(big)))).toBe(t.output);
  });

  it('commit', () => expect(pt(c.commit(v, r))).toEqual(vec('commit').output));
  it('scalar_mul', () => {
    const t = vec('scalar_mul');
    expect(pt(c.mul(c.H, big(t.inputs.scalar)))).toEqual(t.output);
  });
  it('vk_from_sk', () => expect(c.toHex32(c.vkFromSk(sk, addrF))).toBe(vec('vk_from_sk').output));
  it('pvk_from_vk', () => expect(pt(c.pvkFromVk(c.vkFromSk(sk, addrF)))).toEqual(vec('pvk_from_vk').output));
  it('dvk_from_vk_op', () =>
    expect(c.toHex32(c.dvkFromVkOp(c.vkFromSk(sk, addrF), opI))).toBe(vec('dvk_from_vk_op').output));
  it('ecdh', () => expect(c.toHex32(c.ecdh(rE, c.H))).toBe(vec('ecdh').output));
  it('derive_spend_r', () =>
    expect(c.toHex32(c.deriveSpendR(c.vkFromSk(sk, addrF), sigma))).toBe(vec('derive_spend_r').output));
  it('derive_allow_r', () => {
    const dvk = c.dvkFromVkOp(c.vkFromSk(sk, addrF), opI);
    expect(c.toHex32(c.deriveAllowR(dvk, sigmaA))).toBe(vec('derive_allow_r').output);
  });
  it('derive_transfer_blind', () => {
    const t = vec('derive_transfer_blind');
    expect(c.toHex32(c.deriveTransferBlind(big(t.inputs.s), big(t.inputs.sigma)))).toBe(t.output);
  });
  it('encrypt_amount', () => {
    const t = vec('encrypt_amount');
    expect(c.toHex32(c.encryptAmount(vTransfer, big(t.inputs.s), big(t.inputs.sigma)))).toBe(t.output);
  });
  it('encrypt_balance', () =>
    expect(c.toHex32(c.encryptBalance(v, c.vkFromSk(sk, addrF), sigma))).toBe(vec('encrypt_balance').output));
  it('encrypt_allowance', () => {
    const dvk = c.dvkFromVkOp(c.vkFromSk(sk, addrF), opI);
    expect(c.toHex32(c.encryptAllowance(vA, dvk, sigmaA))).toBe(vec('encrypt_allowance').output);
  });
  it('sponge_squeeze_2 and 3 agree with vectors and each other', () => {
    const t3 = vec('sponge_squeeze_3');
    const out3 = c.spongeSqueeze3(big(t3.inputs.d), big(t3.inputs.s), big(t3.inputs.sigma)).map(c.toHex32);
    expect(out3).toEqual(t3.output);
    const t2 = vec('sponge_squeeze_2');
    const out2 = c.spongeSqueeze2(big(t2.inputs.d), big(t2.inputs.s), big(t2.inputs.sigma)).map(c.toHex32);
    expect(out2).toEqual(t2.output);
  });
  it('address_to_field', () => {
    const t = JSON.parse(readFileSync(join(VECTORS, 'address_to_field.json'), 'utf8')).vectors;
    for (const { inputs, output } of t) expect(c.toHex32(c.addressToField(inputs.strkey))).toBe(output);
  });
});

describe('Grumpkin', () => {
  it('commit equals Barretenberg pedersenCommit', () => {
    const p = BarretenbergSync.getSingleton().pedersenCommit([new BbFr(v), new BbFr(r)], 0);
    const { x, y } = c.xy(c.commit(v, r));
    expect(x).toBe(c.bytesToBigint(p.x.value));
    expect(y).toBe(c.bytesToBigint(p.y.value));
  });
  it('round-trips the 64-byte encoding', () => {
    const p = c.mul(c.G, 123456789n);
    expect(c.pointFromBytes(c.pointToBytes(p)).equals(p)).toBe(true);
    expect(c.pointFromBytes(new Uint8Array(64)).is0()).toBe(true);
  });
  it('rejects a point off the curve', () => {
    const b = c.pointToBytes(c.G);
    b[63] ^= 1;
    expect(() => c.pointFromBytes(b)).toThrow();
  });
});

describe('sharing an account key with another officer', () => {
  const token = 'CD32XH2IJTPH6FLY4ORDYVV7BXJWP3VTF5UHZZETP2WSCJSFM6LFEB6M';
  const account = 'CAQ73T22RZSJPJZKKJXRKFCDD436HADS7UXBB5U7GZEWE6NU4M6HUYG3';
  const officerRoot = new Uint8Array(32).fill(2);
  const officer = sealingKeypair(officerRoot);
  let founder: ReturnType<typeof keysFromPasskey>;
  beforeAll(async () => {
    await c.initCrypto();
    founder = keysFromPasskey(new Uint8Array(32).fill(1), token, account);
  });

  it('opens to the same keys for the officer it was sealed to', () => {
    const box = shareAccountKey(founder, officer.publicKey, account, 'cred-officer');
    const k = openAccountKey(officerRoot, box, account, 'cred-officer', token);
    expect(k.sk).toBe(founder.sk);
    expect(k.vk).toBe(founder.vk);
  });

  it('does not open for anyone else, or for another account or passkey', () => {
    const box = shareAccountKey(founder, officer.publicKey, account, 'cred-officer');
    expect(() => openAccountKey(new Uint8Array(32).fill(3), box, account, 'cred-officer', token)).toThrow();
    expect(() => openAccountKey(officerRoot, box, token, 'cred-officer', token)).toThrow();
    expect(() => openAccountKey(officerRoot, box, account, 'cred-other', token)).toThrow();
  });

  it('derives a stable sealing key from the passkey', () => {
    expect(sealingKeypair(officerRoot).publicKey).toEqual(officer.publicKey);
  });
});
