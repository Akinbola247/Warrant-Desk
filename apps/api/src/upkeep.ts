/**
 * Keeps Warrant Desk alive on the ledger. Every contract instance and every
 * contract's code has a time to live; when it runs out the entry is archived
 * and every call that touches it fails until someone restores it. Contracts
 * extend their own data as they write it, and the factory deliberately does
 * not extend shared entries per call (rent is charged on code size), so that
 * is this job's work:
 *
 *  - it watches the deployment's contracts, their code, the passkey account
 *    code, every deployed account and the council key the token reads;
 *  - it restores whatever has been archived;
 *  - it extends whatever would expire within `MIN_DAYS`, out to `TARGET_DAYS`.
 *
 * Fees are paid by the relayer's channels. What it last saw is kept in
 * `ttl_watch`, for the operator console.
 */
import { Address, Contract, rpc, xdr } from '@stellar/stellar-sdk';
import type { Deployment } from '@warrant-desk/chain';
import type { Db } from './db.js';
import type { Relayer } from './relayer.js';

const LEDGERS_PER_DAY = 17_280; // 5-second ledgers
export const MIN_DAYS = 30;
export const TARGET_DAYS = 90;
/**
 * Instances per transaction: small entries, well inside the footprint limits.
 * Code goes one entry per transaction: its rent is charged on its size, and a
 * large contract's code costs tens of XLM a month.
 */
const BATCH = 20;
const batches = (xs: Seen[]) => [...chunks(xs.filter((s) => s.kind !== 'code'), BATCH), ...xs.filter((s) => s.kind === 'code').map((s) => [s])];
/** Keys per getLedgerEntries request. */
const READ_BATCH = 100;

/** What each deployment contract is, for the operator console. */
const NAMES: Record<string, string> = {
  usdc: 'USDC',
  verifier: 'Proof verifier',
  policy: 'Eligibility policy',
  registry: 'Registry',
  auditor: 'Earlier registry (holds the council key the token reads)',
  token: 'Confidential USDC',
  webauthnVerifier: 'Passkey verifier',
  accountFactory: 'Account factory',
  team: 'Team policy (officers and approvals)',
};
const nameOf = (key: string) => NAMES[key] ?? key;

export interface Watched {
  key: xdr.LedgerKey;
  /** `data`: one stored value, such as the council key. */
  kind: 'instance' | 'code' | 'data';
  label: string;
}

export interface Seen extends Watched {
  /** Last ledger the entry is live, or null when it is archived or missing. */
  liveUntil: number | null;
}

/** What one pass should do, given what it saw at ledger `latest`. */
export function plan(seen: Seen[], latest: number, minDays = MIN_DAYS) {
  const restore = seen.filter((s) => s.liveUntil === null || s.liveUntil < latest);
  const extend = seen.filter((s) => s.liveUntil !== null && s.liveUntil >= latest && s.liveUntil - latest < minDays * LEDGERS_PER_DAY);
  return { restore, extend };
}

export const daysLeft = (liveUntil: number, latest: number) => (liveUntil - latest) / LEDGERS_PER_DAY;

const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const keyId = (k: xdr.LedgerKey) => k.toXDR('base64');

/**
 * The council key in the contract the token reads it from. Every payment
 * reads it, so it stays alive while money moves, but a quiet spell longer
 * than its time to live would archive it and stop every payment.
 */
export function councilKeyEntry(chain: Deployment): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(chain.contracts.auditor ?? chain.contracts.registry).toScAddress(),
    key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Key'), xdr.ScVal.scvU32(chain.auditorId)]),
    durability: xdr.ContractDataDurability.persistent,
  }));
}

export interface UpkeepPass {
  latest: number;
  watched: number;
  restored: number;
  extended: number;
  errors: string[];
}

export class Upkeep {
  private readonly server: rpc.Server;

  constructor(
    private readonly db: Db,
    private readonly chain: Deployment,
    private readonly relayer: Relayer,
  ) {
    this.server = new rpc.Server(chain.rpcUrl);
  }

  /** Contract instances and code to keep alive, labelled for people. */
  async watched(): Promise<Watched[]> {
    const instances: Watched[] = Object.entries(this.chain.contracts).map(([name, id]) => ({
      key: new Contract(id).getFootprint(),
      kind: 'instance',
      label: nameOf(name),
    }));
    const accounts = (await this.db.query(`select address, label from accounts where status = 'deployed' order by created_at`)).rows;
    for (const a of accounts) instances.push({ key: new Contract(a.address).getFootprint(), kind: 'instance', label: `Account · ${a.label}` });

    // Code: what each deployment contract runs, and the passkey account code.
    const code = new Map<string, string[]>([[this.chain.accountWasm, ['Passkey accounts']]]);
    const fixed = instances.slice(0, Object.keys(this.chain.contracts).length);
    const labels = new Map(fixed.map((w) => [keyId(w.key), w.label]));
    for (const batch of chunks(fixed, READ_BATCH)) {
      const r = await this.server.getLedgerEntries(...batch.map((w) => w.key));
      for (const e of r.entries) {
        const hash = wasmHash(e.val);
        if (hash) code.set(hash, [...(code.get(hash) ?? []), labels.get(keyId(e.key)) ?? 'contract']);
      }
    }
    const codes: Watched[] = [...code].map(([hash, users]) => ({
      key: xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, 'hex') })),
      kind: 'code',
      label: users.join(', '),
    }));
    const key: Watched = { key: councilKeyEntry(this.chain), kind: 'data', label: 'Council key' };
    return [...instances, key, ...codes];
  }

  private async look(watched: Watched[]): Promise<{ latest: number; seen: Seen[] }> {
    const latest = (await this.server.getLatestLedger()).sequence;
    const live = new Map<string, number>();
    for (const batch of chunks(watched, READ_BATCH)) {
      const r = await this.server.getLedgerEntries(...batch.map((w) => w.key));
      for (const e of r.entries) if (e.liveUntilLedgerSeq !== undefined) live.set(keyId(e.key), e.liveUntilLedgerSeq);
    }
    return { latest, seen: watched.map((w) => ({ ...w, liveUntil: live.get(keyId(w.key)) ?? null })) };
  }

  /** One pass: restore what is archived, extend what is due, record the result. */
  async run(): Promise<UpkeepPass> {
    const watched = await this.watched();
    const before = await this.look(watched);
    const { restore, extend } = plan(before.seen, before.latest);
    const errors: string[] = [];
    let restored = 0;
    let extended = 0;
    for (const batch of batches(restore)) {
      try {
        await this.relayer.keepAlive('restore', batch.map((s) => s.key));
        restored += batch.length;
        extend.push(...batch);
      } catch (err) {
        errors.push(`restoring ${batch.map((s) => s.label).join(', ')}: ${(err as Error).message}`);
      }
    }
    for (const batch of batches(extend)) {
      try {
        await this.relayer.keepAlive('extend', batch.map((s) => s.key), TARGET_DAYS * LEDGERS_PER_DAY);
        extended += batch.length;
      } catch (err) {
        errors.push(`extending ${batch.map((s) => s.label).join(', ')}: ${(err as Error).message}`);
      }
    }
    const after = restore.length || extend.length ? await this.look(watched) : before;
    await this.record(after.seen, after.latest);
    return { latest: after.latest, watched: watched.length, restored, extended, errors };
  }

  private async record(seen: Seen[], latest: number) {
    for (const s of seen) {
      await this.db.query(
        `insert into ttl_watch (key, kind, label, live_until, checked_ledger, checked_at) values ($1, $2, $3, $4, $5, now())
         on conflict (key) do update set kind = excluded.kind, label = excluded.label, live_until = excluded.live_until,
           checked_ledger = excluded.checked_ledger, checked_at = now()`,
        [keyId(s.key), s.kind, s.label, s.liveUntil, latest],
      );
    }
  }

  /** Runs now and then every `everyMs`; passes never overlap. */
  start(everyMs: number, log: (msg: string, detail?: unknown) => void) {
    let running = false;
    const pass = async () => {
      if (running) return;
      running = true;
      try {
        const r = await this.run();
        if (r.errors.length) log('ledger upkeep finished with errors', r);
        else if (r.restored || r.extended) log('ledger upkeep extended entries', r);
      } catch (err) {
        log('ledger upkeep failed', err);
      } finally {
        running = false;
      }
    };
    void pass();
    return setInterval(pass, everyMs);
  }
}

/** The code hash a contract instance runs, or null for a built-in (asset) contract. */
function wasmHash(data: xdr.LedgerEntryData): string | null {
  const entry = data.value as xdr.ContractDataEntry;
  const instance = entry.val.value as xdr.ScContractInstance;
  const exec = instance?.executable;
  if (!exec || exec.type !== 'contractExecutableWasm') return null;
  return Buffer.from((exec.value as xdr.Hash).toXDR()).toString('hex');
}
