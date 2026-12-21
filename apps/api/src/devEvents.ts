/**
 * What happened to an app's accounts, as events and signed webhooks.
 *
 * Events come from two places: the API itself (an account was created, or
 * is ready on-chain) and the event archive, which is read after a saved
 * cursor and turned into the app's terms: a payment arrived, a warrant was
 * filed about an account, an account was blocked. Payment amounts are
 * encrypted on-chain, so a payment event never carries one; the product reads
 * it in the person's browser with the SDK.
 *
 * Each event is offered to the app's webhook endpoints. A delivery is a POST
 * signed with the endpoint's secret, retried with growing pauses until the
 * endpoint answers 2xx or eight attempts have failed.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { DevError, randomSecret } from './developers.js';
import type { Logger } from './accounts.js';

/** Every event type, with what it means. The docs and the console read this list. */
export const EVENT_TYPES: Record<string, string> = {
  'account.created': 'A passkey account was made through your app. It is being created on Stellar.',
  'account.ready': 'The account exists on Stellar and can turn on private payments.',
  'payments.enabled': 'The account turned on private payments: it can now be paid privately.',
  'deposit.completed': 'Public USDC moved into the account’s private balance. The amount is public.',
  'payment.sent': 'The account sent a private payment. The amount is private.',
  'payment.received': 'The account received a private payment. The amount is private.',
  'withdrawal.completed': 'USDC left the private balance for a public account. The amount is public.',
  'account.verified': 'The account’s identity verification was recorded on-chain.',
  'account.verification_revoked': 'The account’s verification was removed.',
  'account.blocked': 'Warrant Desk’s compliance desk put the account on the public deny list.',
  'account.unblocked': 'The account was taken off the deny list.',
  'warrant.filed': 'An authority filed a warrant to see this account’s transactions for a period.',
  'warrant.revealed': 'A warrant about this account, filed with delayed notice, can now be shown to the holder.',
  'warrant.approved': 'Two custodians approved a warrant about this account.',
  'warrant.rejected': 'The custodians refused a warrant about this account.',
  'warrant.disclosed': 'The approved warrant was carried out: the authority received the records for that period.',
  ping: 'A test delivery sent from the console.',
};

/** The events a holder must be told about: the product shows them to the person. */
export const NOTICE_TYPES = [
  'warrant.filed', 'warrant.revealed', 'warrant.approved', 'warrant.rejected', 'warrant.disclosed', 'account.blocked', 'account.unblocked',
];

const AUTHORITY_KIND: Record<string, string> = { '0': 'tax_authority', '1': 'financial_regulator', '2': 'court', '3': 'law_enforcement' };

const ADDRESS = /^[GC][A-Z2-7]{55}$/;
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 5 * 3_600_000, 10 * 3_600_000, 24 * 3_600_000];
const MAX_ATTEMPTS = BACKOFF_MS.length + 1;
const TIMEOUT_MS = 10_000;

export interface ArchivedRow {
  id: string;
  contract_id: string;
  name: string;
  ledger: number;
  tx_hash: string;
  closed_at: Date | string;
  data: { topics: unknown[]; data: Record<string, unknown> | unknown };
}

export interface Derived {
  type: string;
  account: string;
  data: Record<string, unknown>;
}

const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v));
const addr = (v: unknown) => (typeof v === 'string' && ADDRESS.test(v) ? v : undefined);

/**
 * The app events one archived chain event stands for, before filtering to
 * an app's accounts. `subject` is the account a warrant names, for warrant
 * events that carry only the warrant's number.
 */
export function derive(row: ArchivedRow, contracts: { token: string; policy: string; registry: string }, subject?: string): Derived[] {
  const t = row.data.topics ?? [];
  const d = (row.data.data ?? {}) as Record<string, unknown>;
  const at = { ledger: row.ledger, tx: row.tx_hash, at: new Date(row.closed_at).toISOString() };
  const one = (type: string, account: unknown, data: Record<string, unknown> = {}): Derived[] => {
    const a = addr(account);
    return a ? [{ type, account: a, data: { account: a, ...data, ...at } }] : [];
  };
  if (row.contract_id === contracts.token) {
    switch (row.name) {
      case 'register':
        return one('payments.enabled', t[0]);
      case 'deposit':
        return one('deposit.completed', t[1], { amount: str(d.amount), from: addr(t[0]) ?? null });
      case 'withdraw':
        return one('withdrawal.completed', t[0], { amount: str(d.amount), to: addr(t[1]) ?? null });
      case 'transfer':
        return [...one('payment.sent', t[0], { to: addr(t[1]) ?? null }), ...one('payment.received', t[1], { from: addr(t[0]) ?? null })];
      default:
        return [];
    }
  }
  if (row.contract_id === contracts.policy) {
    switch (row.name) {
      case 'account_denied':
        return one('account.blocked', t[0] ?? d.account, { reason: str(d.reason) ?? '' });
      case 'account_undenied':
        return one('account.unblocked', t[0] ?? d.account, { reason: str(d.reason) ?? '' });
      case 'account_verified':
        return one('account.verified', t[0], { country: str(d.country) ?? null });
      case 'verification_revoked':
        return one('account.verification_revoked', t[0], { reason: str(d.reason) ?? '' });
      default:
        return [];
    }
  }
  if (row.contract_id === contracts.registry) {
    const warrant = str(t[0]);
    switch (row.name) {
      case 'warrant_filed': {
        const s = t[1] as unknown[] | undefined;
        if (!Array.isArray(s) || s[0] !== 'Named') return [];
        return one('warrant.filed', s[1], {
          warrant,
          authority: addr(d.requester) ?? null,
          authorityKind: AUTHORITY_KIND[str(d.kind) ?? ''] ?? null,
          from: str(d.from) ? new Date(Number(d.from) * 1000).toISOString() : null,
          to: str(d.to) ? new Date(Number(d.to) * 1000).toISOString() : null,
        });
      }
      case 'subject_revealed':
        return one('warrant.revealed', t[1], { warrant });
      case 'warrant_approved':
      case 'warrant_rejected':
      case 'warrant_disclosed':
        return one(`warrant.${row.name.slice('warrant_'.length)}`, subject, { warrant });
      default:
        return [];
    }
  }
  return [];
}

/** The `WD-Signature` header for a body: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`. */
export function signature(secret: string, body: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

/** Checks a delivery the way an app's server should. Exported for tests and the server SDK's twin. */
export function verifySignature(secret: string, body: string, header: string, toleranceS = 300, now = Date.now()): boolean {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1 || Math.abs(now / 1000 - t) > toleranceS) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(`${t}.${body}`).digest('hex'));
  const got = Buffer.from(parts.v1);
  return want.length === got.length && timingSafeEqual(want, got);
}

function privateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateAddress(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
}

export interface Endpoint {
  id: string;
  app_id: string;
  url: string;
  description: string | null;
  events: string[];
  secret: string;
  enabled: boolean;
}

export class DevEvents {
  private stopped = false;

  constructor(
    private readonly db: Db,
    private readonly cfg: Config,
    private readonly log?: Logger,
    private readonly send: typeof fetch = (...a) => fetch(...a),
  ) {}

  /** A server on this machine may post to this machine; a public server only to public addresses. */
  private get local() {
    return /^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(this.cfg.origin);
  }

  /** Refuses URLs a public server must not post to: plain http, and private or internal addresses. */
  async checkUrl(input: string): Promise<string> {
    let u: URL;
    try {
      u = new URL(input);
    } catch {
      throw new DevError(400, 'that is not a web address');
    }
    if (u.username || u.password) throw new DevError(400, 'put no user name or password in the address');
    if (this.local) {
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new DevError(400, 'the address must start with https:// or http://');
      return u.toString();
    }
    if (u.protocol !== 'https:') throw new DevError(400, 'the address must start with https://');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const ips = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (!ips.length) throw new DevError(400, `${u.hostname} could not be found`);
    if (ips.some(privateAddress)) throw new DevError(400, 'that address is on a private network; use a public https:// address');
    return u.toString();
  }

  // ------------------------------------------------------------ events

  /** Records an event and queues it for the app's endpoints. Recording the same thing twice does nothing. */
  emit = async (appId: string, type: string, account: string | null, data: Record<string, unknown>, source: string): Promise<void> => {
    const r = await this.db.query(
      `insert into dev_events (app_id, type, account, data, source) values ($1,$2,$3,$4,$5)
       on conflict (app_id, source, type, account) do nothing returning id`,
      [appId, type, account, JSON.stringify(data), source],
    );
    if (!r.rowCount) return;
    await this.db.query(
      `insert into dev_webhook_deliveries (endpoint_id, event_id)
       select w.id, $2 from dev_webhook_endpoints w
       where w.app_id = $1 and w.enabled and (cardinality(w.events) = 0 or $3 = any(w.events))
       on conflict do nothing`,
      [appId, r.rows[0].id, type],
    );
  };

  private async subjectOf(warrant: string): Promise<string | undefined> {
    const r = (
      await this.db.query(
        `select coalesce(
           (select data->'topics'->1->>1 from events where contract_id = $1 and name = 'warrant_filed'
              and data->'topics'->>0 = $2 and data->'topics'->1->>0 = 'Named' limit 1),
           (select data->'topics'->>1 from events where contract_id = $1 and name = 'subject_revealed'
              and data->'topics'->>0 = $2 limit 1)) as subject`,
        [this.cfg.chain.contracts.registry, warrant],
      )
    ).rows[0];
    return r?.subject ?? undefined;
  }

  /** Reads archived events after the cursor and records those about apps' accounts. Returns how many were read. */
  async pump(batch = 500): Promise<number> {
    let cursor = (await this.db.query('select last_event from dev_event_cursor')).rows[0]?.last_event as string | undefined;
    if (cursor === undefined) {
      // Apps' accounts are all newer than anything archived before this ran.
      const max = (await this.db.query('select coalesce(max(id), \'\') as id from events')).rows[0].id as string;
      await this.db.query('insert into dev_event_cursor (last_event) values ($1) on conflict (id) do nothing', [max]);
      return 0;
    }
    const rows = (
      await this.db.query(
        `select id, contract_id, name, ledger, tx_hash, closed_at, data from events where id > $1 order by id limit $2`,
        [cursor, batch],
      )
    ).rows as ArchivedRow[];
    if (!rows.length) return 0;
    const { token, policy, registry } = this.cfg.chain.contracts;
    for (const row of rows) {
      const needsSubject = row.contract_id === registry && ['warrant_approved', 'warrant_rejected', 'warrant_disclosed'].includes(row.name);
      const subject = needsSubject ? await this.subjectOf(String(row.data.topics?.[0])) : undefined;
      const derived = derive(row, { token, policy, registry }, subject);
      if (!derived.length) continue;
      const owners = (
        await this.db.query('select address, app_id from dev_app_accounts where address = any($1)', [derived.map((x) => x.account)])
      ).rows as { address: string; app_id: string }[];
      for (const x of derived) {
        for (const o of owners.filter((o) => o.address === x.account)) await this.emit(o.app_id, x.type, x.account, x.data, row.id);
      }
    }
    cursor = rows[rows.length - 1].id;
    await this.db.query('update dev_event_cursor set last_event = $1', [cursor]);
    return rows.length;
  }

  async list(appId: string, q: { after?: string; limit: number; type?: string; account?: string }) {
    const r = await this.db.query(
      `select id, type, account, data, created_at from dev_events
       where app_id = $1 and ($2::timestamptz is null or created_at < $2)
         and ($4::text is null or type = $4) and ($5::text is null or account = $5)
       order by created_at desc, id limit $3`,
      [appId, q.after ?? null, q.limit, q.type ?? null, q.account ?? null],
    );
    return r.rows.map((e) => this.envelope(appId, e));
  }

  async one(appId: string, id: string) {
    const e = (await this.db.query('select id, type, account, data, created_at from dev_events where app_id = $1 and id = $2', [appId, id])).rows[0];
    if (!e) throw new DevError(404, 'no such event');
    return this.envelope(appId, e);
  }

  /** What an app sees for an event, in the API and in a delivery. */
  envelope(appId: string, e: { id: string; type: string; data: Record<string, unknown>; created_at: Date | string }) {
    return { id: e.id, type: e.type, created: new Date(e.created_at).toISOString(), app: appId, livemode: this.cfg.chain.network !== 'testnet', data: e.data };
  }

  /** What a holder must be told, for the product to show them. */
  async notices(appId: string, account: string) {
    const r = await this.db.query(
      `select id, type, account, data, created_at from dev_events where app_id = $1 and account = $2 and type = any($3) order by created_at desc limit 100`,
      [appId, account, NOTICE_TYPES],
    );
    return r.rows.map((e) => this.envelope(appId, e));
  }

  // ------------------------------------------------------------ endpoints

  async endpoints(appId: string, withSecrets = false): Promise<(Omit<Endpoint, 'secret'> & { secret?: string; created_at: Date; last?: unknown })[]> {
    const rows = (
      await this.db.query(
        `select w.*, (select json_build_object('status', d.status, 'at', coalesce(d.delivered_at, d.created_at), 'code', d.response_status)
                      from dev_webhook_deliveries d where d.endpoint_id = w.id order by d.created_at desc limit 1) as last
         from dev_webhook_endpoints w where w.app_id = $1 order by w.created_at`,
        [appId],
      )
    ).rows;
    return rows.map(({ secret, ...w }) => (withSecrets ? { ...w, secret } : w));
  }

  private checkTypes(events: string[]) {
    const bad = events.filter((e) => !EVENT_TYPES[e] || e === 'ping');
    if (bad.length) throw new DevError(400, `unknown event types: ${bad.join(', ')}`);
  }

  async addEndpoint(appId: string, userId: string, input: { url: string; events: string[]; description?: string }) {
    this.checkTypes(input.events);
    const url = await this.checkUrl(input.url);
    const n = (await this.db.query('select count(*)::int as n from dev_webhook_endpoints where app_id = $1', [appId])).rows[0].n;
    if (n >= 10) throw new DevError(409, 'an app can have 10 webhook endpoints');
    const secret = randomSecret('whsec_');
    const r = (
      await this.db.query(
        `insert into dev_webhook_endpoints (app_id, url, description, events, secret, created_by) values ($1,$2,$3,$4,$5,$6) returning *`,
        [appId, url, input.description ?? null, [...new Set(input.events)], secret, userId],
      )
    ).rows[0] as Endpoint;
    return r;
  }

  async updateEndpoint(appId: string, id: string, input: { url?: string; events?: string[]; description?: string | null; enabled?: boolean }) {
    if (input.events) this.checkTypes(input.events);
    const url = input.url ? await this.checkUrl(input.url) : null;
    const r = await this.db.query(
      `update dev_webhook_endpoints set url = coalesce($3, url), events = coalesce($4, events),
         description = case when $6 then $5 else description end, enabled = coalesce($7, enabled), updated_at = now()
       where id = $1 and app_id = $2`,
      [id, appId, url, input.events ? [...new Set(input.events)] : null, input.description ?? null, input.description !== undefined, input.enabled ?? null],
    );
    if (!r.rowCount) throw new DevError(404, 'no such endpoint');
  }

  async removeEndpoint(appId: string, id: string) {
    const r = await this.db.query('delete from dev_webhook_endpoints where id = $1 and app_id = $2', [id, appId]);
    if (!r.rowCount) throw new DevError(404, 'no such endpoint');
  }

  async secretOf(appId: string, id: string): Promise<string> {
    const r = (await this.db.query('select secret from dev_webhook_endpoints where id = $1 and app_id = $2', [id, appId])).rows[0];
    if (!r) throw new DevError(404, 'no such endpoint');
    return r.secret;
  }

  async rollSecret(appId: string, id: string): Promise<string> {
    const secret = randomSecret('whsec_');
    const r = await this.db.query('update dev_webhook_endpoints set secret = $3, updated_at = now() where id = $1 and app_id = $2', [id, appId, secret]);
    if (!r.rowCount) throw new DevError(404, 'no such endpoint');
    return secret;
  }

  /** Sends a `ping` event to one endpoint now and reports how it answered. */
  async test(appId: string, id: string) {
    const ep = (await this.db.query('select * from dev_webhook_endpoints where id = $1 and app_id = $2', [id, appId])).rows[0] as Endpoint | undefined;
    if (!ep) throw new DevError(404, 'no such endpoint');
    const ev = (
      await this.db.query(
        `insert into dev_events (app_id, type, account, data, source) values ($1,'ping',null,$2,$3) returning id, type, data, created_at`,
        [appId, JSON.stringify({ endpoint: id }), `api:ping:${crypto.randomUUID()}`],
      )
    ).rows[0];
    const d = (await this.db.query('insert into dev_webhook_deliveries (endpoint_id, event_id) values ($1,$2) returning id', [id, ev.id])).rows[0];
    return this.deliver(d.id);
  }

  async deliveries(appId: string, endpointId: string, limit = 50) {
    const r = await this.db.query(
      `select d.id, d.status, d.attempts, d.next_attempt_at, d.response_status, d.response_body, d.error, d.created_at, d.delivered_at,
              e.id as event_id, e.type, e.account
       from dev_webhook_deliveries d join dev_events e on e.id = d.event_id join dev_webhook_endpoints w on w.id = d.endpoint_id
       where w.app_id = $1 and d.endpoint_id = $2 order by d.created_at desc limit $3`,
      [appId, endpointId, limit],
    );
    return r.rows;
  }

  /** Tries a delivery again now, also one that ran out of attempts. */
  async retry(appId: string, deliveryId: string) {
    const r = await this.db.query(
      `update dev_webhook_deliveries d set status = 'pending', next_attempt_at = now()
       from dev_webhook_endpoints w where w.id = d.endpoint_id and w.app_id = $1 and d.id = $2 and d.status <> 'succeeded'
       returning d.id`,
      [appId, deliveryId],
    );
    if (!r.rowCount) throw new DevError(404, 'no such delivery waiting or failed');
    return this.deliver(deliveryId);
  }

  // ------------------------------------------------------------ delivering

  /** Makes one attempt at a delivery and records the outcome. */
  async deliver(deliveryId: string): Promise<{ status: string; responseStatus: number | null; error: string | null }> {
    const row = (
      await this.db.query(
        `select d.id, d.attempts, w.url, w.secret, w.enabled, w.app_id, e.id as event_id, e.type, e.data, e.created_at
         from dev_webhook_deliveries d join dev_webhook_endpoints w on w.id = d.endpoint_id join dev_events e on e.id = d.event_id
         where d.id = $1`,
        [deliveryId],
      )
    ).rows[0];
    if (!row) throw new DevError(404, 'no such delivery');
    const body = JSON.stringify(this.envelope(row.app_id, { id: row.event_id, type: row.type, data: row.data, created_at: row.created_at }));
    let code: number | null = null;
    let text: string | null = null;
    let error: string | null = null;
    try {
      await this.checkUrl(row.url);
      const res = await this.send(row.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'WarrantDesk-Webhooks/1', 'wd-signature': signature(row.secret, body), 'wd-event-id': row.event_id, 'wd-event-type': row.type },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      code = res.status;
      text = (await res.text().catch(() => '')).slice(0, 500);
      if (code < 200 || code >= 300) error = `answered ${code}`;
    } catch (err) {
      error = err instanceof DevError ? err.message : (err as Error).name === 'TimeoutError' ? `no answer within ${TIMEOUT_MS / 1000} seconds` : `could not connect: ${(err as Error).message}`;
    }
    const attempts = row.attempts + 1;
    const ok = !error;
    const status = ok ? 'succeeded' : attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
    await this.db.query(
      `update dev_webhook_deliveries set attempts = $2, status = $3, response_status = $4, response_body = $5, error = $6,
         delivered_at = case when $3 = 'succeeded' then now() else delivered_at end,
         next_attempt_at = now() + ($7::int * interval '1 millisecond')
       where id = $1`,
      [deliveryId, attempts, status, code, text, error, BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)]],
    );
    return { status, responseStatus: code, error };
  }

  /** Sends what is due, a few at a time. */
  async flush(limit = 25): Promise<number> {
    const due = (
      await this.db.query(
        `update dev_webhook_deliveries set next_attempt_at = now() + interval '2 minutes'
         where id in (select d.id from dev_webhook_deliveries d join dev_webhook_endpoints w on w.id = d.endpoint_id
                      where d.status = 'pending' and d.next_attempt_at <= now() and w.enabled
                      order by d.next_attempt_at limit $1 for update of d skip locked)
         returning id`,
        [limit],
      )
    ).rows;
    await Promise.all(due.map((d) => this.deliver(d.id).catch((err) => this.log?.error({ err, delivery: d.id }, 'webhook delivery failed'))));
    return due.length;
  }

  /** Reads the archive and sends deliveries on an interval until `stop`. */
  run(intervalMs: number): void {
    const tick = async () => {
      if (this.stopped) return;
      try {
        while ((await this.pump()) === 500);
        await this.flush();
      } catch (err) {
        this.log?.error({ err }, 'developer events pass failed');
      }
      if (!this.stopped) setTimeout(tick, intervalMs);
    };
    void tick();
  }

  stop() {
    this.stopped = true;
  }
}
