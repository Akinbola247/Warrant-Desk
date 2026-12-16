/**
 * Holder wallet state and the witnesses for withdraw and transfer proofs.
 *
 * Follows docs/protocol/wallet-state.md: the wallet keeps the openings
 * `(v, r)` of its spendable and receiving commitments. Every proof-carrying
 * operation resets the spendable blinding to `Poseidon2(SPEND_R, vk, σ)` and
 * publishes `b̃`, so the state can always be rebuilt from events and `vk`.
 * Blindings are tracked mod the Grumpkin group order, as the chain adds them.
 */
import {
  Domain,
  FR,
  GRUMPKIN_ORDER,
  H,
  type Point,
  bigintToBytes32,
  bytesToBigint,
  commit,
  deriveSpendR,
  deriveTransferBlind,
  ecdh,
  encryptAmount,
  encryptBalance,
  mul,
  pointToBytes,
  poseidonWithDomain,
  spongeSqueeze2,
  spongeSqueeze3,
  toHex32,
  unmask,
  xy,
} from './crypto.js';
import type { AccountKeys } from './keys.js';

export interface Opening {
  v: bigint;
  r: bigint;
}

export interface WalletState {
  spend: Opening;
  receive: Opening;
}

export const emptyWallet = (): WalletState => ({ spend: { v: 0n, r: 0n }, receive: { v: 0n, r: 0n } });

const MAX_AMOUNT = 1n << 127n;
const q = (x: bigint) => ((x % GRUMPKIN_ORDER) + GRUMPKIN_ORDER) % GRUMPKIN_ORDER;

/** A fresh operation salt, uniform in F_r by rejection sampling. */
export function sampleSigma(): bigint {
  const b = new Uint8Array(32);
  for (;;) {
    crypto.getRandomValues(b);
    const s = bytesToBigint(b);
    if (s < FR) return s;
  }
}

/** `r_e = Poseidon2(δ_eph, vk, σ)`: recomputable by the holder from any of its events. */
export const ephemeralScalar = (vk: bigint, sigma: bigint) => poseidonWithDomain(14n, [vk, sigma]);

/** A salt whose ephemeral scalar is non-zero (W8/T-equivalent). */
function freshSalt(vk: bigint): { sigma: bigint; rE: bigint } {
  for (;;) {
    const sigma = sampleSigma();
    const rE = ephemeralScalar(vk, sigma);
    if (rE !== 0n) return { sigma, rE };
  }
}

function spendableWitness(w: WalletState): Opening {
  if (w.spend.r >= FR) {
    // Probability ~2^-127 per merge (proof-system.md#post-merge-witness-availability).
    throw new Error('balance blinding is outside the field; it clears after the next incoming transfer is merged');
  }
  return w.spend;
}

const pt = (p: Point) => {
  const { x, y } = xy(p);
  return [toHex32(x), toHex32(y)] as const;
};

// ------------------------------------------------------------ withdraw

export interface WithdrawPayload {
  c_spend_new: Uint8Array;
  b_tilde: Uint8Array;
  r_e_point: Uint8Array;
  sigma: Uint8Array;
  b_tilde_aud_s: Uint8Array;
  r_tilde_aud_s: Uint8Array;
}

export interface Built<P> {
  inputs: Record<string, string>;
  payload: P;
  /** The wallet state once the operation lands. */
  next: WalletState;
}

export function buildWithdraw(k: AccountKeys, w: WalletState, amount: bigint, auditorKey: Point): Built<WithdrawPayload> {
  const { v, r } = spendableWitness(w);
  if (amount <= 0n || amount > v) throw new Error('amount exceeds spendable balance');
  const { sigma, rE } = freshSalt(k.vk);
  const vNew = v - amount;
  const rNew = deriveSpendR(k.vk, sigma);
  const cSpend = commit(v, r);
  const cNew = commit(vNew, rNew);
  const bTilde = encryptBalance(vNew, k.vk, sigma);
  const R = mul(H, rE);
  const [, mb, mr] = spongeSqueeze3(Domain.AUDITOR_SENDER, ecdh(rE, auditorKey), sigma);
  const bAud = (vNew + mb) % FR;
  const rAud = (rNew + mr) % FR;
  const [c_spend_x, c_spend_y] = pt(cSpend);
  const [c_spend_new_x, c_spend_new_y] = pt(cNew);
  const [y_x, y_y] = pt(k.Y);
  const [k_aud_s_x, k_aud_s_y] = pt(auditorKey);
  const [r_e_x, r_e_y] = pt(R);
  return {
    inputs: {
      sk: toHex32(k.sk), v: toHex32(v), r: toHex32(r), r_e: toHex32(rE),
      c_spend_x, c_spend_y, y_x, y_y, addr_f: toHex32(k.addrF), k_aud_s_x, k_aud_s_y,
      a: toHex32(amount), c_spend_new_x, c_spend_new_y, sigma: toHex32(sigma), b_tilde: toHex32(bTilde),
      r_e_x, r_e_y, b_tilde_aud_s: toHex32(bAud), r_tilde_aud_s: toHex32(rAud),
    },
    payload: {
      c_spend_new: pointToBytes(cNew),
      b_tilde: bigintToBytes32(bTilde),
      r_e_point: pointToBytes(R),
      sigma: bigintToBytes32(sigma),
      b_tilde_aud_s: bigintToBytes32(bAud),
      r_tilde_aud_s: bigintToBytes32(rAud),
    },
    next: { spend: { v: vNew, r: rNew }, receive: w.receive },
  };
}

// ------------------------------------------------------------ transfer

export interface TransferPayload {
  c_spend_new: Uint8Array;
  c_transfer: Uint8Array;
  r_e_point: Uint8Array;
  v_tilde: Uint8Array;
  b_tilde: Uint8Array;
  sigma: Uint8Array;
  v_tilde_aud_r: Uint8Array;
  r_tilde_aud_r: Uint8Array;
  v_tilde_aud_s: Uint8Array;
  b_tilde_aud_s: Uint8Array;
  r_tilde_aud_s: Uint8Array;
}

export interface Recipient {
  /** The recipient's registered viewing public key. */
  pvk: Point;
  /** Key of the recipient's auditor. */
  auditorKey: Point;
}

export function buildTransfer(
  k: AccountKeys,
  w: WalletState,
  amount: bigint,
  to: Recipient,
  senderAuditorKey: Point,
): Built<TransferPayload> {
  const { v, r } = spendableWitness(w);
  if (amount <= 0n || amount > v) throw new Error('amount exceeds spendable balance');
  const { sigma, rE } = freshSalt(k.vk);
  const s = ecdh(rE, to.pvk);
  const rTransfer = deriveTransferBlind(s, sigma);
  const vTilde = encryptAmount(amount, s, sigma);
  const vNew = v - amount;
  const rNew = deriveSpendR(k.vk, sigma);
  const bTilde = encryptBalance(vNew, k.vk, sigma);
  const R = mul(H, rE);
  const [mvR, mrR] = spongeSqueeze2(Domain.AUDITOR_RECIPIENT, ecdh(rE, to.auditorKey), sigma);
  const [mvS, mbS, mrS] = spongeSqueeze3(Domain.AUDITOR_SENDER, ecdh(rE, senderAuditorKey), sigma);
  const f = (x: bigint) => x % FR;
  const aud = {
    vR: f(amount + mvR), rR: f(rTransfer + mrR), vS: f(amount + mvS), bS: f(vNew + mbS), rS: f(rNew + mrS),
  };
  const cSpend = commit(v, r);
  const cNew = commit(vNew, rNew);
  const cTransfer = commit(amount, rTransfer);
  const [c_spend_x, c_spend_y] = pt(cSpend);
  const [y_x, y_y] = pt(k.Y);
  const [pvk_b_x, pvk_b_y] = pt(to.pvk);
  const [k_aud_r_x, k_aud_r_y] = pt(to.auditorKey);
  const [k_aud_s_x, k_aud_s_y] = pt(senderAuditorKey);
  const [c_spend_new_x, c_spend_new_y] = pt(cNew);
  const [c_transfer_x, c_transfer_y] = pt(cTransfer);
  const [r_e_x, r_e_y] = pt(R);
  return {
    inputs: {
      sk: toHex32(k.sk), v: toHex32(v), r: toHex32(r), v_transfer: toHex32(amount), r_e: toHex32(rE),
      c_spend_x, c_spend_y, y_x, y_y, pvk_b_x, pvk_b_y, addr_f: toHex32(k.addrF),
      k_aud_r_x, k_aud_r_y, k_aud_s_x, k_aud_s_y, c_spend_new_x, c_spend_new_y, c_transfer_x, c_transfer_y,
      r_e_x, r_e_y, v_tilde: toHex32(vTilde), b_tilde: toHex32(bTilde), sigma: toHex32(sigma),
      v_tilde_aud_r: toHex32(aud.vR), r_tilde_aud_r: toHex32(aud.rR), v_tilde_aud_s: toHex32(aud.vS),
      b_tilde_aud_s: toHex32(aud.bS), r_tilde_aud_s: toHex32(aud.rS),
    },
    payload: {
      c_spend_new: pointToBytes(cNew),
      c_transfer: pointToBytes(cTransfer),
      r_e_point: pointToBytes(R),
      v_tilde: bigintToBytes32(vTilde),
      b_tilde: bigintToBytes32(bTilde),
      sigma: bigintToBytes32(sigma),
      v_tilde_aud_r: bigintToBytes32(aud.vR),
      r_tilde_aud_r: bigintToBytes32(aud.rR),
      v_tilde_aud_s: bigintToBytes32(aud.vS),
      b_tilde_aud_s: bigintToBytes32(aud.bS),
      r_tilde_aud_s: bigintToBytes32(aud.rS),
    },
    next: { spend: { v: vNew, r: rNew }, receive: w.receive },
  };
}

// ------------------------------------------------------------ events

/** Token events as the indexer stores them, already decoded. */
export type TokenEvent =
  | { type: 'register'; account: string }
  | { type: 'deposit'; to: string; amount: bigint }
  | { type: 'merge'; account: string }
  | { type: 'withdraw'; from: string; amount: bigint; sigma: bigint; bTilde: bigint }
  | { type: 'transfer'; from: string; to: string; R: Point; vTilde: bigint; sigma: bigint; bTilde: bigint };

/** Decrypts an incoming transfer with the recipient's viewing key. */
export function openIncoming(vk: bigint, e: { R: Point; vTilde: bigint; sigma: bigint }): Opening {
  const s = ecdh(vk, e.R);
  const v = unmask(e.vTilde, poseidonWithDomain(Domain.TRANSFER_AMOUNT, [s, e.sigma]));
  if (v >= MAX_AMOUNT) throw new Error('incoming transfer does not decrypt to a valid amount');
  return { v, r: deriveTransferBlind(s, e.sigma) };
}

/** Spendable opening at a checkpoint (withdraw, or transfer as sender). */
export function openCheckpoint(vk: bigint, sigma: bigint, bTilde: bigint): Opening {
  return {
    v: unmask(bTilde, poseidonWithDomain(Domain.ENCRYPTED_BALANCE, [vk, sigma])),
    r: deriveSpendR(vk, sigma),
  };
}

/**
 * Applies one event in ledger order (wallet-state.md, update rules). A full
 * replay from `register` rebuilds the wallet from the archive alone.
 */
export function applyEvent(w: WalletState, ev: TokenEvent, account: string, vk: bigint): WalletState {
  const add = (a: Opening, b: Opening): Opening => ({ v: a.v + b.v, r: q(a.r + b.r) });
  switch (ev.type) {
    case 'register':
      return ev.account === account ? emptyWallet() : w;
    case 'deposit':
      return ev.to === account ? { ...w, receive: add(w.receive, { v: ev.amount, r: 0n }) } : w;
    case 'merge':
      return ev.account === account ? { spend: add(w.spend, w.receive), receive: { v: 0n, r: 0n } } : w;
    case 'withdraw':
      return ev.from === account ? { ...w, spend: openCheckpoint(vk, ev.sigma, ev.bTilde) } : w;
    case 'transfer': {
      let next = w;
      if (ev.from === account) next = { ...next, spend: openCheckpoint(vk, ev.sigma, ev.bTilde) };
      if (ev.to === account) next = { ...next, receive: add(next.receive, openIncoming(vk, ev)) };
      return next;
    }
  }
}

export function replay(events: TokenEvent[], account: string, vk: bigint): WalletState {
  return events.reduce((w, e) => applyEvent(w, e, account, vk), emptyWallet());
}

/** The wallet agrees with the chain (wallet-state.md, consistency check). */
export function consistent(w: WalletState, onChain: { spendable: Point; receiving: Point }): boolean {
  return commit(w.spend.v, w.spend.r).equals(onChain.spendable) && commit(w.receive.v, w.receive.r).equals(onChain.receiving);
}
