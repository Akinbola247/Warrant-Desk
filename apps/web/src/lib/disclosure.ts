/**
 * The authority's side of a disclosure, entirely in the browser:
 *  1. ask each custodian node for its disclosure of the warrant;
 *  2. open each sealed box with the officer's per-warrant key (passkey PRF);
 *  3. check every plaintext against the node's on-chain attestation;
 *  4. verify each partial decryption against the key share the seat held when
 *     it answered, after checking those shares still make the council's key;
 *  5. combine two seats' partials per event and open the event's auditor
 *     ciphertexts, each opening checked against the transaction's commitment.
 * Nothing here trusts the operator: the archive only supplies public events,
 * and a forged one could not open against the custodians' proofs.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { box, initCrypto, pointFromBytes } from '@warrant-desk/sdk';
import { type Seat, combinePartials, keyFromPublicShares, openTransfer, openWithdraw, verifyPartial } from '@warrant-desk/sdk/threshold';
import { decodeArchived, decodePayload, transferCiphertexts, withdrawCiphertexts } from '@warrant-desk/chain';
import { dateTime } from './format';
import { type AccountRow, api, chain, rootSecret } from './client';
import type { Council, Warrant } from './queries';
import { bytesToHex, credentialOf, hexToBytes, sealSubject, warrantSecrets } from './registry';

const enc = new TextEncoder();
const aad = (registry: string, warrant: number, seat: number) => enc.encode(`warrant-desk/disclosure/v1|${registry}|${warrant}|${seat}`);
const proofContext = (registry: string, warrant: number, eventId: string) => enc.encode(`${registry}|${warrant}|${eventId}`);

interface NodeResponse {
  warrant: string;
  seat: Seat;
  eventCount: number;
  scopeHash: string;
  partialsHash: string;
  box: box.Sealed;
  attestTx?: string;
}

interface Plain {
  version: 1;
  registry: string;
  warrant: string;
  seat: Seat;
  epoch: number;
  publicShare: string;
  subject: string;
  from: number;
  to: number;
  scopeHash: string;
  events: { id: string; ledger: number; at: number; txHash: string; kind: 'transfer' | 'withdraw'; from: string; to?: string; R: string; P: string; c: string; z: string }[];
}

export interface StatementLine {
  id: string;
  at: number;
  tx: string;
  kind: 'sent' | 'received' | 'withdrawn';
  counterparty?: string;
  amount: bigint;
  /** The subject's spendable balance after the event, when the event reveals it. */
  balanceAfter?: bigint;
}

export interface Statement {
  warrant: number;
  subject: string;
  from: number;
  to: number;
  seats: Seat[];
  scopeHash: string;
  lines: StatementLine[];
}

export type Progress = (step: string) => void;

/** What the officer sees while the records are put together. */
export const OPEN = {
  key: 'Confirm with your passkey: open this warrant’s records',
  check: 'Checking both answers against the public record',
  join: 'Putting the records together',
};
export const WRONG_ACCOUNT = 'This is not the account in the warrant. Check your own copy of the order';

interface ArchivedRow { id: string; contract_id: string; ledger: number; closed_at: string; tx_hash: string; name: string; topics_xdr: string[]; value_xdr: string; payload_xdr: string | null }

async function archived(subject: string): Promise<Map<string, ArchivedRow>> {
  const out = new Map<string, ArchivedRow>();
  let after: string | undefined;
  for (;;) {
    const page = await api<{ events: ArchivedRow[] }>(`/archive/accounts/${subject}/events?limit=500${after ? `&after=${after}` : ''}`);
    for (const e of page.events) out.set(e.id, e);
    if (page.events.length < 500) return out;
    after = page.events[page.events.length - 1].id;
  }
}

/** The three public shares of one key version, once they are shown to make the council's key. */
async function sharesOf(epoch: number, council: Council) {
  const { shares } = await api<{ shares: { epoch: number; seat: Seat; share: string }[] }>('/public/key-shares');
  const of = new Map(shares.filter((s) => s.epoch === epoch).map((s) => [s.seat, pointFromBytes(hexToBytes(s.share))]));
  const [a, b, c] = ([1, 2, 3] as const).map((seat) => of.get(seat));
  if (!a || !b || !c) throw new Error('The custodians’ key shares have not reached our records yet. Try again in a minute');
  // A refresh changes the shares and never the key, so every version must lead back to it.
  if (!council.auditorKey || !keyFromPublicShares(a, b, c).equals(pointFromBytes(hexToBytes(council.auditorKey)))) {
    throw new Error('The custodians’ key shares do not match the council’s key. Nothing was opened');
  }
  return of;
}

class TooEarly extends Error {}

/** Asks one node; a node that refuses says why, on-chain and in its answer. */
async function ask(url: string, id: number, opening?: { subject: string; salt: string }): Promise<NodeResponse> {
  const res = await fetch(`${url}/warrants/${id}/disclosure`, {
    method: 'POST',
    headers: opening ? { 'content-type': 'application/json' } : {},
    body: opening ? JSON.stringify(opening) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  // The last payments of a period that ends today need a few minutes to be final.
  const from = /period is still open.*from (\S+Z)/.exec(data.error ?? '')?.[1];
  if (from) throw new TooEarly(`The last payments in this period are still being finalized. You can open the records from ${dateTime(from)}`);
  if (!res.ok) throw new Error(data.error ?? `its node answered with an error (${res.status})`);
  return data as NodeResponse;
}

/**
 * Collects and opens a warrant's disclosure. `refresh` re-reads the warrant
 * from the public log, so attestations posted while collecting are seen.
 */
export async function collect(
  account: AccountRow,
  w: Warrant,
  council: Council,
  subject: string,
  refresh: () => Promise<Warrant | undefined>,
  progress: Progress,
): Promise<Statement> {
  const registry = chain.contracts.registry;
  progress(OPEN.key);
  const s = warrantSecrets(await rootSecret(credentialOf(account)), w.docHash);
  if (bytesToHex(s.deliveryKey) !== w.deliveryKey.toLowerCase()) {
    throw new Error('This is not the passkey that filed the warrant. Only the officer who filed it can open the records');
  }
  if (w.subject.sealed && bytesToHex(sealSubject(subject, s.salt)) !== w.subject.sealed.toLowerCase()) {
    throw new Error(WRONG_ACCOUNT);
  }
  await initCrypto();

  const nameOf = (n: number) => council.seats.find((x) => x.seat === n)?.custodian?.name ?? `Custodian ${n}`;
  const seats = council.seats.filter((x) => x.nodeUrl && x.custodian?.key_share);
  const opening = w.subject.sealed ? { subject, salt: bytesToHex(s.salt) } : undefined;
  type Answer = { seat: Seat; plain: Plain; resp: NodeResponse };
  const answers: Answer[] = [];
  // Parts only fit together when both were made with the same version of the key.
  let opened: Answer[] = [];
  const failures: string[] = [];
  for (const seat of seats) {
    if (opened.length) break;
    progress(`Asking ${nameOf(seat.seat)}`);
    try {
      const resp = await ask(seat.nodeUrl!, w.id, opening);
      const bytes = box.open(s.deliverySecret, resp.box, aad(registry, w.id, resp.seat));
      if (bytesToHex(sha256(bytes)) !== resp.partialsHash) throw new Error('its answer did not match its own fingerprint');
      const answer: Answer = { seat: resp.seat, plain: JSON.parse(new TextDecoder().decode(bytes)), resp };
      const partner = answers.find((x) => x.plain.epoch === answer.plain.epoch);
      if (partner) opened = [partner, answer];
      answers.push(answer);
    } catch (e) {
      // Every node keeps the same clock: asking the others changes nothing.
      if (e instanceof TooEarly) throw e;
      failures.push(`${nameOf(seat.seat)}: ${/Failed to fetch|NetworkError|Load failed/.test((e as Error).message) ? 'did not answer' : (e as Error).message}`);
    }
  }
  if (answers.length < 2) throw new Error(`Two custodians have to answer, and ${answers.length === 1 ? 'only one' : 'none'} did. ${failures.join('. ') || 'Their nodes are not switched on yet'}. The approval still stands, so you can try again later`);
  if (!opened.length) throw new Error(`The custodians’ key was refreshed between their answers, so the answers do not fit together. ${failures.length ? `${failures.join('. ')}. Try again once that node is back` : 'File a new warrant for this period'}`);

  progress(OPEN.check);
  let current = w;
  for (let i = 0; i < 6; i++) {
    if (opened.every((o) => current.attestations.some((a) => a.seat === o.seat && a.partialsHash === o.resp.partialsHash))) break;
    await new Promise((r) => setTimeout(r, 4000));
    current = (await refresh()) ?? current;
  }
  for (const o of opened) {
    const a = current.attestations.find((x) => x.seat === o.seat);
    if (!a) throw new Error(`${nameOf(o.seat)}’s answer is not on the public record yet. Try again in a minute`);
    if (a.partialsHash !== o.resp.partialsHash || a.scopeHash !== o.plain.scopeHash) {
      throw new Error(`${nameOf(o.seat)} sent something different from what it put on the public record. Nothing was opened`);
    }
  }
  const [A, B] = opened;
  if (A.plain.scopeHash !== B.plain.scopeHash) throw new Error('The two custodians disagree on which payments are in the period. Nothing was opened');

  progress(OPEN.join);
  const [events, shares] = await Promise.all([archived(A.plain.subject), sharesOf(A.plain.epoch, council)]);
  const lines: StatementLine[] = [];
  for (const ea of A.plain.events) {
    const eb = B.plain.events.find((e) => e.id === ea.id);
    const row = events.get(ea.id);
    if (!eb) throw new Error(`A payment is missing from ${nameOf(B.seat)}’s answer. Nothing was opened`);
    if (!row || !row.payload_xdr) throw new Error('A payment in this period has not reached our records yet. Try again in a minute');
    const ev = decodeArchived({
      id: row.id, ledger: row.ledger, closedAt: row.closed_at, txHash: row.tx_hash, contractId: row.contract_id,
      topicsXdr: row.topics_xdr, valueXdr: row.value_xdr,
    });
    const R = pointFromBytes(new Uint8Array(ev.data.r_e_point as Uint8Array));
    const parts = [
      { o: A, e: ea },
      { o: B, e: eb },
    ].map(({ o, e }) => {
      const p = { seat: o.seat, point: pointFromBytes(hexToBytes(e.P)), c: BigInt(e.c), z: BigInt(e.z) };
      if (!verifyPartial(p, shares.get(o.seat)!, R, proofContext(registry, w.id, e.id))) {
        throw new Error(`${nameOf(o.seat)}’s proof for one payment is not valid. Nothing was opened`);
      }
      return p;
    });
    const S = combinePartials(parts);
    const payload = decodePayload(row.payload_xdr);
    const at = Math.floor(Date.parse(row.closed_at) / 1000);
    if (ev.name === 'withdraw') {
      const { balanceAfter } = openWithdraw(S, withdrawCiphertexts(ev, payload));
      lines.push({ id: ea.id, at, tx: row.tx_hash, kind: 'withdrawn', amount: BigInt(ev.data.amount as bigint), balanceAfter });
    } else {
      const t = openTransfer(S, transferCiphertexts(ev, payload));
      const from = String(ev.topics[0]);
      const to = String(ev.topics[1]);
      const out = from === A.plain.subject;
      lines.push({
        id: ea.id, at, tx: row.tx_hash, kind: out ? 'sent' : 'received', counterparty: out ? to : from, amount: t.amount,
        balanceAfter: out ? t.senderBalanceAfter : undefined,
      });
    }
  }
  return { warrant: w.id, subject: A.plain.subject, from: A.plain.from, to: A.plain.to, seats: [A.seat, B.seat], scopeHash: A.plain.scopeHash, lines };
}

/** CSV report of an opened disclosure, with a header the authority can keep with the warrant. */
export function statementCsv(s: Statement): string {
  const d = (n: bigint) => (Number(n) / 1e7).toFixed(7);
  const header = [
    `# Warrant Desk statement`,
    `# warrant,${s.warrant}`,
    `# subject,${s.subject}`,
    `# period_from_utc,${new Date(s.from * 1000).toISOString()}`,
    `# period_to_utc,${new Date(s.to * 1000).toISOString()}`,
    `# custodian_seats,${s.seats.join('+')}`,
    `# scope_hash,${s.scopeHash}`,
    `# lines,${s.lines.length}`,
    `# exported_at_utc,${new Date().toISOString()}`,
  ];
  const rows = [['event', 'time_utc', 'transaction', 'kind', 'counterparty', 'amount_usdc', 'balance_after_usdc']];
  for (const l of s.lines) {
    rows.push([l.id, new Date(l.at * 1000).toISOString(), l.tx, l.kind, l.counterparty ?? '', d(l.amount), l.balanceAfter === undefined ? '' : d(l.balanceAfter)]);
  }
  return [...header, ...rows.map((r) => r.join(','))].join('\n');
}
