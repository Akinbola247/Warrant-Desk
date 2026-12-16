import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-base';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as c from './crypto.js';
import { keysFromPasskey } from './keys.js';
import { type CircuitName, Prover } from './prover.js';
import * as t from './threshold.js';
import * as w from './wallet.js';

const circuit = (n: CircuitName) => JSON.parse(readFileSync(join(__dirname, `../circuits/${n}.json`), 'utf8'));
const deployment = JSON.parse(readFileSync(join(__dirname, '../../../deployments/testnet.json'), 'utf8'));
const prover = new Prover({ register: circuit('register'), withdraw: circuit('withdraw'), transfer: circuit('transfer') });
const TOKEN = deployment.contracts.token;
const USDC = 10_000_000n;

beforeAll(c.initCrypto);
afterAll(() => prover.destroy());

const b2n = (b: Uint8Array) => c.bytesToBigint(b);

describe('holder lifecycle with real proofs', () => {
  it('deposit → merge → transfer → recipient merge → withdraw, recoverable from events', async () => {
    // Custodians generate the auditor key.
    const dealings = t.SEATS.map(() => t.deal());
    const shares = new Map(t.SEATS.map((s) => [s, t.combineReceived(dealings.map((d) => t.shareFor(d, s)))]));
    const K = t.groupKey(dealings.map((d) => d.commitments));

    const alice = Keypair.random().publicKey();
    const bob = Keypair.random().publicKey();
    const ka = keysFromPasskey(crypto.getRandomValues(new Uint8Array(32)), TOKEN, alice);
    const kb = keysFromPasskey(crypto.getRandomValues(new Uint8Array(32)), TOKEN, bob);

    // The chain's view: commitments updated homomorphically, as the token does.
    const chain = new Map([alice, bob].map((a) => [a, { spendable: c.IDENTITY, receiving: c.IDENTITY }]));
    const events: w.TokenEvent[] = [
      { type: 'register', account: alice },
      { type: 'register', account: bob },
    ];
    const deposit = (to: string, amount: bigint) => {
      const s = chain.get(to)!;
      s.receiving = s.receiving.add(c.mul(c.G, amount));
      events.push({ type: 'deposit', to, amount });
    };
    const merge = (a: string) => {
      const s = chain.get(a)!;
      s.spendable = s.spendable.add(s.receiving);
      s.receiving = c.IDENTITY;
      events.push({ type: 'merge', account: a });
    };

    deposit(alice, 1_000n * USDC);
    merge(alice);
    let wa = w.replay(events, alice, ka.vk);
    expect(wa.spend.v).toBe(1_000n * USDC);
    expect(w.consistent(wa, chain.get(alice)!)).toBe(true);

    // Alice pays Bob 250 USDC.
    const tx = w.buildTransfer(ka, wa, 250n * USDC, { pvk: kb.PVK, auditorKey: K }, K);
    const tp = await prover.prove('transfer', tx.inputs);
    expect(await prover.verify('transfer', tp)).toBe(true);
    chain.get(alice)!.spendable = c.pointFromBytes(tx.payload.c_spend_new);
    chain.get(bob)!.receiving = chain.get(bob)!.receiving.add(c.pointFromBytes(tx.payload.c_transfer));
    events.push({
      type: 'transfer', from: alice, to: bob, R: c.pointFromBytes(tx.payload.r_e_point),
      vTilde: b2n(tx.payload.v_tilde), sigma: b2n(tx.payload.sigma), bTilde: b2n(tx.payload.b_tilde),
    });
    if (process.env.PROOF_OUT) {
      writeFileSync(process.env.PROOF_OUT, JSON.stringify({
        proof: Buffer.from(tp.proof).toString('hex'), publicInputs: Buffer.from(tp.publicInputs).toString('hex'),
      }));
    }

    // Bob sees the payment, merges and withdraws 100 USDC.
    let wb = w.replay(events, bob, kb.vk);
    expect(wb.receive.v).toBe(250n * USDC);
    expect(w.consistent(wb, chain.get(bob)!)).toBe(true);
    merge(bob);
    wb = w.replay(events, bob, kb.vk);
    const wd = w.buildWithdraw(kb, wb, 100n * USDC, K);
    const wp = await prover.prove('withdraw', wd.inputs);
    expect(await prover.verify('withdraw', wp)).toBe(true);
    chain.get(bob)!.spendable = c.pointFromBytes(wd.payload.c_spend_new);
    events.push({ type: 'withdraw', from: bob, amount: 100n * USDC, sigma: b2n(wd.payload.sigma), bTilde: b2n(wd.payload.b_tilde) });

    // Both wallets rebuild from the archive alone and match the chain.
    wa = w.replay(events, alice, ka.vk);
    wb = w.replay(events, bob, kb.vk);
    expect(wa.spend.v).toBe(750n * USDC);
    expect(wb.spend.v).toBe(150n * USDC);
    expect(w.consistent(wa, chain.get(alice)!)).toBe(true);
    expect(w.consistent(wb, chain.get(bob)!)).toBe(true);

    // Under a warrant, two custodians open Alice's payment and Bob's withdrawal checkpoint.
    const ctx = new TextEncoder().encode('warrant:1');
    const R = c.pointFromBytes(tx.payload.r_e_point);
    const S = t.combinePartials(([1, 3] as t.Seat[]).map((s) => t.partialDecrypt(s, shares.get(s)!, R, ctx)));
    expect(t.openTransfer(S, {
      sigma: b2n(tx.payload.sigma), cTransfer: c.pointFromBytes(tx.payload.c_transfer),
      cSpendNew: c.pointFromBytes(tx.payload.c_spend_new), vTildeAudR: b2n(tx.payload.v_tilde_aud_r),
      rTildeAudR: b2n(tx.payload.r_tilde_aud_r), vTildeAudS: b2n(tx.payload.v_tilde_aud_s),
      bTildeAudS: b2n(tx.payload.b_tilde_aud_s), rTildeAudS: b2n(tx.payload.r_tilde_aud_s),
    })).toEqual({ amount: 250n * USDC, senderBalanceAfter: 750n * USDC });
    const Rw = c.pointFromBytes(wd.payload.r_e_point);
    const Sw = t.combinePartials(([2, 3] as t.Seat[]).map((s) => t.partialDecrypt(s, shares.get(s)!, Rw, ctx)));
    expect(t.openWithdraw(Sw, {
      sigma: b2n(wd.payload.sigma), cSpendNew: c.pointFromBytes(wd.payload.c_spend_new),
      bTildeAudS: b2n(wd.payload.b_tilde_aud_s), rTildeAudS: b2n(wd.payload.r_tilde_aud_s),
    })).toEqual({ balanceAfter: 150n * USDC });
  }, 300_000);

  it('refuses to spend more than the spendable balance', () => {
    const k = keysFromPasskey(new Uint8Array(32).fill(7), TOKEN, Keypair.random().publicKey());
    const st = { spend: { v: 5n, r: 0n }, receive: { v: 0n, r: 0n } };
    expect(() => w.buildWithdraw(k, st, 6n, c.mul(c.H, 3n))).toThrow(/exceeds/);
  });
});
