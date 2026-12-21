/**
 * The developer platform: apps, their keys and team, and the passkey
 * accounts people make through them.
 *
 * A product (an "app") puts private USDC payments in its own pages with a
 * publishable key, and reads what happened from its server with a secret key.
 * People's passkeys are made on the product's own site; each passkey controls
 * an ordinary Warrant Desk account, under the same token, policy, deny list
 * and warrant rules as everyone else's. Warrant Desk pays the network fees.
 * Neither the product nor Warrant Desk ever holds a person's keys.
 */
import { createHash, randomBytes } from 'node:crypto';
import { Address, xdr } from '@stellar/stellar-sdk';
import { accountAddress, passkeyKeyData, read } from '@warrant-desk/chain';
import type { Config } from './config.js';
import { type Db, inTx } from './db.js';
import type { Logger } from './accounts.js';
import type { AppRelay, Call, Relayer } from './relayer.js';

export class DevError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type AppRole = 'owner' | 'admin' | 'viewer';
export type KeyKind = 'publishable' | 'secret';

/** The token functions an app's pages may have paid for, each acting for the account named first. */
export const APP_TOKEN_CALLS = ['register', 'deposit', 'merge', 'withdraw', 'confidential_transfer'] as const;

/** New accounts one app may create in a day. */
export const APP_DAILY_ACCOUNTS = 500;

const MAX_ORIGINS = 20;

export const hashKey = (token: string) => createHash('sha256').update(token).digest();

/** `test` on Stellar's test network, where the money is not real; `live` elsewhere. */
export const keyMode = (cfg: Config) => (cfg.chain.network === 'testnet' ? 'test' : 'live');

export function newKey(cfg: Config, kind: KeyKind): { token: string; hint: string } {
  const prefix = `${kind === 'publishable' ? 'pk' : 'sk'}_${keyMode(cfg)}_`;
  const token = prefix + randomBytes(kind === 'publishable' ? 18 : 24).toString('base64url');
  return { token, hint: `${prefix}…${token.slice(-4)}` };
}

/** The salt an app's accounts are deployed under: its own, so its addresses are its own. */
export const appSalt = (appId: string) => new Uint8Array(createHash('sha256').update(`app:${appId}`).digest());

/**
 * A web origin a publishable key may be used from: https, or http on this
 * machine for development. Returned in its canonical form.
 */
export function cleanOrigin(input: string): string {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    throw new DevError(400, `"${input}" is not a web address`);
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new DevError(400, `"${input}" must start with https:// (http:// only for localhost)`);
  }
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || u.username || u.password) {
    throw new DevError(400, `"${input}" should be only the scheme, host and port, like https://app.example.com`);
  }
  return u.origin;
}

export function cleanOrigins(list: string[]): string[] {
  const out = [...new Set(list.filter((o) => o.trim()).map(cleanOrigin))];
  if (out.length > MAX_ORIGINS) throw new DevError(400, `at most ${MAX_ORIGINS} web addresses`);
  return out;
}

export interface AppRow {
  id: string;
  name: string;
  allowed_origins: string[];
  status: 'active' | 'suspended' | 'closed';
  status_reason: string | null;
  created_at: Date;
}

export interface KeyedApp extends AppRow {
  keyId: string;
}

const ROLE_RANK: Record<AppRole, number> = { viewer: 0, admin: 1, owner: 2 };

export class DevApps {
  private readonly touched = new Map<string, number>();

  constructor(
    private readonly db: Db,
    private readonly cfg: Config,
  ) {}

  // ------------------------------------------------------------ team access

  /** The person's role in the app, if they are at least `need`. */
  async role(userId: string, appId: string, need: AppRole = 'viewer'): Promise<AppRole> {
    const r = (await this.db.query('select role from dev_app_members where app_id = $1 and user_id = $2', [appId, userId])).rows[0];
    if (!r) throw new DevError(404, 'there is no such app, or you are not on its team');
    if (ROLE_RANK[r.role as AppRole] < ROLE_RANK[need]) {
      throw new DevError(403, need === 'owner' ? 'only the app’s owner can do this' : 'your role on this app does not allow this');
    }
    return r.role;
  }

  private async open(appId: string): Promise<AppRow> {
    const app = (await this.db.query('select * from dev_apps where id = $1', [appId])).rows[0] as AppRow | undefined;
    if (!app) throw new DevError(404, 'there is no such app');
    if (app.status === 'closed') throw new DevError(409, 'this app is closed');
    return app;
  }

  async list(userId: string) {
    return (
      await this.db.query(
        `select a.id, a.name, a.status, a.status_reason, a.created_at, m.role,
                (select count(*)::int from dev_app_accounts x where x.app_id = a.id) as accounts
         from dev_apps a join dev_app_members m on m.app_id = a.id and m.user_id = $1
         order by a.status = 'closed', a.created_at desc`,
        [userId],
      )
    ).rows;
  }

  /** A new app, with a publishable key and a secret key. The secret is returned only here. */
  async create(userId: string, input: { name: string; allowedOrigins: string[] }) {
    const origins = cleanOrigins(input.allowedOrigins);
    const owned = (await this.db.query(`select count(*)::int as n from dev_app_members m join dev_apps a on a.id = m.app_id where m.user_id = $1 and m.role = 'owner' and a.status <> 'closed'`, [userId])).rows[0].n;
    if (owned >= 10) throw new DevError(409, 'you own 10 open apps already; close one first');
    return inTx(this.db, async (tx) => {
      const app = (
        await tx.query('insert into dev_apps (name, created_by, allowed_origins) values ($1,$2,$3) returning *', [input.name, userId, origins])
      ).rows[0] as AppRow;
      await tx.query(`insert into dev_app_members (app_id, user_id, role, added_by) values ($1,$2,'owner',$2)`, [app.id, userId]);
      const pk = newKey(this.cfg, 'publishable');
      const sk = newKey(this.cfg, 'secret');
      await tx.query(`insert into dev_api_keys (app_id, kind, token, hint, label, created_by) values ($1,'publishable',$2,$3,'Default',$4)`, [app.id, pk.token, pk.hint, userId]);
      await tx.query(`insert into dev_api_keys (app_id, kind, token_hash, hint, label, created_by) values ($1,'secret',$2,$3,'Default',$4)`, [app.id, hashKey(sk.token), sk.hint, userId]);
      return { app, publishableKey: pk.token, secretKey: sk.token };
    });
  }

  async detail(userId: string, appId: string) {
    const role = await this.role(userId, appId);
    const app = (await this.db.query('select * from dev_apps where id = $1', [appId])).rows[0] as AppRow;
    const keys = (
      await this.db.query(
        `select id, kind, hint, label, created_at, last_used_at, revoked_at,
                case when kind = 'publishable' then token end as token
         from dev_api_keys where app_id = $1 order by revoked_at is not null, kind, created_at desc`,
        [appId],
      )
    ).rows;
    const stats = (
      await this.db.query(
        `select
           (select count(*)::int from dev_app_accounts where app_id = $1) as accounts,
           (select count(*)::int from dev_app_accounts where app_id = $1 and status = 'deployed') as ready,
           (select count(*)::int from relayed_transactions where app_id = $1 and status = 'success' and created_at > now() - interval '30 days') as transactions,
           (select coalesce(sum(fee_charged), 0)::bigint from relayed_transactions where app_id = $1 and created_at > now() - interval '30 days') as fees,
           (select count(*)::int from dev_webhook_endpoints where app_id = $1 and enabled) as endpoints,
           (select count(*)::int from dev_webhook_deliveries d join dev_webhook_endpoints w on w.id = d.endpoint_id
              where w.app_id = $1 and d.status = 'failed' and d.created_at > now() - interval '7 days') as failed_deliveries`,
        [appId],
      )
    ).rows[0];
    return { app, role, keys, stats: { ...stats, fees: String(stats.fees) } };
  }

  async update(userId: string, appId: string, input: { name?: string; allowedOrigins?: string[] }) {
    await this.role(userId, appId, 'admin');
    await this.open(appId);
    const origins = input.allowedOrigins ? cleanOrigins(input.allowedOrigins) : undefined;
    await this.db.query(
      `update dev_apps set name = coalesce($2, name), allowed_origins = coalesce($3, allowed_origins), updated_at = now() where id = $1`,
      [appId, input.name ?? null, origins ?? null],
    );
  }

  /** Closes the app for good: its keys stop working. People keep their accounts and money. */
  async close(userId: string, appId: string) {
    await this.role(userId, appId, 'owner');
    await this.open(appId);
    await inTx(this.db, async (tx) => {
      await tx.query(`update dev_apps set status = 'closed', updated_at = now() where id = $1`, [appId]);
      await tx.query('update dev_api_keys set revoked_at = now() where app_id = $1 and revoked_at is null', [appId]);
      await tx.query('update dev_webhook_endpoints set enabled = false, updated_at = now() where app_id = $1', [appId]);
    });
  }

  // ------------------------------------------------------------ keys

  async createKey(userId: string, appId: string, kind: KeyKind, label?: string) {
    await this.role(userId, appId, 'admin');
    await this.open(appId);
    const live = (await this.db.query('select count(*)::int as n from dev_api_keys where app_id = $1 and kind = $2 and revoked_at is null', [appId, kind])).rows[0].n;
    if (live >= 5) throw new DevError(409, `this app has 5 ${kind} keys in use; revoke one first`);
    const k = newKey(this.cfg, kind);
    const row = (
      await this.db.query(
        `insert into dev_api_keys (app_id, kind, token, token_hash, hint, label, created_by) values ($1,$2,$3,$4,$5,$6,$7)
         returning id, kind, hint, label, created_at`,
        [appId, kind, kind === 'publishable' ? k.token : null, kind === 'secret' ? hashKey(k.token) : null, k.hint, label ?? null, userId],
      )
    ).rows[0];
    return { ...row, token: k.token };
  }

  async revokeKey(userId: string, appId: string, keyId: string) {
    await this.role(userId, appId, 'admin');
    const r = await this.db.query('update dev_api_keys set revoked_at = now() where id = $1 and app_id = $2 and revoked_at is null returning kind, hint', [keyId, appId]);
    if (!r.rowCount) throw new DevError(404, 'no such key in use');
    return r.rows[0] as { kind: KeyKind; hint: string };
  }

  /** A new key in place of an old one, in one step: the old one stops working at once. */
  async rollKey(userId: string, appId: string, keyId: string) {
    await this.role(userId, appId, 'admin');
    await this.open(appId);
    return inTx(this.db, async (tx) => {
      const old = (await tx.query('update dev_api_keys set revoked_at = now() where id = $1 and app_id = $2 and revoked_at is null returning kind, label', [keyId, appId])).rows[0];
      if (!old) throw new DevError(404, 'no such key in use');
      const k = newKey(this.cfg, old.kind);
      const row = (
        await tx.query(
          `insert into dev_api_keys (app_id, kind, token, token_hash, hint, label, created_by) values ($1,$2,$3,$4,$5,$6,$7)
           returning id, kind, hint, label, created_at`,
          [appId, old.kind, old.kind === 'publishable' ? k.token : null, old.kind === 'secret' ? hashKey(k.token) : null, k.hint, old.label, userId],
        )
      ).rows[0];
      return { ...row, token: k.token };
    });
  }

  /** The app a key belongs to, if the key and the app are both in use. */
  async byKey(token: string | undefined, kind: KeyKind): Promise<KeyedApp> {
    const prefix = kind === 'publishable' ? 'pk_' : 'sk_';
    if (!token || !token.startsWith(prefix)) {
      throw new DevError(401, kind === 'publishable' ? 'send your publishable key (pk_…)' : 'send your secret key (sk_…) as a Bearer token');
    }
    const mode = token.split('_')[1];
    if (mode !== keyMode(this.cfg)) throw new DevError(401, `this server takes ${keyMode(this.cfg)} keys; that key is a ${mode} key`);
    const row = (
      await this.db.query(
        `select a.*, k.id as key_id from dev_api_keys k join dev_apps a on a.id = k.app_id
         where ${kind === 'publishable' ? 'k.token = $1' : 'k.token_hash = $1'} and k.kind = $2 and k.revoked_at is null`,
        [kind === 'publishable' ? token : hashKey(token), kind],
      )
    ).rows[0];
    if (!row) throw new DevError(401, 'this key is not valid, or it was revoked');
    if (row.status === 'suspended') throw new DevError(403, `this app is suspended by Warrant Desk${row.status_reason ? `: ${row.status_reason}` : ''}`);
    if (row.status === 'closed') throw new DevError(401, 'this app is closed');
    const last = this.touched.get(row.key_id) ?? 0;
    if (Date.now() - last > 60_000) {
      this.touched.set(row.key_id, Date.now());
      void this.db.query('update dev_api_keys set last_used_at = now() where id = $1', [row.key_id]).catch(() => undefined);
    }
    const { key_id, ...app } = row;
    return { ...(app as AppRow), keyId: key_id };
  }

  // ------------------------------------------------------------ team

  async members(userId: string, appId: string) {
    await this.role(userId, appId);
    return (
      await this.db.query(
        `select m.user_id, u.name, u.email, m.role, m.added_at from dev_app_members m join users u on u.id = m.user_id
         where m.app_id = $1 order by m.role = 'owner' desc, m.added_at`,
        [appId],
      )
    ).rows;
  }

  /** Adds someone who already has a Warrant Desk account. */
  async addMember(userId: string, appId: string, email: string, role: Exclude<AppRole, 'owner'>) {
    await this.role(userId, appId, 'owner');
    await this.open(appId);
    const u = (await this.db.query('select id, name from users where lower(email) = lower($1)', [email])).rows[0];
    if (!u) throw new DevError(404, 'nobody has a Warrant Desk account with that email yet. Ask them to create one, then add them');
    const r = await this.db.query(
      `insert into dev_app_members (app_id, user_id, role, added_by) values ($1,$2,$3,$4)
       on conflict (app_id, user_id) do nothing`,
      [appId, u.id, role, userId],
    );
    if (!r.rowCount) throw new DevError(409, `${u.name} is already on this app’s team`);
    return { userId: u.id as string, name: u.name as string };
  }

  async setRole(userId: string, appId: string, memberId: string, role: Exclude<AppRole, 'owner'>) {
    await this.role(userId, appId, 'owner');
    const r = await this.db.query(`update dev_app_members set role = $3 where app_id = $1 and user_id = $2 and role <> 'owner'`, [appId, memberId, role]);
    if (!r.rowCount) throw new DevError(404, 'that person is not on the team, or is its owner');
  }

  async removeMember(userId: string, appId: string, memberId: string) {
    if (memberId !== userId) await this.role(userId, appId, 'owner');
    const r = await this.db.query(`delete from dev_app_members where app_id = $1 and user_id = $2 and role <> 'owner'`, [appId, memberId]);
    if (!r.rowCount) throw new DevError(404, 'that person is not on the team, or is its owner');
  }

  // ------------------------------------------------------------ accounts and usage

  async accounts(appId: string, q: { after?: string; limit: number; search?: string }) {
    const r = await this.db.query(
      `select address, reference, status, deploy_tx, deployed_at, last_error, created_at,
              exists (select 1 from event_accounts ea join events e on e.id = ea.event_id
                      where ea.account = x.address and e.name = 'register') as payments_enabled
       from dev_app_accounts x
       where app_id = $1 and ($2::timestamptz is null or created_at < $2)
         and ($4::text is null or address ilike '%' || $4 || '%' or reference ilike '%' || $4 || '%')
       order by created_at desc limit $3`,
      [appId, q.after ?? null, q.limit, q.search?.trim() || null],
    );
    return r.rows;
  }

  async account(appId: string, address: string) {
    const r = (await this.db.query('select address, reference, status, deploy_tx, deployed_at, last_error, created_at from dev_app_accounts where app_id = $1 and address = $2', [appId, address])).rows[0];
    if (!r) throw new DevError(404, 'no account with that address was made through this app');
    return r;
  }

  async setReference(appId: string, address: string, reference: string | null) {
    const r = await this.db.query('update dev_app_accounts set reference = $3 where app_id = $1 and address = $2', [appId, address, reference]);
    if (!r.rowCount) throw new DevError(404, 'no account with that address was made through this app');
  }

  /** Transactions paid for the app, by day and by kind, over 30 days. */
  async usage(appId: string) {
    const days = (
      await this.db.query(
        `select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day, count(*) filter (where status = 'success')::int as ok,
                count(*) filter (where status <> 'success')::int as failed, coalesce(sum(fee_charged), 0)::bigint as fees
         from relayed_transactions where app_id = $1 and created_at > now() - interval '30 days'
         group by 1 order by 1`,
        [appId],
      )
    ).rows.map((r) => ({ ...r, fees: String(r.fees) }));
    const kinds = (
      await this.db.query(
        `select fn, count(*)::int as n from relayed_transactions where app_id = $1 and status = 'success' and created_at > now() - interval '30 days'
         group by fn order by n desc`,
        [appId],
      )
    ).rows;
    return { days, kinds };
  }

  // ------------------------------------------------------------ Warrant Desk staff

  async all() {
    return (
      await this.db.query(
        `select a.id, a.name, a.status, a.status_reason, a.created_at, a.allowed_origins,
                u.name as owner_name, u.email as owner_email,
                (select count(*)::int from dev_app_accounts x where x.app_id = a.id) as accounts,
                (select count(*)::int from relayed_transactions t where t.app_id = a.id and t.created_at > now() - interval '30 days') as transactions
         from dev_apps a
         left join dev_app_members m on m.app_id = a.id and m.role = 'owner'
         left join users u on u.id = m.user_id
         order by a.created_at desc`,
      )
    ).rows;
  }

  async setStatus(appId: string, status: 'active' | 'suspended', reason: string | null) {
    const r = await this.db.query(
      `update dev_apps set status = $2, status_reason = $3, updated_at = now() where id = $1 and status <> 'closed' returning name`,
      [appId, status, status === 'suspended' ? reason : null],
    );
    if (!r.rowCount) throw new DevError(404, 'no such open app');
    return r.rows[0].name as string;
  }
}

/**
 * The calls an app's pages may have paid for: the token's payment functions,
 * acting for an account made through that app and live on-chain.
 */
export function appRelay(db: Db, cfg: Config, appId: string): AppRelay {
  return {
    id: appId,
    allows: async (call: Call) => {
      if (call.contract !== cfg.chain.contracts.token || !(APP_TOKEN_CALLS as readonly string[]).includes(call.fn)) return false;
      let actor: string;
      try {
        actor = Address.fromScVal(xdr.ScVal.fromXDR(call.args[0], 'base64')).toString();
      } catch {
        return false;
      }
      const r = await db.query(`select 1 from dev_app_accounts where address = $1 and app_id = $2 and status = 'deployed'`, [actor, appId]);
      return Boolean(r.rowCount);
    },
  };
}

/** Emits an app event; set by the events module so accounts can announce themselves. */
export type Emit = (appId: string, type: string, account: string | null, data: Record<string, unknown>, source: string) => Promise<void>;

/** Passkey accounts made through apps: recorded at once, deployed by the relayer. */
export class DevAccounts {
  private static readonly deploying = new Map<string, Promise<void>>();

  constructor(
    private readonly db: Db,
    private readonly cfg: Config,
    private readonly relayer: Relayer,
    private readonly emit: Emit,
    private readonly log?: Logger,
  ) {}

  /** Records the account for a passkey; idempotent. Returns its address. */
  async provision(appId: string, publicKey: Uint8Array, credentialId: Uint8Array): Promise<{ address: string; status: string; created: boolean }> {
    if (publicKey.length !== 65 || publicKey[0] !== 0x04) throw new DevError(400, 'publicKey must be the 65-byte uncompressed P-256 key');
    if (credentialId.length < 16 || credentialId.length > 191) throw new DevError(400, 'credentialId must be 16 to 191 bytes');
    const keyData = passkeyKeyData(publicKey, credentialId);
    const salt = appSalt(appId);
    const address = accountAddress(this.cfg.chain.contracts.accountFactory, this.cfg.chain.networkPassphrase, salt, keyData);
    const known = (await this.db.query('select app_id, status from dev_app_accounts where address = $1', [address])).rows[0];
    if (known) {
      if (known.app_id !== appId) throw new DevError(409, 'this passkey already has an account in another app');
      return { address, status: known.status, created: false };
    }
    const today = (await this.db.query(`select count(*)::int as n from dev_app_accounts where app_id = $1 and created_at > now() - interval '1 day'`, [appId])).rows[0].n;
    if (today >= APP_DAILY_ACCOUNTS) throw new DevError(429, `this app has created ${APP_DAILY_ACCOUNTS} accounts today; try again tomorrow`);
    const credential = Buffer.from(credentialId).toString('base64url');
    const r = await this.db.query(
      `insert into dev_app_accounts (address, app_id, key_data, salt, credential_id) values ($1,$2,$3,$4,$5) on conflict (address) do nothing`,
      [address, appId, Buffer.from(keyData), Buffer.from(salt), credential],
    );
    if (r.rowCount) await this.emit(appId, 'account.created', address, { address }, `api:created:${address}`);
    return { address, status: 'pending', created: Boolean(r.rowCount) };
  }

  /** The account a passkey controls in this app, for signing back in. */
  async byCredential(appId: string, credentialId: string) {
    const r = (
      await this.db.query('select address, key_data, status from dev_app_accounts where app_id = $1 and credential_id = $2', [appId, credentialId])
    ).rows[0];
    if (!r) throw new DevError(404, 'this passkey has no account in this app');
    return { address: r.address as string, keyData: Buffer.from(r.key_data).toString('base64url'), status: r.status as string };
  }

  async status(appId: string, address: string) {
    const r = (await this.db.query('select address, status, last_error, deploy_tx, key_data, credential_id from dev_app_accounts where app_id = $1 and address = $2', [appId, address])).rows[0];
    if (!r) throw new DevError(404, 'no account with that address was made through this app');
    return {
      address: r.address as string,
      status: r.status as string,
      keyData: Buffer.from(r.key_data).toString('base64url'),
      credentialId: r.credential_id as string,
      deployTx: r.deploy_tx as string | null,
      error: r.status === 'pending' ? (r.last_error as string | null) : null,
    };
  }

  private async isDeployed(address: string): Promise<boolean> {
    try {
      await read(this.cfg.chain, address, 'get_context_rules_count');
      return true;
    } catch {
      return false;
    }
  }

  deploy(address: string): Promise<void> {
    let running = DevAccounts.deploying.get(address);
    if (!running) {
      running = this.deployOnce(address).finally(() => DevAccounts.deploying.delete(address));
      DevAccounts.deploying.set(address, running);
    }
    return running;
  }

  private async deployOnce(address: string): Promise<void> {
    const a = (await this.db.query('select * from dev_app_accounts where address = $1', [address])).rows[0];
    if (!a || a.status === 'deployed') return;
    let tx: string | null = null;
    if (!(await this.isDeployed(address))) {
      const factory = this.cfg.chain.contracts.accountFactory;
      const call: Call = {
        contract: factory,
        fn: 'create',
        args: [xdr.ScVal.scvBytes(a.salt).toXDR('base64'), xdr.ScVal.scvBytes(a.key_data).toXDR('base64')],
      };
      try {
        const r = await this.relayer.submit(call, [], null, { id: a.app_id, allows: async (c) => c.contract === factory && c.fn === 'create' });
        const created = Address.fromScVal(xdr.ScVal.fromXDR(r.returnValue!, 'base64')).toString();
        if (created !== address) throw new Error(`factory deployed ${created}, expected ${address}`);
        tx = r.hash;
      } catch (err) {
        if (!(await this.isDeployed(address))) throw err;
      }
    }
    const done = await this.db.query(
      `update dev_app_accounts set status = 'deployed', deploy_tx = coalesce($2, deploy_tx), deployed_at = now(), last_error = null
       where address = $1 and status <> 'deployed'`,
      [address, tx],
    );
    if (done.rowCount) {
      this.log?.info({ address, tx, app: a.app_id }, 'app account deployed');
      await this.emit(a.app_id, 'account.ready', address, { address, tx }, `api:ready:${address}`);
    }
  }

  /** Deploys every pending account; failures are kept for the next pass. */
  async deployPending(): Promise<void> {
    const pending = (await this.db.query(`select address from dev_app_accounts where status = 'pending' order by created_at limit 20`)).rows;
    for (const { address } of pending) {
      try {
        await this.deploy(address);
      } catch (err) {
        await this.db.query('update dev_app_accounts set last_error = $2 where address = $1', [address, (err as Error).message]);
        this.log?.error({ address, err: (err as Error).message }, 'app account deployment failed');
      }
    }
  }
}

export const randomSecret = (prefix: string) => `${prefix}${randomBytes(32).toString('base64url')}`;
