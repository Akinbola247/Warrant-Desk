/**
 * The event archive. RPC keeps about a week of events; wallet recovery,
 * holder statements and warrant disclosure need all of them, forever
 * (OpenZeppelin's indexer requirement). Every event of the token, policy and
 * registry is stored with its raw XDR and, for proof-carrying token
 * operations, the operation's payload.
 */
import {
  type ChainEvent,
  type Deployment,
  fetchOperationPayload,
  payloadFunction,
  rpcServer,
  scanEvents,
} from '@warrant-desk/chain';
import type { rpc } from '@stellar/stellar-sdk';
import { type Db, inTx } from './db.js';

const STREAM = 'contracts';
const ADDRESS = /^[GC][A-Z2-7]{55}$/;

/** JSON-safe form of decoded event values, for the `data` column. */
export function jsonSafe(v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString('hex');
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)]));
  return v;
}

/** Every Stellar address an event mentions, in topics or data. */
export function mentionedAccounts(e: ChainEvent): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === 'string' && ADDRESS.test(v)) out.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object' && !(v instanceof Uint8Array)) Object.values(v).forEach(walk);
  };
  walk(e.topics);
  walk(e.data);
  return [...out];
}

export type ArchiveListener = (events: ChainEvent[]) => Promise<void>;

export class Archive {
  private readonly server: rpc.Server;
  private readonly contracts: string[];
  private stopped = false;

  constructor(
    private readonly db: Db,
    private readonly chain: Deployment,
    private readonly onEvents: ArchiveListener = async () => {},
  ) {
    this.server = rpcServer(chain);
    this.contracts = [chain.contracts.token, chain.contracts.policy, chain.contracts.registry];
  }

  /** Catches up to the RPC's latest ledger. Returns how many events were stored. */
  async sync(): Promise<number> {
    const state = (await this.db.query('select cursor, ledger from sync_state where stream = $1', [STREAM])).rows[0];
    let from: { cursor: string } | { startLedger: number };
    if (state?.cursor) {
      from = { cursor: state.cursor };
    } else {
      const health = await this.server.getHealth();
      if (health.oldestLedger > this.chain.startLedger) {
        // Events older than the RPC window are gone from RPC; the archive
        // would start with a hole. Refuse rather than serve partial history.
        throw new Error(
          `archive start ledger ${this.chain.startLedger} is older than RPC retention (${health.oldestLedger}); ` +
            'backfill from a full-history source first',
        );
      }
      from = { startLedger: this.chain.startLedger };
    }
    let stored = 0;
    for await (const page of scanEvents(this.server, this.contracts, from)) {
      const withPayload = await Promise.all(page.events.map((e) => this.payloadFor(e)));
      await inTx(this.db, async (tx) => {
        for (const [e, payload] of withPayload) {
          const inserted = await tx.query(
            `insert into events (id, contract_id, ledger, closed_at, tx_hash, name, topics_xdr, value_xdr, payload_xdr, data)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (id) do nothing`,
            [e.id, e.contractId, e.ledger, e.closedAt, e.txHash, e.name, e.raw.topics, e.raw.value, payload ?? null,
              JSON.stringify(jsonSafe({ topics: e.topics, data: e.data }))],
          );
          if (inserted.rowCount === 0) continue;
          stored++;
          for (const a of mentionedAccounts(e)) {
            await tx.query('insert into event_accounts (event_id, account) values ($1,$2) on conflict do nothing', [e.id, a]);
          }
        }
        await tx.query(
          `insert into sync_state (stream, cursor, ledger, updated_at) values ($1,$2,$3,now())
           on conflict (stream) do update set cursor = excluded.cursor, ledger = excluded.ledger, updated_at = now()`,
          [STREAM, page.cursor, page.latestLedger],
        );
      });
      if (page.events.length) await this.onEvents(withPayload.map(([e]) => e));
      if (this.stopped) break;
    }
    return stored;
  }

  private async payloadFor(e: ChainEvent): Promise<[ChainEvent, string | undefined]> {
    const fn = e.contractId === this.chain.contracts.token ? payloadFunction(e.name) : undefined;
    if (!fn) return [e, undefined];
    const p = await fetchOperationPayload(this.server, e.txHash, this.chain.contracts.token, fn);
    if (!p) throw new Error(`no ${fn} call to the token in ${e.txHash}`);
    return [e, p.xdr];
  }

  /** Runs `sync` on an interval until `stop`. Errors are logged, not fatal. */
  run(intervalMs: number, log: (msg: string, err?: unknown) => void): void {
    const tick = async () => {
      if (this.stopped) return;
      try {
        const n = await this.sync();
        if (n) log(`archived ${n} events`);
      } catch (err) {
        log('archive sync failed', err);
      }
      if (!this.stopped) setTimeout(tick, intervalMs);
    };
    void tick();
  }

  stop(): void {
    this.stopped = true;
  }
}
