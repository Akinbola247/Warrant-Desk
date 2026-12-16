/**
 * The 2-of-3 auditor key and warrant-scoped disclosure.
 *
 * Key generation is a joint Feldman DKG: every node deals a random line
 * `f_i(x) = c_i0 + c_i1·x`, sends `f_i(j)` privately to node j and publishes
 * `C_i0 = c_i0·H`, `C_i1 = c_i1·H`. Node j's share is `k_j = Σ_i f_i(j)`; the
 * auditor secret `k = Σ_i c_i0` is never held by anyone. Public shares
 * `K_j = k_j·H` are what the registry checks and derives the key from.
 *
 * Disclosure never reconstructs `k`. For one event with ephemeral point R,
 * node j returns `P_j = k_j·R` and a Chaum–Pedersen proof that
 * `log_H K_j = log_R P_j`. Any two partials combine by Lagrange to `k·R`,
 * from which the event's auditor ciphertexts open. Every opened value is then
 * checked against the public commitment it belongs to.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import {
  Domain,
  GRUMPKIN_ORDER,
  H,
  type Point,
  bytesToBigint,
  commit,
  ecdhFromPoint,
  mul,
  pointToBytes,
  spongeSqueeze2,
  spongeSqueeze3,
  unmask,
} from './crypto.js';

const n = GRUMPKIN_ORDER;
const mod = (x: bigint) => ((x % n) + n) % n;

function inv(a: bigint): bigint {
  // Fermat: n is prime.
  let result = 1n;
  let base = mod(a);
  let e = n - 2n;
  while (e > 0n) {
    if (e & 1n) result = (result * base) % n;
    base = (base * base) % n;
    e >>= 1n;
  }
  return result;
}

/** A uniform non-zero scalar (64 random bytes reduced, bias < 2^-250). */
export function randomScalar(): bigint {
  const b = new Uint8Array(64);
  for (;;) {
    crypto.getRandomValues(b);
    const s = bytesToBigint(b) % n;
    if (s !== 0n) return s;
  }
}

export const SEATS = [1, 2, 3] as const;
export type Seat = (typeof SEATS)[number];

// ------------------------------------------------------------ DKG

export interface Dealing {
  /** Kept secret by the dealer until it has sent each share. */
  coefficients: [bigint, bigint];
  /** Published: `[c0·H, c1·H]`. */
  commitments: [Point, Point];
}

export function deal(): Dealing {
  const c0 = randomScalar();
  const c1 = randomScalar();
  return { coefficients: [c0, c1], commitments: [mul(H, c0), mul(H, c1)] };
}

/** The share a dealer sends privately to `seat`. */
export function shareFor(d: Dealing, seat: Seat): bigint {
  return mod(d.coefficients[0] + d.coefficients[1] * BigInt(seat));
}

/** Feldman check by the receiving node: `share·H = C0 + seat·C1`. */
export function verifyDealtShare(share: bigint, seat: Seat, commitments: [Point, Point]): boolean {
  return mul(H, share).equals(expectedShare(commitments, seat));
}

function expectedShare(c: [Point, Point], seat: Seat): Point {
  return c[0].add(mul(c[1], BigInt(seat)));
}

/** A node's secret share: the sum of what every dealer sent it. */
export function combineReceived(shares: bigint[]): bigint {
  return mod(shares.reduce((a, b) => a + b, 0n));
}

/** Public share of `seat`, from every dealer's published commitments. */
export function publicShare(all: [Point, Point][], seat: Seat): Point {
  return all.map((c) => expectedShare(c, seat)).reduce((a, b) => a.add(b));
}

/** The auditor key `k·H = Σ C_i0`. */
export function groupKey(all: [Point, Point][]): Point {
  return all.map((c) => c[0]).reduce((a, b) => a.add(b));
}

/** What the registry contract derives from three public shares. */
export function keyFromPublicShares(k1: Point, k2: Point, k3: Point): Point {
  const d1 = k2.subtract(k1);
  if (!k3.subtract(k2).equals(d1) || d1.is0()) throw new Error('shares are not on one line');
  return k1.subtract(d1);
}

/**
 * Resharing for a changed council: every node of the *old* council that
 * still holds a share deals a line whose constant term is its Lagrange-
 * weighted share, so the new shares sum to the same secret.
 */
export function dealReshare(share: bigint, seat: Seat, holders: Seat[]): Dealing {
  const c0 = mod(lagrangeAtZero(seat, holders) * share);
  const c1 = randomScalar();
  return { coefficients: [c0, c1], commitments: [mul(H, c0), mul(H, c1)] };
}

// ------------------------------------------------------------ Lagrange

/** `λ_i` at zero for the set of seats `S`. */
export function lagrangeAtZero(i: Seat, S: readonly Seat[]): bigint {
  let num = 1n;
  let den = 1n;
  for (const j of S) {
    if (j === i) continue;
    num = mod(num * BigInt(j));
    den = mod(den * BigInt(j - i));
  }
  return mod(num * inv(den));
}

// ------------------------------------------------------------ partial decryption

export interface Partial {
  seat: Seat;
  /** `k_seat·R`. */
  point: Point;
  /** Chaum–Pedersen proof `(c, z)`. */
  c: bigint;
  z: bigint;
}

function challenge(K: Point, R: Point, P: Point, A1: Point, A2: Point, context: Uint8Array): bigint {
  const tag = new TextEncoder().encode('warrant-desk/dleq/v1');
  const parts = [tag, context, pointToBytes(H), pointToBytes(K), pointToBytes(R), pointToBytes(P), pointToBytes(A1), pointToBytes(A2)];
  const buf = new Uint8Array(parts.reduce((a, p) => a + 4 + p.length, 0));
  let o = 0;
  for (const p of parts) {
    new DataView(buf.buffer).setUint32(o, p.length);
    buf.set(p, o + 4);
    o += 4 + p.length;
  }
  return mod(bytesToBigint(sha256(buf)));
}

/**
 * A node's contribution for one ephemeral point. `context` binds the proof to
 * a warrant and event, so it cannot be replayed into another disclosure.
 */
export function partialDecrypt(seat: Seat, share: bigint, R: Point, context: Uint8Array): Partial {
  if (R.is0()) throw new Error('ephemeral point is the identity');
  const K = mul(H, share);
  const P = mul(R, share);
  const w = randomScalar();
  const A1 = mul(H, w);
  const A2 = mul(R, w);
  const c = challenge(K, R, P, A1, A2, context);
  return { seat, point: P, c, z: mod(w + c * share) };
}

/** Checks a partial against the seat's public share posted on-chain. */
export function verifyPartial(p: Partial, publicShare: Point, R: Point, context: Uint8Array): boolean {
  if (p.point.is0() || R.is0()) return false;
  // A1 = z·H − c·K, A2 = z·R − c·P
  const A1 = mul(H, p.z).subtract(mul(publicShare, p.c));
  const A2 = mul(R, p.z).subtract(mul(p.point, p.c));
  return challenge(publicShare, R, p.point, A1, A2, context) === p.c;
}

/** `k·R` from two verified partials. */
export function combinePartials(parts: Partial[]): Point {
  if (parts.length < 2) throw new Error('two partials are needed');
  const used = parts.slice(0, 2);
  const seats = used.map((p) => p.seat);
  if (seats[0] === seats[1]) throw new Error('partials from the same seat');
  return used.map((p) => mul(p.point, lagrangeAtZero(p.seat, seats))).reduce((a, b) => a.add(b));
}

// ------------------------------------------------------------ opening events

export interface TransferCiphertexts {
  sigma: bigint;
  cTransfer: Point;
  cSpendNew: Point;
  vTildeAudR: bigint;
  rTildeAudR: bigint;
  vTildeAudS: bigint;
  bTildeAudS: bigint;
  rTildeAudS: bigint;
}

export interface OpenedTransfer {
  amount: bigint;
  /** Sender's spendable balance after the transfer. */
  senderBalanceAfter: bigint;
}

const MAX_AMOUNT = 1n << 127n;

/**
 * Opens a transfer's auditor ciphertexts with `S = k·R_e` and checks both
 * openings against the on-chain commitments. Throws if either fails: a wrong
 * `S` cannot produce a matching opening.
 */
export function openTransfer(S: Point, t: TransferCiphertexts): OpenedTransfer {
  const s = ecdhFromPoint(S);
  const [mvR, mrR] = spongeSqueeze2(Domain.AUDITOR_RECIPIENT, s, t.sigma);
  const amount = unmask(t.vTildeAudR, mvR);
  const rTransfer = unmask(t.rTildeAudR, mrR);
  if (amount >= MAX_AMOUNT || !commit(amount, rTransfer).equals(t.cTransfer)) {
    throw new Error('recipient-side opening does not match the transfer commitment');
  }
  const [mvS, mbS, mrS] = spongeSqueeze3(Domain.AUDITOR_SENDER, s, t.sigma);
  const amountS = unmask(t.vTildeAudS, mvS);
  const balance = unmask(t.bTildeAudS, mbS);
  const rSpend = unmask(t.rTildeAudS, mrS);
  if (amountS !== amount || balance >= MAX_AMOUNT || !commit(balance, rSpend).equals(t.cSpendNew)) {
    throw new Error('sender-side opening does not match the new balance commitment');
  }
  return { amount, senderBalanceAfter: balance };
}

export interface WithdrawCiphertexts {
  sigma: bigint;
  cSpendNew: Point;
  bTildeAudS: bigint;
  rTildeAudS: bigint;
}

/** Opens a withdrawal's checkpoint: the balance left after it. */
export function openWithdraw(S: Point, w: WithdrawCiphertexts): { balanceAfter: bigint } {
  const s = ecdhFromPoint(S);
  const [, mbS, mrS] = spongeSqueeze3(Domain.AUDITOR_SENDER, s, w.sigma);
  const balance = unmask(w.bTildeAudS, mbS);
  const r = unmask(w.rTildeAudS, mrS);
  if (balance >= MAX_AMOUNT || !commit(balance, r).equals(w.cSpendNew)) {
    throw new Error('opening does not match the new balance commitment');
  }
  return { balanceAfter: balance };
}
