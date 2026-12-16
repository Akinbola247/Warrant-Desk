/**
 * The authority's side of a disclosure, entirely in the browser:
 *  1. ask each custodian node for its disclosure of the warrant;
 *  2. open each sealed box with the officer's per-warrant key (passkey PRF);
 *  3. check every plaintext against the node's on-chain attestation;
 *  4. verify each partial decryption against the seat's on-chain key share;
 *  5. combine two seats' partials per event and open the event's auditor
 *     ciphertexts, each opening checked against the transaction's commitment.
 * Nothing here trusts the operator: the archive only supplies public events,
 * and a forged one could not open against the custodians' proofs.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { box, initCrypto, pointFromBytes } from '@warrant-desk/sdk';
import { type Seat, combinePartials, openTransfer, openWithdraw, verifyPartial } from '@warrant-desk/sdk/threshold';
import { decodeArchived, decodePayload, transferCiphertexts, withdrawCiphertexts } from '@warrant-desk/chain';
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

/** Asks one node; a node that refuses says why, on-chain and in its answer. */
async function ask(url: string, id: number, opening?: { subject: string; salt: string }): Promise<NodeResponse> {
  const res = await fetch(`${url}/warrants/${id}/disclosure`, {
    method: 'POST',
    headers: opening ? { 'content-type': 'application/json' } : {},
    body: opening ? JSON.stringify(opening) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `node answered ${res.status}`);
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
  progress('Unlocking the warrant key with your passkey');
  const s = warrantSecrets(await rootSecret(credentialOf(account)), w.docHash);
  if (bytesToHex(s.deliveryKey) !== w.deliveryKey.toLowerCase()) {
    throw new Error('this passkey did not file the warrant: only the filing officer’s passkey can open its disclosure');
  }
  if (w.subject.sealed && bytesToHex(sealSubject(subject, s.salt)) !== w.subject.sealed.toLowerCase()) {
    throw new Error('that is not the account this warrant was sealed for');
  }
  await initCrypto();

  const seats = council.seats.filter((x) => x.nodeUrl && x.custodian?.key_share);
  const opening = w.subject.sealed ? { subject, salt: bytesToHex(s.salt) } : undefined;
  const opened: { seat: Seat; plain: Plain; resp: NodeResponse }[] = [];
  const failures: string[] = [];
  for (const seat of seats) {
    if (opened.length === 2) break;
    progress(`Requesting seat ${seat.seat}’s disclosure from ${new URL(seat.nodeUrl!).host}`);
    try {
      const resp = await ask(seat.nodeUrl!, w.id, opening);
      const bytes = box.open(s.deliverySecret, resp.box, aad(registry, w.id, resp.seat));
      if (bytesToHex(sha256(bytes)) !== resp.partialsHash) throw new Error('the box does not match the hash the node reported');
      opened.push({ seat: resp.seat, plain: JSON.parse(new TextDecoder().decode(bytes)), resp });
    } catch (e) {
      failures.push(`seat ${seat.seat}: ${(e as Error).message}`);
    }
  }
  if (opened.length < 2) throw new Error(`two custodians must disclose; ${failures.join('; ') || 'no node is registered yet'}`);

  progress('Checking each disclosure against the custodians’ on-chain attestations');
  let current = w;
  for (let i = 0; i < 6; i++) {
    if (opened.every((o) => current.attestations.some((a) => a.seat === o.seat && a.partialsHash === o.resp.partialsHash))) break;
    await new Promise((r) => setTimeout(r, 4000));
    current = (await refresh()) ?? current;
  }
  for (const o of opened) {
    const a = current.attestations.find((x) => x.seat === o.seat);
    if (!a) throw new Error(`seat ${o.seat}’s attestation is not on the public log yet; try again in a minute`);
    if (a.partialsHash !== o.resp.partialsHash || a.scopeHash !== o.plain.scopeHash) {
      throw new Error(`seat ${o.seat} sent something other than what it attested on-chain`);
    }
  }
  const [A, B] = opened;
  if (A.plain.scopeHash !== B.plain.scopeHash) throw new Error('the two custodians disagree on which events are in scope');

  progress('Verifying the custodians’ proofs and opening each transaction');
  const events = await archived(A.plain.subject);
  const lines: StatementLine[] = [];
  for (const ea of A.plain.events) {
    const eb = B.plain.events.find((e) => e.id === ea.id);
    const row = events.get(ea.id);
    if (!eb) throw new Error(`event ${ea.id} is missing from seat ${B.seat}’s disclosure`);
    if (!row || !row.payload_xdr) throw new Error(`event ${ea.id} is not in the archive yet`);
    const ev = decodeArchived({
      id: row.id, ledger: row.ledger, closedAt: row.closed_at, txHash: row.tx_hash, contractId: row.contract_id,
      topicsXdr: row.topics_xdr, valueXdr: row.value_xdr,
    });
    const R = pointFromBytes(new Uint8Array(ev.data.r_e_point as Uint8Array));
    const parts = [
      { o: A, e: ea },
      { o: B, e: eb },
    ].map(({ o, e }) => {
      const keyShare = council.seats.find((x) => x.seat === o.seat)!.custodian!.key_share!;
      const p = { seat: o.seat, point: pointFromBytes(hexToBytes(e.P)), c: BigInt(e.c), z: BigInt(e.z) };
      if (!verifyPartial(p, pointFromBytes(hexToBytes(keyShare)), R, proofContext(registry, w.id, e.id))) {
        throw new Error(`seat ${o.seat}’s proof for event ${e.id} does not verify`);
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
