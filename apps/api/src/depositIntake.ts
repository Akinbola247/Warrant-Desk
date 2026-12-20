/**
 * Classic G deposit addresses bound to each smart account (C).
 *
 * Anyone can send public USDC to the G (Circle, LOBSTR, employers). A watcher
 * SAC-transfers that balance onto the C so it shows under Public USDC. The G
 * is an intake pipe only — spend and confidential stay on the C + passkey.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  Address, Asset, BASE_FEE, Contract, Horizon, Keypair, Operation, TransactionBuilder, nativeToScVal, rpc,
} from '@stellar/stellar-sdk';
import { horizonServer, rpcServer } from '@warrant-desk/chain';
import type { Config } from './config.js';
import type { Db } from './db.js';

export interface Logger {
  info(o: object, msg: string): void;
  warn(o: object, msg: string): void;
  error(o: object, msg: string): void;
}

const USDC_ISSUER: Record<string, string> = {
  testnet: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  production: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
};

const HORIZON: Record<string, string> = {
  testnet: 'https://horizon-testnet.stellar.org',
  production: 'https://horizon.stellar.org',
};

function envelopeKey(cfg: Config): Buffer | null {
  const seed = cfg.keys.operator?.secret() ?? cfg.keys.relayers[0]?.secret();
  if (!seed) return null;
  return createHash('sha256').update(`wd-deposit-v1:${seed}`).digest();
}

function seal(key: Buffer, secret: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(secret, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]);
}

function open(key: Buffer, blob: Buffer): string {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const enc = blob.subarray(28);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

async function until(fn: () => Promise<boolean | undefined>, ms: number) {
  const t0 = Date.now();
  for (;;) {
    if (await fn()) return;
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for transaction');
    await new Promise((r) => setTimeout(r, 1500));
  }
}

export class DepositIntake {
  private readonly horizon: Horizon.Server;
  private readonly usdc: Asset;
  private readonly key: Buffer | null;
  private tickRunning = false;
  private readonly provisioning = new Set<string>();

  constructor(
    private readonly db: Db,
    private readonly cfg: Config,
    private log?: Logger,
  ) {
    const net = cfg.chain.network;
    this.horizon = horizonServer(HORIZON[net] ?? HORIZON.testnet);
    const issuer = USDC_ISSUER[net] ?? USDC_ISSUER.testnet;
    this.usdc = new Asset('USDC', issuer);
    this.key = envelopeKey(cfg);
  }

  setLogger(log: Logger) {
    this.log = log;
  }

  get configured(): boolean {
    return Boolean(this.key) && this.cfg.keys.relayers.length > 0;
  }

  /** Creates a G with a USDC trustline for a deployed C-account, if missing. */
  async provision(account: string): Promise<string | null> {
    if (!this.key) {
      this.log?.warn({ account }, 'deposit intake skipped: no operator/relayer secret to seal keys');
      return null;
    }
    if (this.provisioning.has(account)) return null;
    const row = (await this.db.query('select deposit_g, status from accounts where address = $1', [account])).rows[0];
    if (!row || row.status !== 'deployed') return null;
    if (row.deposit_g) return row.deposit_g as string;

    this.provisioning.add(account);
    try {
      // Re-check under the in-memory lock (overlapping ticks used to mint orphan Gs).
      const again = (await this.db.query('select deposit_g from accounts where address = $1', [account])).rows[0];
      if (again?.deposit_g) return again.deposit_g as string;

      const kp = Keypair.random();
      const sponsor = this.cfg.keys.relayers[0];
      if (!sponsor) return null;

      if (this.cfg.chain.network === 'testnet') {
        const fb = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(kp.publicKey())}`);
        if (!fb.ok) throw new Error(`friendbot ${fb.status}`);
      } else {
        await this.sponsorCreate(sponsor, kp);
      }

      const acct = await this.horizon.loadAccount(kp.publicKey());
      const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: this.cfg.chain.networkPassphrase })
        .addOperation(Operation.changeTrust({ asset: this.usdc }))
        .setTimeout(180)
        .build();
      tx.sign(kp);
      await this.horizon.submitTransaction(tx);

      const sealed = seal(this.key, kp.secret());
      const saved = await this.db.query(
        `update accounts set deposit_g = $2, deposit_g_secret = $3, deposit_g_at = now()
         where address = $1 and deposit_g is null
         returning deposit_g`,
        [account, kp.publicKey(), sealed],
      );
      if (!saved.rowCount) {
        // Another worker won; leave this funded G unused.
        return (await this.db.query('select deposit_g from accounts where address = $1', [account])).rows[0]?.deposit_g ?? null;
      }
      this.log?.info({ account, deposit_g: kp.publicKey() }, 'deposit intake provisioned');
      return kp.publicKey();
    } finally {
      this.provisioning.delete(account);
    }
  }

  private async sponsorCreate(sponsor: Keypair, kp: Keypair) {
    const sponsorAcct = await this.horizon.loadAccount(sponsor.publicKey());
    const tx = new TransactionBuilder(sponsorAcct, { fee: BASE_FEE, networkPassphrase: this.cfg.chain.networkPassphrase })
      .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: kp.publicKey() }))
      .addOperation(Operation.createAccount({ destination: kp.publicKey(), startingBalance: '0' }))
      .addOperation(Operation.endSponsoringFutureReserves({ source: kp.publicKey() }))
      .setTimeout(180)
      .build();
    tx.sign(sponsor);
    tx.sign(kp);
    await this.horizon.submitTransaction(tx);
  }

  /** Provisions intake for every deployed account that still lacks one. */
  async provisionMissing(): Promise<void> {
    if (!this.configured) return;
    const rows = (
      await this.db.query(`select address from accounts where status = 'deployed' and deposit_g is null order by created_at limit 20`)
    ).rows;
    for (const { address } of rows) {
      try {
        await this.provision(address);
      } catch (err) {
        this.log?.error({ address, err: (err as Error).message }, 'deposit intake provision failed');
      }
    }
  }

  /** Moves any USDC sitting on intake Gs onto their C-accounts. */
  async forwardDue(): Promise<void> {
    if (!this.key) return;
    const rows = (
      await this.db.query(
        `select address, deposit_g, deposit_g_secret from accounts
         where status = 'deployed' and deposit_g is not null and deposit_g_secret is not null`,
      )
    ).rows;
    for (const row of rows) {
      try {
        await this.forwardOne(row.address as string, row.deposit_g as string, row.deposit_g_secret as Buffer);
      } catch (err) {
        this.log?.error({ account: row.address, err: (err as Error).message }, 'deposit forward failed');
      }
    }
  }

  private async forwardOne(account: string, depositG: string, sealed: Buffer) {
    const key = this.key!;
    let bal = '0';
    try {
      const acct = await this.horizon.loadAccount(depositG);
      const line = acct.balances.find(
        (b) => 'asset_code' in b && b.asset_code === 'USDC' && b.asset_issuer === this.usdc.getIssuer(),
      );
      bal = line && 'balance' in line ? line.balance : '0';
    } catch (err) {
      if ((err as { response?: { status?: number } }).response?.status === 404) return;
      throw err;
    }
    const amount = BigInt(Math.round(Number(bal) * 1e7));
    if (amount <= 0n) return;

    const kp = Keypair.fromSecret(open(key, sealed));
    const server = rpcServer(this.cfg.chain);
    const source = await server.getAccount(kp.publicKey());
    const built = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: this.cfg.chain.networkPassphrase })
      .addOperation(
        new Contract(this.cfg.chain.contracts.usdc).call(
          'transfer',
          new Address(kp.publicKey()).toScVal(),
          new Address(account).toScVal(),
          nativeToScVal(amount, { type: 'i128' }),
        ),
      )
      .setTimeout(180)
      .build();
    const prepared = await server.prepareTransaction(built);
    prepared.sign(kp);
    const sent = await server.sendTransaction(prepared);
    const hash = sent.hash;
    await this.db.query(
      `insert into deposit_events (account, deposit_g, amount, forward_tx, status) values ($1,$2,$3,$4,'detected')`,
      [account, depositG, bal, hash],
    );
    try {
      await until(async () => {
        const st = await server.getTransaction(hash);
        if (st.status === rpc.Api.GetTransactionStatus.SUCCESS) return true;
        if (st.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`forward failed ${hash}`);
        return undefined;
      }, 90_000);
      await this.db.query(
        `update deposit_events set status = 'forwarded', forwarded_at = now() where forward_tx = $1`,
        [hash],
      );
      this.log?.info({ account, deposit_g: depositG, amount: bal, hash }, 'deposit forwarded to smart account');
    } catch (err) {
      await this.db.query(`update deposit_events set status = 'failed', error = $2 where forward_tx = $1`, [
        hash,
        (err as Error).message,
      ]);
      throw err;
    }
  }

  start(intervalMs = 20_000) {
    if (!this.configured) {
      this.log?.warn({}, 'deposit intake disabled: need OPERATOR_SECRET or RELAYER_SECRETS');
      return;
    }
    const tick = async () => {
      if (this.tickRunning) return;
      this.tickRunning = true;
      try {
        await this.provisionMissing();
        await this.forwardDue();
      } catch (err) {
        this.log?.error({ err }, 'deposit intake pass failed');
      } finally {
        this.tickRunning = false;
      }
    };
    void tick();
    setInterval(() => void tick(), intervalMs);
  }
}
