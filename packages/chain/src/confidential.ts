/**
 * The confidential token as a holder uses it: the calls, their proof
 * envelopes, and the wallet state and history rebuilt from archived events.
 * Shared by the browser wallet and the tests that run it on testnet.
 */
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  type Opening,
  type Proof,
  type TokenEvent,
  type TransferPayload,
  type WalletState,
  type WithdrawPayload,
  applyEvent,
  emptyWallet,
  openIncoming,
} from '@warrant-desk/sdk';
import { type ArchivedEvent, decodeArchived } from './events.js';
import { toWalletEvent } from './token.js';

export interface Call {
  contract: string;
  fn: string;
  args: xdr.ScVal[];
}

const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));
const addr = (a: string) => new Address(a).toScVal();

/** A `#[contracttype]` struct: a map with its field names sorted. */
function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: fields[k] })),
  );
}

const fields = (p: object) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, bytes(v as Uint8Array)]));

/** XDR of `{ payload, proof }`, the `data` argument of a proof-carrying call. */
export function proofEnvelope(payload: object, proof: Proof): Uint8Array {
  return new Uint8Array(struct({ payload: struct(fields(payload)), proof: bytes(proof.proof) }).toXDR());
}

export const tokenCalls = (token: string) => ({
  register: (account: string, auditorId: number, payload: { y: Uint8Array; pvk: Uint8Array }, proof: Proof): Call => ({
    contract: token, fn: 'register', args: [addr(account), nativeToScVal(auditorId, { type: 'u32' }), bytes(proofEnvelope(payload, proof))],
  }),
  deposit: (from: string, to: string, amount: bigint): Call => ({
    contract: token, fn: 'deposit', args: [addr(from), addr(to), nativeToScVal(amount, { type: 'i128' })],
  }),
  merge: (account: string): Call => ({ contract: token, fn: 'merge', args: [addr(account)] }),
  withdraw: (from: string, to: string, amount: bigint, payload: WithdrawPayload, proof: Proof): Call => ({
    contract: token, fn: 'withdraw', args: [addr(from), addr(to), nativeToScVal(amount, { type: 'i128' }), bytes(proofEnvelope(payload, proof))],
  }),
  transfer: (from: string, to: string, payload: TransferPayload, proof: Proof): Call => ({
    contract: token, fn: 'confidential_transfer', args: [addr(from), addr(to), bytes(proofEnvelope(payload, proof))],
  }),
});

export type HistoryKind = 'registered' | 'deposited' | 'made_spendable' | 'received' | 'sent' | 'withdrew';

export interface HistoryLine {
  id: string;
  at: string;
  tx: string;
  kind: HistoryKind;
  amount?: bigint;
  counterparty?: string;
}

export interface WalletView {
  state: WalletState;
  history: HistoryLine[];
  registered: boolean;
  /** Last archived event id, to resume from. */
  cursor?: string;
}

/** Archived rows as the API returns them (`/archive/accounts/:address/events`). */
export interface ArchiveRow {
  id: string;
  contract_id: string;
  ledger: number;
  closed_at: string;
  tx_hash: string;
  name: string;
  topics_xdr: string[];
  value_xdr: string;
}

export const archivedOf = (r: ArchiveRow): ArchivedEvent => ({
  id: r.id, ledger: r.ledger, closedAt: r.closed_at, txHash: r.tx_hash, contractId: r.contract_id, topicsXdr: r.topics_xdr, valueXdr: r.value_xdr,
});

/**
 * Rebuilds an account's wallet from its token events, in ledger order, with
 * its viewing key: balances, and a history with every amount opened.
 */
export function walletFromEvents(rows: ArchiveRow[], token: string, account: string, vk: bigint): WalletView {
  let state = emptyWallet();
  let registered = false;
  const history: HistoryLine[] = [];
  for (const r of rows) {
    if (r.contract_id !== token) continue;
    const e = decodeArchived(archivedOf(r));
    const ev = toWalletEvent(e);
    if (!ev) continue;
    const before = state;
    state = applyEvent(state, ev, account, vk);
    const base = { id: r.id, at: r.closed_at, tx: r.tx_hash };
    const line = describeEvent(ev, before, state, account, vk);
    if (ev.type === 'register' && ev.account === account) registered = true;
    if (line) history.push({ ...base, ...line });
  }
  return { state, history: history.reverse(), registered, cursor: rows.at(-1)?.id };
}

function describeEvent(ev: TokenEvent, before: WalletState, after: WalletState, account: string, vk: bigint): Omit<HistoryLine, 'id' | 'at' | 'tx'> | undefined {
  switch (ev.type) {
    case 'register':
      return ev.account === account ? { kind: 'registered' } : undefined;
    case 'deposit':
      return ev.to === account ? { kind: 'deposited', amount: ev.amount } : undefined;
    case 'merge':
      return ev.account === account ? { kind: 'made_spendable', amount: before.receive.v } : undefined;
    case 'withdraw':
      return ev.from === account ? { kind: 'withdrew', amount: ev.amount } : undefined;
    case 'transfer':
      if (ev.from === account) return { kind: 'sent', amount: before.spend.v - after.spend.v, counterparty: ev.to };
      if (ev.to === account) return { kind: 'received', amount: (openIncoming(vk, ev) as Opening).v, counterparty: ev.from };
      return undefined;
  }
}
