/**
 * Cryptographic primitives of OpenZeppelin's confidential token, reproduced
 * off-chain. Every function here must match `circuits/oz/lib/src/lib.nr` and
 * the contract bit for bit; `crypto.test.ts` checks each one against the
 * library's published test vectors.
 *
 * - Fields: `Fr` is BN254's scalar field, which is also Grumpkin's base field.
 *   Grumpkin's group order is BN254's base-field modulus.
 * - Poseidon2 runs in Barretenberg itself (bb.js), not a re-implementation.
 * - Grumpkin arithmetic is @noble/curves with Grumpkin's parameters.
 */
import { BarretenbergSync, Fr as BbFr } from '@aztec/bb.js';
import { weierstrass } from '@noble/curves/abstract/weierstrass.js';
import { StrKey } from '@stellar/stellar-base';

/** BN254 scalar field modulus `r`: circuit field and Grumpkin coordinates. */
export const FR = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
/** Grumpkin group order (BN254 base-field modulus). Scalars live mod this. */
export const GRUMPKIN_ORDER = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;

export const Domain = {
  ADDRESS: 1n,
  VIEWING_KEY: 2n,
  DELEGATION_VIEWING_KEY: 3n,
  SPEND_RANDOMNESS: 4n,
  TRANSFER_BLINDING: 5n,
  TRANSFER_AMOUNT: 6n,
  ENCRYPTED_BALANCE: 7n,
  ENCRYPTED_ALLOWANCE: 8n,
  ALLOWANCE_RANDOMNESS: 9n,
  ESCROWED_DELEGATION_VIEWING_KEY: 10n,
  AUDITOR_SENDER: 11n,
  AUDITOR_RECIPIENT: 12n,
  ECDH_SHARED_SECRET: 13n,
  ESCROWED_ALLOWANCE_BLINDING_AUDITOR: 17n,
} as const;

// ------------------------------------------------------------ field helpers

export const fr = (x: bigint): bigint => ((x % FR) + FR) % FR;

export function toHex32(x: bigint): string {
  return '0x' + x.toString(16).padStart(64, '0');
}

export function bytesToBigint(b: Uint8Array): bigint {
  let x = 0n;
  for (const byte of b) x = (x << 8n) | BigInt(byte);
  return x;
}

export function bigintToBytes32(x: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let v = x;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (v !== 0n) throw new Error('value does not fit in 32 bytes');
  return out;
}

// ------------------------------------------------------------ Poseidon2

let bb: BarretenbergSync | undefined;

/** Loads Barretenberg once. Call before any hash. */
export async function initCrypto(): Promise<void> {
  bb ??= await BarretenbergSync.initSingleton();
}

function permute(state: bigint[]): bigint[] {
  if (!bb) throw new Error('initCrypto() has not been awaited');
  return bb.poseidon2Permutation(state.map((x) => new BbFr(x))).map((f) => bytesToBigint(f.value));
}

const IV_BASE = 1n << 64n;

/** Poseidon2 sponge, rate 3 / capacity 1, IV `len·2^64` (lib.nr `sponge`). */
function sponge(inputs: bigint[]): bigint {
  let state = [0n, 0n, 0n, BigInt(inputs.length) * IV_BASE];
  const full = Math.floor(inputs.length / 3);
  for (let i = 0; i < full; i++) {
    for (let j = 0; j < 3; j++) state[j] = fr(state[j] + inputs[i * 3 + j]);
    state = permute(state);
  }
  const rem = inputs.length - full * 3;
  if (rem !== 0 || inputs.length === 0) {
    for (let j = 0; j < rem; j++) state[j] = fr(state[j] + inputs[full * 3 + j]);
    state = permute(state);
  }
  return state[0];
}

/** The single hashing entry point: the domain tag is absorbed first. */
export function poseidonWithDomain(d: bigint, inputs: bigint[]): bigint {
  return sponge([d, ...inputs.map(fr)]);
}

/** One permutation over `[d, s, sigma, 3·2^64]`, three lanes out. */
export function spongeSqueeze3(d: bigint, s: bigint, sigma: bigint): [bigint, bigint, bigint] {
  const st = permute([d, fr(s), fr(sigma), 3n * IV_BASE]);
  return [st[0], st[1], st[2]];
}

export function spongeSqueeze2(d: bigint, s: bigint, sigma: bigint): [bigint, bigint] {
  const [a, b] = spongeSqueeze3(d, s, sigma);
  return [a, b];
}

// ------------------------------------------------------------ Grumpkin

const Grumpkin = weierstrass({
  p: FR,
  n: GRUMPKIN_ORDER,
  h: 1n,
  a: 0n,
  b: FR - 17n,
  Gx: 0x083e7911d835097629f0067531fc15cafd79a89beecb39903f69572c636f4a5an,
  Gy: 0x1a7f5efaad7f315c25a918f30cc8d7333fccab7ad7c90f14de81bcc528f9935dn,
});

export type Point = InstanceType<typeof Grumpkin>;

/** Pedersen generators G and H (Barretenberg DEFAULT_DOMAIN_SEPARATOR). */
export const G: Point = Grumpkin.BASE;
export const H: Point = Grumpkin.fromAffine({
  x: 0x054aa86a73cb8a34525e5bbed6e43ba1198e860f5f3950268f71df4591bde402n,
  y: 0x209dcfbf2cfb57f9f6046f44d71ac6faf87254afc7407c04eb621a6287cac126n,
});
export const IDENTITY: Point = Grumpkin.ZERO;

/**
 * `s·P`. Circuit scalars are `Fr` elements; reducing them mod the group
 * order gives the same point, since `s·P` only depends on `s mod n`.
 */
export function mul(p: Point, s: bigint): Point {
  const k = ((s % GRUMPKIN_ORDER) + GRUMPKIN_ORDER) % GRUMPKIN_ORDER;
  return k === 0n || p.is0() ? IDENTITY : p.multiply(k);
}

/** `be(x) || be(y)`, 64 bytes; the identity encodes as all zeros. */
export function pointToBytes(p: Point): Uint8Array {
  const out = new Uint8Array(64);
  if (p.is0()) return out;
  const { x, y } = p.toAffine();
  out.set(bigintToBytes32(x), 0);
  out.set(bigintToBytes32(y), 32);
  return out;
}

export function pointFromBytes(b: Uint8Array): Point {
  if (b.length !== 64) throw new Error('point must be 64 bytes');
  const x = bytesToBigint(b.subarray(0, 32));
  const y = bytesToBigint(b.subarray(32));
  if (x === 0n && y === 0n) return IDENTITY;
  const p = Grumpkin.fromAffine({ x, y });
  p.assertValidity();
  return p;
}

export function pointFromXY(x: bigint, y: bigint): Point {
  const p = Grumpkin.fromAffine({ x, y });
  p.assertValidity();
  return p;
}

export function xy(p: Point): { x: bigint; y: bigint } {
  return p.toAffine();
}

// ------------------------------------------------------------ primitives

/** `v·G + r·H`. */
export function commit(value: bigint, randomness: bigint): Point {
  return mul(G, value).add(mul(H, randomness));
}

/** `Poseidon2(ECDH, S.x, S.y)` with `S = scalar·P`. */
export function ecdh(scalar: bigint, p: Point): bigint {
  return ecdhFromPoint(mul(p, scalar));
}

/** The shared-secret scalar from an already computed `S`. */
export function ecdhFromPoint(S: Point): bigint {
  const { x, y } = S.toAffine();
  return poseidonWithDomain(Domain.ECDH_SHARED_SECRET, [x, y]);
}

export const vkFromSk = (sk: bigint, addrF: bigint) => poseidonWithDomain(Domain.VIEWING_KEY, [sk, addrF]);
export const pvkFromVk = (vk: bigint) => mul(H, vk);
export const dvkFromVkOp = (vk: bigint, opI: bigint) => poseidonWithDomain(Domain.DELEGATION_VIEWING_KEY, [vk, opI]);
export const deriveSpendR = (vk: bigint, sigma: bigint) => poseidonWithDomain(Domain.SPEND_RANDOMNESS, [vk, sigma]);
export const deriveAllowR = (dvk: bigint, sigmaA: bigint) =>
  poseidonWithDomain(Domain.ALLOWANCE_RANDOMNESS, [dvk, sigmaA]);
export const deriveTransferBlind = (s: bigint, sigma: bigint) =>
  poseidonWithDomain(Domain.TRANSFER_BLINDING, [s, sigma]);
export const encryptAmount = (v: bigint, s: bigint, sigma: bigint) =>
  fr(v + poseidonWithDomain(Domain.TRANSFER_AMOUNT, [s, sigma]));
export const encryptBalance = (v: bigint, vk: bigint, sigma: bigint) =>
  fr(v + poseidonWithDomain(Domain.ENCRYPTED_BALANCE, [vk, sigma]));
export const encryptAllowance = (v: bigint, dvk: bigint, sigmaA: bigint) =>
  fr(v + poseidonWithDomain(Domain.ENCRYPTED_ALLOWANCE, [dvk, sigmaA]));
export const encryptEscDvk = (dvk: bigint, s: bigint, opI: bigint) =>
  fr(dvk + poseidonWithDomain(Domain.ESCROWED_DELEGATION_VIEWING_KEY, [s, opI]));
export const encryptEscAllowRAuditor = (rA: bigint, sAS: bigint, opI: bigint) =>
  fr(rA + poseidonWithDomain(Domain.ESCROWED_ALLOWANCE_BLINDING_AUDITOR, [sAS, opI]));

/** Decrypts any `x̃ = x + mask` scalar. */
export const unmask = (masked: bigint, mask: bigint) => fr(masked - mask);

// ------------------------------------------------------------ addresses

/**
 * `Poseidon2(ADDRESS, lo, hi)` over the 56-byte ASCII strkey, each 28-byte
 * half read little-endian. Matches the contract's `address_to_field`.
 */
export function addressToField(strkey: string): bigint {
  if (!StrKey.isValidEd25519PublicKey(strkey) && !StrKey.isValidContract(strkey)) {
    throw new Error(`not an account or contract address: ${strkey}`);
  }
  const bytes = new TextEncoder().encode(strkey);
  const le = (b: Uint8Array) => b.reduceRight((acc, byte) => (acc << 8n) | BigInt(byte), 0n);
  return poseidonWithDomain(Domain.ADDRESS, [le(bytes.subarray(0, 28)), le(bytes.subarray(28, 56))]);
}
