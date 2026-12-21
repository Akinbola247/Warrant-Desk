/**
 * The fee-sponsoring relayer. People sign with passkeys and never hold XLM:
 * the relayer wraps their signed authorization entries in a transaction from
 * one of its channel accounts and pays the fee. It sponsors fees, never
 * authority: it refuses any call that would need its own signature as an
 * authorizer, and it only relays calls to Warrant Desk contracts.
 *
 * Two steps, so the passkey signs exactly what will be submitted:
 *  - `prepare`: simulate the call and return the authorization entries the
 *    caller must sign, with the ledger to sign them until;
 *  - `submit`: re-simulate with the signed entries (now enforcing the
 *    signatures), check the fee, sign as the channel, submit, wait.
 *
 * Channels are locked with Postgres advisory locks, so several API
 * instances can share them without sequence-number collisions.
 */
import { createHash } from 'node:crypto';
import { type FeeBumpTransaction, Keypair, Operation, SorobanDataBuilder, type Transaction, TransactionBuilder, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { AnchorClient, type Deployment, anchorFor, patiently, rpcServer, stroopsOf, tokenClaims, unanswered, withdrawDestination } from '@warrant-desk/chain';
import type { PoolClient } from 'pg';
import type { Db } from './db.js';
import { NotConfigured } from './mailer.js';

export interface Call {
  contract: string;
  fn: string;
  /** Arguments as base64 XDR `ScVal`s. */
  args: string[];
  /** For a USDC transfer to a bank anchor: the anchor's transaction and the account's token with that anchor. */
  anchor?: { id: string; token: string };
}

export interface Prepared {
  /** Authorization entries to sign, base64 XDR. */
  auth: string[];
  latestLedger: number;
  /** Sign the entries to expire at this ledger (about five minutes). */
  validUntilLedger: number;
}

export interface Relayed {
  hash: string;
  ledger: number;
  /** Return value, base64 XDR `ScVal`. */
  returnValue?: string;
  feeCharged: number;
}

export class RelayError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The contract's error code, when a contract refused the call. */
    readonly code?: number,
  ) {
    super(message);
  }
}

/** Decides whether a user may have a call relayed. */
export type RelayPolicy = (call: Call, userId: string | null) => Promise<boolean>;

/**
 * A call made through a developer app rather than by a signed-in person: the
 * app's own rule decides, and its own daily quota and usage apply.
 */
export interface AppRelay {
  id: string;
  allows: (call: Call) => Promise<boolean>;
}

const SIGN_WINDOW_LEDGERS = 60;
const MAX_FEE_STROOPS = 50_000_000; // 5 XLM: far above any Warrant Desk call
const DAILY_QUOTA = 500;
/** Transactions paid for one developer app in a day. */
export const APP_DAILY_QUOTA = 2_000;
/** Most one upkeep transaction may cost: three months' rent for the largest contract's code is about 130 XLM. */
const MAX_UPKEEP_FEE_STROOPS = 2_500_000_000; // 250 XLM

const lockId = (channel: string) => createHash('sha256').update(`relay:${channel}`).digest().readBigInt64BE(0);

export class Relayer {
  private readonly server: rpc.Server;

  constructor(
    private readonly db: Db,
    private readonly net: Deployment,
    private readonly channels: Keypair[],
    private readonly policy: RelayPolicy,
  ) {
    this.server = rpcServer(net);
  }

  get configured() {
    return this.channels.length > 0;
  }

  private op(call: Call, auth: xdr.SorobanAuthorizationEntry[] = []) {
    return Operation.invokeContractFunction({
      contract: call.contract,
      function: call.fn,
      args: call.args.map((a) => xdr.ScVal.fromXDR(a, 'base64')),
      auth,
    });
  }

  private account(id: string) {
    return patiently(() => this.server.getAccount(id));
  }

  /** Sends a signed transaction. When no answer comes back it may still have arrived, and the error says so. */
  private async send(tx: Transaction | FeeBumpTransaction): Promise<rpc.Api.SendTransactionResponse> {
    try {
      return await patiently(() => this.server.sendTransaction(tx));
    } catch (err) {
      if (unanswered(err)) throw unsettled(Buffer.from(tx.hash()).toString('hex'), rpc.Api.GetTransactionStatus.NOT_FOUND);
      throw err;
    }
  }

  /** Waits for a sent transaction's outcome. Losing the connection meanwhile is not a failure. */
  private async settled(hash: string): Promise<rpc.Api.GetTransactionResponse> {
    try {
      return await patiently(() => this.server.pollTransaction(hash, { attempts: 30, sleepStrategy: () => 1000 }), [1000, 3000, 6000]);
    } catch (err) {
      if (unanswered(err)) throw unsettled(hash, rpc.Api.GetTransactionStatus.NOT_FOUND);
      throw err;
    }
  }

  private async check(call: Call, userId: string | null, app?: AppRelay) {
    if (!this.configured) throw new NotConfigured('the relayer');
    if (app) {
      if (!(await app.allows(call))) throw new RelayError(403, 'this app may not make that call');
      const n = await this.db.query(
        `select count(*)::int as n from relayed_transactions where app_id = $1 and created_at > now() - interval '1 day'`,
        [app.id],
      );
      if (n.rows[0].n >= APP_DAILY_QUOTA) throw new RelayError(429, `this app has used its ${APP_DAILY_QUOTA} paid transactions for today; try again tomorrow`);
      return;
    }
    if (!(await this.policy(call, userId))) throw new RelayError(403, 'this account is not allowed to do that here');
    if (userId) {
      const n = await this.db.query(
        `select count(*)::int as n from relayed_transactions where user_id = $1 and created_at > now() - interval '1 day'`,
        [userId],
      );
      if (n.rows[0].n >= DAILY_QUOTA) throw new RelayError(429, 'you have reached the number of transactions we pay for in a day; try again tomorrow');
    }
  }

  /** Entries that would make a channel account an authorizer are refused. */
  private assertNoSourceAuth(entries: xdr.SorobanAuthorizationEntry[]) {
    for (const e of entries) {
      if (e.credentials.type === 'sorobanCredentialsSourceAccount') {
        throw new RelayError(403, 'the call needs the relayer itself to authorize it; refused');
      }
    }
  }

  /** Whether this user may have the call relayed, without counting it against their quota. */
  async allows(call: Call, userId: string | null): Promise<boolean> {
    return this.configured && this.policy(call, userId);
  }

  async prepare(call: Call, userId: string | null, app?: AppRelay): Promise<Prepared> {
    await this.check(call, userId, app);
    const source = await this.account(this.channels[0].publicKey());
    const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: this.net.networkPassphrase })
      .addOperation(this.op(call))
      .setTimeout(60)
      .build();
    const sim = await patiently(() => this.server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim)) throw simulationError(sim);
    const auth = sim.result?.auth ?? [];
    this.assertNoSourceAuth(auth);
    return {
      auth: auth.map((a) => a.toXDR('base64')),
      latestLedger: sim.latestLedger,
      validUntilLedger: sim.latestLedger + SIGN_WINDOW_LEDGERS,
    };
  }

  async submit(call: Call, signed: string[], userId: string | null, app?: AppRelay): Promise<Relayed> {
    await this.check(call, userId, app);
    const auth = signed.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64'));
    this.assertNoSourceAuth(auth);
    return this.withChannel(async (channel) => {
      const record = (status: string, extra: { hash?: string; fee?: number; error?: string } = {}) =>
        this.db.query(
          `insert into relayed_transactions (user_id, channel, contract, fn, tx_hash, status, fee_charged, error, app_id)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [userId, channel.publicKey(), call.contract, call.fn, extra.hash ?? null, status, extra.fee ?? null, extra.error ?? null, app?.id ?? null],
        );
      try {
        for (let attempt = 0; ; attempt++) {
          const source = await this.account(channel.publicKey());
          const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: this.net.networkPassphrase })
            .addOperation(this.op(call, auth))
            .setTimeout(60)
            .build();
          const sim = await patiently(() => this.server.simulateTransaction(tx));
          if (rpc.Api.isSimulationError(sim)) throw simulationError(sim);
          if (rpc.Api.isSimulationRestore(sim)) await this.restore(channel, sim);
          if (Number(sim.minResourceFee) > MAX_FEE_STROOPS) throw new RelayError(400, 'this costs more in network fees than we can pay for you');
          const ready = rpc.assembleTransaction(tx, sim).build();
          ready.sign(channel);
          const sent = await this.send(ready);
          if (sent.status === 'ERROR') throw new RelayError(502, `Stellar did not accept the transaction (${sent.errorResult?.result.type ?? 'error'}). Nothing was changed; try again`);
          const done = await this.settled(sent.hash);
          // It failed on the ledger, so nothing was changed and the signatures are unspent. Usually someone
          // else's call landed first (two custodians voting at once): simulate against the new state, once,
          // which either goes through or says why it cannot.
          if (done.status === rpc.Api.GetTransactionStatus.FAILED && attempt === 0) continue;
          if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw unsettled(sent.hash, done.status);
          const fee = Number(done.resultXdr?.feeCharged ?? 0);
          await record('success', { hash: sent.hash, fee });
          return { hash: sent.hash, ledger: done.ledger, returnValue: done.returnValue?.toXDR('base64'), feeCharged: fee };
        }
      } catch (err) {
        await record(err instanceof RelayError && err.status < 500 ? 'rejected' : 'failed', { error: (err as Error).message });
        throw err;
      }
    });
  }

  /**
   * Keeps ledger entries alive, paid by a channel: `restore` brings archived
   * entries back; `extend` makes each live for `ledgers` more ledgers. No
   * signature but the channel's is involved: rent is not authority.
   */
  async keepAlive(op: 'restore' | 'extend', keys: xdr.LedgerKey[], ledgers = 0): Promise<Relayed> {
    if (!this.configured) throw new NotConfigured('the relayer');
    const fn = op === 'restore' ? 'restore_footprint' : 'extend_footprint_ttl';
    return this.withChannel(async (channel) => {
      try {
        const source = await this.account(channel.publicKey());
        const data = op === 'restore' ? new SorobanDataBuilder().setReadWrite(keys) : new SorobanDataBuilder().setReadOnly(keys);
        const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: this.net.networkPassphrase })
          .setSorobanData(data.build())
          .addOperation(op === 'restore' ? Operation.restoreFootprint({}) : Operation.extendFootprintTtl({ extendTo: ledgers }))
          .setTimeout(60)
          .build();
        const ready = await this.server.prepareTransaction(tx);
        if (Number(ready.fee) > MAX_UPKEEP_FEE_STROOPS) {
          throw new RelayError(400, `keeping ${keys.length} entries alive would cost ${Number(ready.fee) / 1e7} XLM, over the ${MAX_UPKEEP_FEE_STROOPS / 1e7} XLM limit`);
        }
        ready.sign(channel);
        const sent = await this.send(ready);
        if (sent.status === 'ERROR') throw new RelayError(502, `Stellar did not accept the transaction (${sent.errorResult?.result.type ?? 'error'}). Nothing was changed; try again`);
        const done = await this.settled(sent.hash);
        if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw unsettled(sent.hash, done.status);
        const fee = Number(done.resultXdr?.feeCharged ?? 0);
        await this.record(null, channel, 'ledger', fn, 'success', { hash: sent.hash, fee });
        return { hash: sent.hash, ledger: done.ledger, feeCharged: fee };
      } catch (err) {
        await this.record(null, channel, 'ledger', fn, err instanceof RelayError && err.status < 500 ? 'rejected' : 'failed', { error: (err as Error).message });
        throw err;
      }
    });
  }

  private record(userId: string | null, channel: Keypair, contract: string, fn: string, status: string, extra: { hash?: string; fee?: number; error?: string } = {}) {
    return this.db.query(
      `insert into relayed_transactions (user_id, channel, contract, fn, tx_hash, status, fee_charged, error)
       values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [userId, channel.publicKey(), contract, fn, extra.hash ?? null, status, extra.fee ?? null, extra.error ?? null],
    );
  }

  /** Restores archived entries the call needs, paid by the channel. */
  private async restore(channel: Keypair, sim: rpc.Api.SimulateTransactionRestoreResponse) {
    const source = await this.account(channel.publicKey());
    const tx = new TransactionBuilder(source, { fee: sim.restorePreamble.minResourceFee, networkPassphrase: this.net.networkPassphrase })
      .setSorobanData(sim.restorePreamble.transactionData.build())
      .addOperation(Operation.restoreFootprint({}))
      .setTimeout(60)
      .build();
    tx.sign(channel);
    const sent = await this.server.sendTransaction(tx);
    await this.server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 });
  }

  /** Runs `fn` holding a channel no other instance is using. */
  private async withChannel<T>(fn: (channel: Keypair) => Promise<T>): Promise<T> {
    const client: PoolClient = await this.db.connect();
    try {
      for (let attempt = 0; attempt < 120; attempt++) {
        const order = [...this.channels].sort(() => Math.random() - 0.5);
        for (const channel of order) {
          const id = lockId(channel.publicKey());
          const got = await client.query('select pg_try_advisory_lock($1) as ok', [id.toString()]);
          if (got.rows[0].ok) {
            try {
              return await fn(channel);
            } finally {
              await client.query('select pg_advisory_unlock($1)', [id.toString()]);
            }
          }
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new RelayError(503, 'the network is busy right now; try again in a minute');
    } finally {
      client.release();
    }
  }
}

/** Sent, but not confirmed: it either failed on the ledger or may still land. */
const unsettled = (hash: string, status: rpc.Api.GetTransactionStatus) =>
  new RelayError(
    502,
    status === rpc.Api.GetTransactionStatus.FAILED
      ? `the transaction failed on Stellar and nothing was changed (${hash})`
      : `Stellar has not confirmed this yet. Check your activity before trying again (${hash})`,
  );

function simulationError(sim: rpc.Api.SimulateTransactionErrorResponse): RelayError {
  const code = /Error\(Contract, #(\d+)\)/.exec(sim.error)?.[1];
  const refused = new RelayError(400, 'Stellar refused this. Nothing was changed', code ? Number(code) : undefined);
  refused.cause = sim.error;
  return refused;
}

/** Accounts this user may move money from: their own, and their organizations'. */
async function controls(db: Db, account: string, userId: string): Promise<boolean> {
  const r = await db.query(
    `select 1 from accounts a
     where a.address = $1 and a.status = 'deployed'
       and (a.user_id = $2 or a.org_id in (select org_id from memberships where user_id = $2))`,
    [account, userId],
  );
  return Boolean(r.rowCount);
}

/**
 * A USDC transfer is relayed only as the payment a bank anchor is waiting for:
 * the anchor itself, asked with the account's own token, must say that this
 * withdrawal is waiting for exactly this amount at exactly this address. The
 * relayer never pays for an arbitrary transfer of public USDC.
 */
export function anchorWithdrawalCheck(net: Deployment, f: typeof fetch = (...a) => fetch(...a)) {
  const config = anchorFor(net.networkPassphrase);
  let client: { at: number; c: Promise<AnchorClient> } | null = null;
  const anchor = () => {
    if (!config) throw new RelayError(403, 'bank transfers are not available on this network');
    if (!client || Date.now() - client.at > 10 * 60_000) {
      client = { at: Date.now(), c: AnchorClient.connect(config, f) };
      client.c.catch(() => (client = null));
    }
    return client.c;
  };
  return async (call: Call): Promise<{ from: string } | null> => {
    if (call.contract !== net.contracts.usdc || call.fn !== 'transfer' || !call.anchor || call.args.length !== 3) return null;
    const [from, to, amount] = call.args.map((a) => scValToNative(xdr.ScVal.fromXDR(a, 'base64')) as unknown);
    if (typeof from !== 'string' || typeof to !== 'string' || typeof amount !== 'bigint') return null;
    let sub: string;
    try {
      sub = tokenClaims(call.anchor.token).sub;
    } catch {
      return null;
    }
    if (sub !== from) return null;
    const c = await anchor();
    let t;
    try {
      t = await c.transaction(call.anchor.token, call.anchor.id);
    } catch (err) {
      throw new RelayError(400, `${c.config.name} could not confirm this withdrawal: ${(err as Error).message}`);
    }
    if (t.kind !== 'withdrawal' || t.status !== 'pending_user_transfer_start' || !t.amount_in) return null;
    let dest: string;
    try {
      dest = withdrawDestination(t);
    } catch {
      return null;
    }
    if (dest !== to || stroopsOf(t.amount_in) !== amount) return null;
    return { from };
  };
}

/** Warrant Desk's relay policy: its own contracts, accounts its users control, and payments to a bank anchor. */
export function warrantDeskPolicy(db: Db, net: Deployment, anchorCheck = anchorWithdrawalCheck(net)): RelayPolicy {
  const allowed: Record<string, string[]> = {
    [net.contracts.token]: ['register', 'deposit', 'merge', 'withdraw', 'confidential_transfer'],
    [net.contracts.registry]: [
      'file_warrant', 'withdraw_warrant', 'vote_warrant', 'reveal_subject',
      'propose', 'vote', 'accept_seat', 'accept_nomination', 'execute', 'cancel',
    ],
    [net.contracts.accountFactory]: ['create'],
  };
  return async (call, userId) => {
    if (allowed[call.contract]?.includes(call.fn)) return true;
    if (!userId) return false;
    if (call.contract === net.contracts.usdc) {
      const ok = await anchorCheck(call);
      return Boolean(ok && (await controls(db, ok.from, userId)));
    }
    // Managing one's own account (adding a device, renaming a rule), or an organization's, its team
    // included. Who may sign is the account's to decide: with a team, a change can need an officer's
    // approval as well, and whoever approves last sends it.
    return controls(db, call.contract, userId);
  };
}
