import { beforeAll, describe, expect, it } from 'vitest';
import * as c from './crypto.js';
import * as t from './threshold.js';
import type { Seat } from './threshold.js';

beforeAll(async () => {
  await c.initCrypto();
});

/** Runs the joint DKG among three nodes, as the custodian nodes do. */
function dkg() {
  const dealings = t.SEATS.map(() => t.deal());
  const commitments = dealings.map((d) => d.commitments);
  const shares = new Map<Seat, bigint>();
  for (const seat of t.SEATS) {
    const received = dealings.map((d) => {
      const s = t.shareFor(d, seat);
      expect(t.verifyDealtShare(s, seat, d.commitments)).toBe(true);
      return s;
    });
    shares.set(seat, t.combineReceived(received));
  }
  return { shares, commitments, key: t.groupKey(commitments) };
}

/**
 * Builds a transfer's auditor ciphertexts the way the transfer circuit does
 * (constraints T_a1..T_a9), for a sender whose new balance is `balance`.
 */
function encryptTransfer(auditorKey: c.Point, amount: bigint, balance: bigint) {
  const rE = t.randomScalar();
  const sigma = 77n;
  const rTransfer = 1234n;
  const rSpendNew = 5678n;
  const s = c.ecdh(rE, auditorKey);
  const [mvR, mrR] = c.spongeSqueeze2(c.Domain.AUDITOR_RECIPIENT, s, sigma);
  const [mvS, mbS, mrS] = c.spongeSqueeze3(c.Domain.AUDITOR_SENDER, s, sigma);
  return {
    R: c.mul(c.H, rE),
    ct: {
      sigma,
      cTransfer: c.commit(amount, rTransfer),
      cSpendNew: c.commit(balance, rSpendNew),
      vTildeAudR: c.fr(amount + mvR),
      rTildeAudR: c.fr(rTransfer + mrR),
      vTildeAudS: c.fr(amount + mvS),
      bTildeAudS: c.fr(balance + mbS),
      rTildeAudS: c.fr(rSpendNew + mrS),
    },
  };
}

const ctx = new TextEncoder().encode('registry:C...|warrant:7|event:0012345-0001');

describe('distributed key generation', () => {
  it('public shares lie on a line whose value at zero is the group key', () => {
    const { shares, commitments, key } = dkg();
    const K = t.SEATS.map((s) => t.publicShare(commitments, s));
    t.SEATS.forEach((s, i) => expect(c.mul(c.H, shares.get(s)!).equals(K[i])).toBe(true));
    expect(t.keyFromPublicShares(K[0], K[1], K[2]).equals(key)).toBe(true);
  });

  it('flags a dealt share that does not match its commitments', () => {
    const d = t.deal();
    expect(t.verifyDealtShare(t.shareFor(d, 1) + 1n, 1, d.commitments)).toBe(false);
  });
});

describe('warrant-scoped disclosure', () => {
  const pairs: [Seat, Seat][] = [
    [1, 2],
    [1, 3],
    [2, 3],
  ];

  it.each(pairs)('seats %i and %i open a transfer that checks against its commitments', (a, b) => {
    const { shares, commitments, key } = dkg();
    const { R, ct } = encryptTransfer(key, 250_0000000n, 1_749_5000000n);
    const parts = [a, b].map((s) => t.partialDecrypt(s as Seat, shares.get(s as Seat)!, R, ctx));
    for (const p of parts) expect(t.verifyPartial(p, t.publicShare(commitments, p.seat), R, ctx)).toBe(true);
    const opened = t.openTransfer(t.combinePartials(parts), ct);
    expect(opened).toEqual({ amount: 250_0000000n, senderBalanceAfter: 1_749_5000000n });
  });

  it('a partial from a wrong share fails its proof and cannot open the event', () => {
    const { shares, commitments, key } = dkg();
    const { R, ct } = encryptTransfer(key, 10n, 90n);
    const bad = t.partialDecrypt(2, shares.get(2)! + 1n, R, ctx);
    expect(t.verifyPartial(bad, t.publicShare(commitments, 2), R, ctx)).toBe(false);
    const good = t.partialDecrypt(1, shares.get(1)!, R, ctx);
    expect(() => t.openTransfer(t.combinePartials([good, bad]), ct)).toThrow(/does not match/);
  });

  it('a proof does not transfer to another warrant or event', () => {
    const { shares, commitments, key } = dkg();
    const { R } = encryptTransfer(key, 10n, 90n);
    const p = t.partialDecrypt(3, shares.get(3)!, R, ctx);
    const other = new TextEncoder().encode('registry:C...|warrant:8|event:0012345-0001');
    expect(t.verifyPartial(p, t.publicShare(commitments, 3), R, other)).toBe(false);
  });

  it('one share alone opens nothing', () => {
    const { shares, key } = dkg();
    const { R, ct } = encryptTransfer(key, 10n, 90n);
    const lone = c.mul(R, shares.get(1)!);
    expect(() => t.openTransfer(lone, ct)).toThrow();
  });

  it('opens a withdrawal checkpoint', () => {
    const { shares, key } = dkg();
    const rE = t.randomScalar();
    const sigma = 5n;
    const s = c.ecdh(rE, key);
    const [, mb, mr] = c.spongeSqueeze3(c.Domain.AUDITOR_SENDER, s, sigma);
    const w = {
      sigma,
      cSpendNew: c.commit(400n, 99n),
      bTildeAudS: c.fr(400n + mb),
      rTildeAudS: c.fr(99n + mr),
    };
    const R = c.mul(c.H, rE);
    const parts = ([1, 2] as Seat[]).map((s) => t.partialDecrypt(s, shares.get(s)!, R, ctx));
    expect(t.openWithdraw(t.combinePartials(parts), w)).toEqual({ balanceAfter: 400n });
  });
});

describe('resharing after a custodian change', () => {
  it('a new council holds the same key and opens old events', () => {
    const old = dkg();
    const { R, ct } = encryptTransfer(old.key, 42n, 58n);
    // Seat 3 leaves. Seats 1 and 2 reshare to the new council (seats 1..3).
    const holders: Seat[] = [1, 2];
    const dealings = holders.map((s) => t.dealReshare(old.shares.get(s)!, s, holders));
    const commitments = dealings.map((d) => d.commitments);
    const fresh = new Map<Seat, bigint>();
    for (const seat of t.SEATS) {
      fresh.set(seat, t.combineReceived(dealings.map((d) => t.shareFor(d, seat))));
    }
    const K = t.SEATS.map((s) => t.publicShare(commitments, s));
    expect(t.keyFromPublicShares(K[0], K[1], K[2]).equals(old.key)).toBe(true);
    const parts = ([2, 3] as Seat[]).map((s) => t.partialDecrypt(s, fresh.get(s)!, R, ctx));
    expect(t.openTransfer(t.combinePartials(parts), ct).amount).toBe(42n);
    // Old shares no longer combine with new ones.
    const mixed = [t.partialDecrypt(1, old.shares.get(1)!, R, ctx), parts[0]];
    expect(() => t.openTransfer(t.combinePartials(mixed), ct)).toThrow();
  });
});
