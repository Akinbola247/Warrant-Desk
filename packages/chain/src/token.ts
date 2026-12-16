/**
 * Token events in the shapes the wallet and the auditor need. Payload fields
 * come from the operation's `data` (see `fetchOperationPayload`).
 */
import { type Point, type TokenEvent, bytesToBigint, pointFromBytes } from '@warrant-desk/sdk';
import type { TransferCiphertexts, WithdrawCiphertexts } from '@warrant-desk/sdk/threshold';
import type { ChainEvent, Native } from './events.js';

const big = (b: Native) => bytesToBigint(new Uint8Array(b as Buffer));
const pt = (b: Native) => pointFromBytes(new Uint8Array(b as Buffer));
const addr = (a: Native) => String(a);

export const TOKEN_EVENTS = ['register', 'deposit', 'merge', 'withdraw', 'transfer'] as const;

/** Which token function emitted an event and carries a proof payload. */
export function payloadFunction(name: string): 'register' | 'withdraw' | 'confidential_transfer' | undefined {
  return name === 'register' ? 'register' : name === 'withdraw' ? 'withdraw' : name === 'transfer' ? 'confidential_transfer' : undefined;
}

/** The accounts an event concerns, for per-account history. */
export function eventAccounts(e: ChainEvent): string[] {
  return [...new Set(e.topics.filter((t) => typeof t === 'string').map(String))];
}

export function toWalletEvent(e: ChainEvent): TokenEvent | undefined {
  const d = e.data;
  switch (e.name) {
    case 'register':
      return { type: 'register', account: addr(e.topics[0]) };
    case 'deposit':
      return { type: 'deposit', to: addr(e.topics[1]), amount: BigInt(d.amount as bigint) };
    case 'merge':
      return { type: 'merge', account: addr(e.topics[0]) };
    case 'withdraw':
      return { type: 'withdraw', from: addr(e.topics[0]), amount: BigInt(d.amount as bigint), sigma: big(d.sigma), bTilde: big(d.b_tilde) };
    case 'transfer':
      return {
        type: 'transfer', from: addr(e.topics[0]), to: addr(e.topics[1]), R: pt(d.r_e_point),
        vTilde: big(d.v_tilde), sigma: big(d.sigma), bTilde: big(d.b_tilde),
      };
    default:
      return undefined;
  }
}

/** The ephemeral point a custodian node multiplies for this event. */
export function ephemeralPoint(e: ChainEvent): Point | undefined {
  return e.name === 'withdraw' || e.name === 'transfer' ? pt(e.data.r_e_point) : undefined;
}

type Payload = Record<string, Native>;
const inner = (p: Payload) => p.payload as Payload;

export function transferCiphertexts(e: ChainEvent, payload: Payload): TransferCiphertexts {
  const p = inner(payload);
  return {
    sigma: big(e.data.sigma), cTransfer: pt(p.c_transfer), cSpendNew: pt(p.c_spend_new),
    vTildeAudR: big(e.data.v_tilde_aud_r), rTildeAudR: big(e.data.r_tilde_aud_r),
    vTildeAudS: big(e.data.v_tilde_aud_s), bTildeAudS: big(e.data.b_tilde_aud_s), rTildeAudS: big(e.data.r_tilde_aud_s),
  };
}

export function withdrawCiphertexts(e: ChainEvent, payload: Payload): WithdrawCiphertexts {
  return {
    sigma: big(e.data.sigma), cSpendNew: pt(inner(payload).c_spend_new),
    bTildeAudS: big(e.data.b_tilde_aud_s), rTildeAudS: big(e.data.r_tilde_aud_s),
  };
}
