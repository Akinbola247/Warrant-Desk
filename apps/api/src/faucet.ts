/**
 * Testnet USDC for people trying Warrant Desk.
 *
 * One shared account, created on first use, buys Circle testnet USDC with
 * friendbot XLM and pays 10 USDC a day to a deployed smart account. The
 * secret stays in server_secrets and is never returned to the client.
 */
import {
  Address, Asset, BASE_FEE, Contract, Horizon, Keypair, Operation, TransactionBuilder, nativeToScVal, rpc,
} from '@stellar/stellar-sdk';
import { horizonServer, rpcServer } from '@warrant-desk/chain';
import type { Config } from './config.js';
import { type Db, inTx } from './db.js';

/** 10 USDC, in 7-decimal stroops. */
export const FAUCET_AMOUNT = 100_000_000n;
const DAY_MS = 86_400_000;
const PENDING_MS = 10 * 60_000;

const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const HORIZON = 'https://horizon-testnet.stellar.org';

export class FaucetError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export interface FaucetStatus {
  amount: string;
  state: 'ready' | 'cooling' | 'deploying';
  nextAt: string | null;
}

function staleSequence(err: unknown): boolean {
  const e = err as { message?: string; response?: { data?: { extras?: { result_codes?: { transaction?: string } } } } } | null;
  return e?.response?.data?.extras?.result_codes?.transaction === 'tx_bad_seq' || /bad_?seq/i.test(String(e?.message ?? ''));
}

export class Faucet {
  private static queue: Promise<unknown> = Promise.resolve();
  private readonly horizon = horizonServer(HORIZON);
  private readonly usdc = new Asset('USDC', USDC_ISSUER);

  constructor(
    protected readonly db: Db,
    protected readonly cfg: Config,
  ) {}

  async status(userId: string, account: string): Promise<FaucetStatus> {
    this.testnetOnly();
    const row = await this.ownAccount(userId, account);
    if (row.status !== 'deployed') return { amount: FAUCET_AMOUNT.toString(), state: 'deploying', nextAt: null };
    const nextAt = await this.cooldown(account);
    return { amount: FAUCET_AMOUNT.toString(), state: nextAt ? 'cooling' : 'ready', nextAt };
  }

  async drip(userId: string, account: string): Promise<{ hash: string; amount: string; nextAt: string }> {
    this.testnetOnly();
    const row = await this.ownAccount(userId, account);
    if (row.status !== 'deployed') throw new FaucetError('your account is still being created on Stellar', 409);
    return this.pay({ userId }, account);
  }

  /** The same daily test USDC, for an account made through a developer app. */
  async dripForApp(appId: string, account: string): Promise<{ hash: string; amount: string; nextAt: string }> {
    this.testnetOnly();
    const row = (await this.db.query('select status from dev_app_accounts where address = $1 and app_id = $2', [account, appId])).rows[0];
    if (!row) throw new FaucetError('that account was not made through this app', 403);
    if (row.status !== 'deployed') throw new FaucetError('this account is still being created on Stellar', 409);
    return this.pay({ appId }, account);
  }

  private async pay(owner: { userId?: string; appId?: string }, account: string): Promise<{ hash: string; amount: string; nextAt: string }> {
    const id = await this.reserve(owner, account);
    try {
      const hash = await this.deliver(account);
      await this.db.query('update faucet_drips set tx_hash = $2 where id = $1', [id, hash]);
      return { hash, amount: FAUCET_AMOUNT.toString(), nextAt: new Date(Date.now() + DAY_MS).toISOString() };
    } catch (err) {
      await this.db.query('delete from faucet_drips where id = $1 and tx_hash is null', [id]);
      if (err instanceof FaucetError) throw err;
      console.error(`faucet: paying ${account} failed: ${(err as Error)?.message ?? JSON.stringify(err)}`);
      throw new FaucetError('test USDC could not be sent just now; try again shortly', 502);
    }
  }

  /** Buys test USDC if the faucet is short, then pays this account. Tests replace this. */
  protected async deliver(to: string): Promise<string> {
    return this.inTurn(async () => {
      const kp = await this.faucetKey();
      for (let attempt = 0; ; attempt++) {
        try {
          await this.ensureUsdc(kp);
          return await this.transfer(kp, to);
        } catch (err) {
          // A server a ledger behind hands out a used sequence number: the transaction never ran.
          if (attempt >= 3 || !staleSequence(err)) throw err;
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
    });
  }

  /**
   * One payment at a time: they all leave one account, and two built together
   * would share a sequence number, so one would never land. Only the first in
   * this process's queue holds a connection, for the lock other instances respect.
   */
  private inTurn<T>(pay: () => Promise<T>): Promise<T> {
    const mine = Faucet.queue.then(async () => {
      const client = await this.db.connect();
      try {
        await client.query(`select pg_advisory_lock(hashtext('usdc-faucet-pay'))`);
        try {
          return await pay();
        } finally {
          await client.query(`select pg_advisory_unlock(hashtext('usdc-faucet-pay'))`);
        }
      } finally {
        client.release();
      }
    });
    Faucet.queue = mine.catch(() => undefined);
    return mine;
  }

  private testnetOnly() {
    if (this.cfg.chain.network !== 'testnet') throw new FaucetError('the faucet is only on testnet', 404);
  }

  private async ownAccount(userId: string, account: string): Promise<{ status: string }> {
    const row = (
      await this.db.query(
        `select a.status from accounts a
         where a.address = $1
           and (a.user_id = $2 or exists (select 1 from memberships m where m.org_id = a.org_id and m.user_id = $2))`,
        [account, userId],
      )
    ).rows[0];
    if (!row) throw new FaucetError('that account is not yours', 403);
    return row;
  }

  private async cooldown(account: string): Promise<string | null> {
    const recent = (
      await this.db.query(
        `select created_at from faucet_drips
         where account = $1 and tx_hash is not null and created_at > now() - interval '1 day'
         order by created_at desc limit 1`,
        [account],
      )
    ).rows[0];
    if (!recent) return null;
    return new Date(recent.created_at.getTime() + DAY_MS).toISOString();
  }

  private async reserve(owner: { userId?: string; appId?: string }, account: string): Promise<string> {
    return inTx(this.db, async (tx) => {
      await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`faucet:${account}`]);
      const recent = (
        await tx.query(
          `select 1 from faucet_drips
           where account = $1 and tx_hash is not null and created_at > now() - interval '1 day' limit 1`,
          [account],
        )
      ).rowCount;
      if (recent) throw new FaucetError('this account already received test USDC in the last day', 429);
      const pending = (
        await tx.query<{ id: string; created_at: Date }>(
          `select id, created_at from faucet_drips where account = $1 and tx_hash is null`,
          [account],
        )
      ).rows[0];
      if (pending && Date.now() - pending.created_at.getTime() < PENDING_MS) {
        throw new FaucetError('a faucet payment is already on its way', 409);
      }
      if (pending) await tx.query('delete from faucet_drips where id = $1', [pending.id]);
      const row = await tx.query(
        `insert into faucet_drips (account, user_id, app_id, amount) values ($1, $2, $3, $4) returning id`,
        [account, owner.userId ?? null, owner.appId ?? null, FAUCET_AMOUNT.toString()],
      );
      return row.rows[0].id as string;
    });
  }

  private async faucetKey(): Promise<Keypair> {
    const created = await inTx(this.db, async (tx) => {
      await tx.query(`select pg_advisory_xact_lock(hashtext('usdc-faucet'))`);
      const existing = (await tx.query(`select value from server_secrets where name = 'usdc-faucet'`)).rows[0];
      if (existing) return { secret: existing.value.toString() as string, fresh: false };
      const kp = Keypair.random();
      await tx.query(`insert into server_secrets (name, value) values ('usdc-faucet', $1)`, [Buffer.from(kp.secret())]);
      return { secret: kp.secret(), fresh: true };
    });
    const kp = Keypair.fromSecret(created.secret);
    if (created.fresh) await this.friendbot(kp);
    return kp;
  }

  private async friendbot(kp: Keypair) {
    const res = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(kp.publicKey())}`);
    if (!res.ok && res.status !== 400) throw new FaucetError('the testnet faucet could not be funded just now; try again shortly', 502);
    for (let i = 0; i < 20; i++) {
      try {
        await this.horizon.loadAccount(kp.publicKey());
        return;
      } catch (err) {
        if ((err as { response?: { status?: number } }).response?.status !== 404) throw err;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    throw new FaucetError('the testnet faucet could not be funded just now; try again shortly', 502);
  }

  private async balances(publicKey: string): Promise<{ usdc: bigint; xlm: number; trusted: boolean }> {
    const acct = await this.horizon.loadAccount(publicKey);
    const line = acct.balances.find((b) => 'asset_code' in b && b.asset_code === 'USDC' && b.asset_issuer === this.usdc.getIssuer());
    const native = acct.balances.find((b) => b.asset_type === 'native');
    return {
      usdc: BigInt(Math.round(Number(line && 'balance' in line ? line.balance : '0') * 1e7)),
      xlm: Number(native && 'balance' in native ? native.balance : '0'),
      trusted: Boolean(line),
    };
  }

  private async submitClassic(kp: Keypair, ops: Parameters<TransactionBuilder['addOperation']>[0][]) {
    const acct = await this.horizon.loadAccount(kp.publicKey());
    const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: this.cfg.chain.networkPassphrase })
      .setTimeout(180);
    for (const op of ops) tx.addOperation(op);
    const built = tx.build();
    built.sign(kp);
    await this.horizon.submitTransaction(built);
  }

  private async ensureUsdc(kp: Keypair) {
    let bal: { usdc: bigint; xlm: number; trusted: boolean };
    try {
      bal = await this.balances(kp.publicKey());
    } catch (err) {
      if ((err as { response?: { status?: number } }).response?.status !== 404) throw err;
      await this.friendbot(kp);
      bal = await this.balances(kp.publicKey());
    }
    if (!bal.trusted) {
      await this.submitClassic(kp, [Operation.changeTrust({ asset: this.usdc })]);
    }
    if (bal.usdc >= FAUCET_AMOUNT) return;
    if (bal.xlm < 30) throw new FaucetError('the faucet is empty right now; try again later', 503);
    try {
      await this.buy(kp, '50');
    } catch (err) {
      if (staleSequence(err)) throw err;
      await this.buy(kp, '10');
    }
  }

  private buy(kp: Keypair, destAmount: string) {
    return this.submitClassic(kp, [
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: '800',
        destination: kp.publicKey(),
        destAsset: this.usdc,
        destAmount,
      }),
    ]);
  }

  private async transfer(kp: Keypair, to: string): Promise<string> {
    const server = rpcServer(this.cfg.chain);
    const built = new TransactionBuilder(await server.getAccount(kp.publicKey()), {
      fee: BASE_FEE,
      networkPassphrase: this.cfg.chain.networkPassphrase,
    })
      .addOperation(
        new Contract(this.cfg.chain.contracts.usdc).call(
          'transfer',
          new Address(kp.publicKey()).toScVal(),
          new Address(to).toScVal(),
          nativeToScVal(FAUCET_AMOUNT, { type: 'i128' }),
        ),
      )
      .setTimeout(180)
      .build();
    const prepared = await server.prepareTransaction(built);
    prepared.sign(kp);
    const sent = await server.sendTransaction(prepared);
    if (sent.status !== 'PENDING') throw new Error(`faucet transfer ${sent.status} ${sent.errorResult?.result.type ?? ''}`);
    const done = await server.pollTransaction(sent.hash, { attempts: 40, sleepStrategy: () => 1500 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`faucet transfer ${done.status}`);
    return sent.hash;
  }
}
