/**
 * The node's own index of the token's withdrawals and transfers, read from
 * the chain. A warrant's scope comes from here and never from the operator:
 * if the node multiplied whatever ephemeral points it was handed, it would be
 * a decryption oracle for accounts outside the warrant.
 *
 * RPC keeps a bounded window of events. A node that starts after that window
 * has moved past the deployment's first ledger fills the gap from the other
 * two nodes, and only with entries both of them report identically.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ChainEvent, type Deployment, cursorLedger, ephemeralPoint, rpcServer, scanEvents } from '@warrant-desk/chain';
import { pointToBytes } from '@warrant-desk/sdk';

export interface IndexedEvent {
  /** RPC event id; sorts in ledger order. */
  id: string;
  ledger: number;
  /** Ledger close time, unix seconds. */
  at: number;
  txHash: string;
  kind: 'transfer' | 'withdraw';
  from: string;
  to?: string;
  /** Ephemeral point `R_e`, 64 bytes hex. */
  R: string;
}

export interface IndexCursor {
  /** RPC cursor to resume from; absent before the first scan. */
  cursor?: string;
  ledger: number;
  /** Wall-clock time (unix s) at which the index last caught up with the RPC's latest ledger. */
  syncedAt: number;
}

export function toIndexed(e: ChainEvent): IndexedEvent | undefined {
  if (e.name !== 'transfer' && e.name !== 'withdraw') return undefined;
  const R = ephemeralPoint(e);
  if (!R) return undefined;
  return {
    id: e.id,
    ledger: e.ledger,
    at: Math.floor(Date.parse(e.closedAt) / 1000),
    txHash: e.txHash,
    kind: e.name,
    from: String(e.topics[0]),
    to: e.name === 'transfer' ? String(e.topics[1]) : undefined,
    R: Buffer.from(pointToBytes(R)).toString('hex'),
  };
}

export class EventIndex {
  private readonly file: string;
  private readonly cursorFile: string;
  private events: IndexedEvent[] = [];
  private ids = new Set<string>();
  state: IndexCursor;

  constructor(dir: string, startLedger: number) {
    this.file = join(dir, 'events.jsonl');
    this.cursorFile = join(dir, 'events.cursor.json');
    if (existsSync(this.file)) {
      for (const line of readFileSync(this.file, 'utf8').split('\n')) {
        if (line) this.remember(JSON.parse(line));
      }
    }
    this.state = existsSync(this.cursorFile)
      ? JSON.parse(readFileSync(this.cursorFile, 'utf8'))
      : { ledger: startLedger, syncedAt: 0 };
  }

  private remember(e: IndexedEvent): boolean {
    if (this.ids.has(e.id)) return false;
    this.ids.add(e.id);
    this.events.push(e);
    return true;
  }

  add(events: IndexedEvent[]): void {
    const fresh = events.filter((e) => this.remember(e));
    if (fresh.length) {
      appendFileSync(this.file, fresh.map((e) => `${JSON.stringify(e)}\n`).join(''));
      this.events.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }
  }

  saveCursor(c: IndexCursor): void {
    this.state = c;
    writeFileSync(this.cursorFile, JSON.stringify(c));
  }

  /** Events concerning `account` with `from ≤ at < to`. */
  scope(account: string, from: number, to: number): IndexedEvent[] {
    return this.events.filter((e) => e.at >= from && e.at < to && (e.from === account || e.to === account));
  }

  page(after: string | undefined, limit: number): IndexedEvent[] {
    const start = after ? this.events.findIndex((e) => e.id > after) : 0;
    return start < 0 ? [] : this.events.slice(start, start + limit);
  }

  get size(): number {
    return this.events.length;
  }

  // ---------------------------------------------------------- syncing

  /** Reads new token events from RPC. Returns how many were added. */
  async sync(net: Deployment, fetchPeerPages?: PeerPages): Promise<number> {
    const server = rpcServer(net);
    let added = 0;
    if (!this.state.cursor) {
      const { oldestLedger } = await server.getHealth();
      if (this.state.ledger < oldestLedger) {
        if (!fetchPeerPages) throw new Error(`ledger ${this.state.ledger} is past RPC retention and no peers can fill the gap`);
        added += await this.backfill(fetchPeerPages, oldestLedger);
        this.state.ledger = oldestLedger;
      }
    }
    const from = this.state.cursor ? { cursor: this.state.cursor } : { startLedger: this.state.ledger };
    for await (const page of scanEvents(server, [net.contracts.token], from)) {
      const before = this.size;
      this.add(page.events.map(toIndexed).filter((e): e is IndexedEvent => !!e));
      added += this.size - before;
      const reached = cursorLedger(page.cursor) >= page.latestLedger;
      this.saveCursor({
        cursor: page.cursor,
        ledger: cursorLedger(page.cursor),
        syncedAt: reached ? Math.floor(Date.now() / 1000) : this.state.syncedAt,
      });
    }
    return added;
  }

  /** Fills events before `untilLedger` from two peers that agree entry for entry. */
  private async backfill(pages: PeerPages, untilLedger: number): Promise<number> {
    let after: string | undefined;
    let added = 0;
    for (;;) {
      const [a, b] = await pages(after);
      const sa = JSON.stringify(a);
      if (sa !== JSON.stringify(b)) throw new Error(`peers disagree on events after ${after ?? 'the start'}`);
      const before = a.filter((e) => e.ledger < untilLedger);
      for (const e of before) {
        if (!/^[0-9a-f]{128}$/.test(e.R)) throw new Error(`malformed event ${e.id} from peers`);
      }
      const n = this.size;
      this.add(before);
      added += this.size - n;
      if (before.length < a.length || a.length === 0) return added;
      after = a[a.length - 1].id;
    }
  }
}

/** Fetches the same page of indexed events from two peers. */
export type PeerPages = (after: string | undefined) => Promise<[IndexedEvent[], IndexedEvent[]]>;
