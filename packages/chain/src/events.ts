/**
 * Reading Warrant Desk's contracts: events (via RPC `getEvents`) and the
 * proof payloads of token operations (via the transaction that carried them).
 *
 * The token's `Transfer` and `Withdraw` events omit the commitments
 * `C_transfer` and `C_spend'`, yet those are what make a disclosure
 * checkable. They travel in the operation's `data` argument, so the archive
 * stores the decoded payload next to each event.
 */
import { type Contract, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';

export type Native = ReturnType<typeof scValToNative>;

export interface ChainEvent {
  /** RPC event id: unique, and sorts in ledger order. */
  id: string;
  ledger: number;
  closedAt: string;
  txHash: string;
  contractId: string;
  /** First topic, e.g. `transfer`, `warrant_filed`. */
  name: string;
  /** Remaining topics, decoded. */
  topics: Native[];
  /** Event body, decoded (a field map for every event here). */
  data: Record<string, Native>;
  /** Lossless form, base64 XDR, as archived. */
  raw: { topics: string[]; value: string };
}

/** What the archive stores per event; `decodeArchived` restores a `ChainEvent`. */
export interface ArchivedEvent {
  id: string;
  ledger: number;
  closedAt: string;
  txHash: string;
  contractId: string;
  topicsXdr: string[];
  valueXdr: string;
}

export interface EventPage {
  events: ChainEvent[];
  cursor: string;
  latestLedger: number;
  oldestLedger: number;
}

export function decodeEvent(e: rpc.Api.EventResponse): ChainEvent {
  return decodeArchived({
    id: e.id,
    ledger: e.ledger,
    closedAt: e.ledgerClosedAt,
    txHash: e.txHash,
    contractId: (e.contractId as Contract | undefined)?.contractId() ?? '',
    topicsXdr: e.topic.map((t) => t.toXDR('base64')),
    valueXdr: e.value.toXDR('base64'),
  });
}

export function decodeArchived(a: ArchivedEvent): ChainEvent {
  const [head, ...rest] = a.topicsXdr.map((t) => scValToNative(xdr.ScVal.fromXDR(t, 'base64')));
  return {
    id: a.id,
    ledger: a.ledger,
    closedAt: a.closedAt,
    txHash: a.txHash,
    contractId: a.contractId,
    name: String(head),
    topics: rest,
    data: (scValToNative(xdr.ScVal.fromXDR(a.valueXdr, 'base64')) ?? {}) as Record<string, Native>,
    raw: { topics: a.topicsXdr, value: a.valueXdr },
  };
}

/** Decodes an archived operation payload (base64 XDR of the `data` bytes). */
export const decodePayload = (b64: string) => scValToNative(xdr.ScVal.fromXDR(b64, 'base64')) as Record<string, Native>;

/**
 * One page of events from `contractIds`, starting at a ledger or after a
 * cursor. RPC keeps a bounded window; anything older must come from the
 * archive.
 */
export async function fetchEvents(
  server: rpc.Server,
  contractIds: string[],
  from: { startLedger: number } | { cursor: string },
  limit = 200,
): Promise<EventPage> {
  const filters = [{ type: 'contract' as const, contractIds }];
  const res = await server.getEvents({ filters, limit, ...from } as rpc.Api.GetEventsRequest);
  return {
    events: res.events.map(decodeEvent),
    cursor: res.cursor,
    latestLedger: res.latestLedger,
    oldestLedger: res.oldestLedger,
  };
}

/**
 * The `data: Bytes` argument of the token call in a transaction, decoded
 * from XDR (`RegisterData`, `WithdrawData` or `TransferData`). Returns
 * `undefined` for calls without one (deposit, merge). Returned as base64 XDR,
 * the form the archive keeps; `decodePayload` reads it.
 */
export async function fetchOperationPayload(
  server: rpc.Server,
  txHash: string,
  tokenId: string,
  fn: 'register' | 'withdraw' | 'confidential_transfer',
): Promise<{ xdr: string } | undefined> {
  const tx = await server.getTransaction(txHash);
  if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`transaction ${txHash} is ${tx.status}`);
  }
  return payloadFromEnvelope(tx.envelopeXdr, tokenId, fn);
}

export function payloadFromEnvelope(
  env: xdr.TransactionEnvelope,
  tokenId: string,
  fn: string,
): { xdr: string } | undefined {
  const tx =
    env.type === 'envelopeTypeTxFeeBump' ? env.feeBump.tx.innerTx.v1.tx : env.type === 'envelopeTypeTx' ? env.v1.tx : undefined;
  for (const op of tx?.operations ?? []) {
    if (op.body.type !== 'invokeHostFunction') continue;
    const hf = op.body.invokeHostFunctionOp.hostFunction;
    if (hf.type !== 'hostFunctionTypeInvokeContract') continue;
    const call = hf.invokeContract;
    const target = scValToNative(xdr.ScVal.scvAddress(call.contractAddress));
    if (target !== tokenId || call.functionName.toString() !== fn) continue;
    const bytes = scValToNative(call.args[call.args.length - 1]) as Uint8Array;
    return { xdr: Buffer.from(bytes).toString('base64') };
  }
  return undefined;
}

/** The ledger a `getEvents` cursor points at (its TOID's upper 32 bits). */
export function cursorLedger(cursor: string): number {
  return Number(BigInt(cursor.split('-')[0]) >> 32n);
}

/**
 * Pages through events until the RPC's latest ledger. Each request only
 * scans a bounded range of ledgers, so empty pages are normal on the way.
 */
export async function* scanEvents(
  server: rpc.Server,
  contractIds: string[],
  from: { startLedger: number } | { cursor: string },
  limit = 200,
): AsyncGenerator<EventPage> {
  let position = from;
  for (;;) {
    const page = await fetchEvents(server, contractIds, position, limit);
    yield page;
    const reached = cursorLedger(page.cursor) >= page.latestLedger;
    if (page.events.length === 0 && reached) return;
    if ('cursor' in position && position.cursor === page.cursor) return;
    position = { cursor: page.cursor };
  }
}
