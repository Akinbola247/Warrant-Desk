/**
 * Warrant Desk server SDK, for your app's own server. It reads the accounts
 * people made through your app and what happened to them, and checks the
 * webhooks Warrant Desk sends you. It needs your secret key (sk_…), which
 * must never reach a browser.
 *
 *   import { WarrantDeskServer } from '@warrant-desk/server';
 *   const wd = new WarrantDeskServer({ secretKey: process.env.WD_SECRET_KEY! });
 *   await wd.accounts.update(address, { reference: user.id });
 *   const event = wd.webhooks.verify(rawBody, req.headers['wd-signature'], process.env.WD_WEBHOOK_SECRET!);
 *
 * It cannot move money: only the person's passkey can.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const DEFAULT_API_URL = 'https://warrant-desk.fly.dev/api';

export interface ServerOptions {
  /** Your app's secret key (sk_test_… or sk_live_…), from the developer console. */
  secretKey: string;
  /** Where the Warrant Desk API is. Defaults to the hosted service. */
  apiUrl?: string;
  /** For tests, or a fetch with your own proxy settings. */
  fetch?: typeof fetch;
}

export interface App {
  id: string;
  name: string;
  status: 'active' | 'suspended' | 'closed';
  allowedOrigins: string[];
  mode: 'test' | 'live';
}

export interface AppAccount {
  address: string;
  /** Your own id for the person, set with `accounts.update`. */
  reference: string | null;
  /** `deployed` once the account exists on Stellar. */
  status: 'pending' | 'deployed' | 'failed';
  deploy_tx: string | null;
  deployed_at: string | null;
  created_at: string;
  payments_enabled?: boolean;
}

/** Every event type Warrant Desk sends. Payment events never carry an amount: it is private. */
export type EventType =
  | 'account.created' | 'account.ready' | 'payments.enabled' | 'deposit.completed'
  | 'payment.sent' | 'payment.received' | 'withdrawal.completed'
  | 'account.verified' | 'account.verification_revoked' | 'account.blocked' | 'account.unblocked'
  | 'warrant.filed' | 'warrant.revealed' | 'warrant.approved' | 'warrant.rejected' | 'warrant.disclosed'
  | 'ping';

export interface WarrantDeskEvent<T extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  type: EventType;
  /** ISO time Warrant Desk recorded it. */
  created: string;
  app: string;
  /** False in test mode, where the money is not real. */
  livemode: boolean;
  data: T & { account?: string; ledger?: number; tx?: string; at?: string };
}

export class WarrantDeskApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'WarrantDeskApiError';
  }
}

export class WebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}

/**
 * Checks a webhook delivery and returns its event. `payload` must be the raw
 * request body, exactly as received (before any JSON parsing). Refuses a
 * signature older than `toleranceSeconds`, so a captured delivery cannot be
 * replayed later.
 */
export function verifyWebhook(payload: string | Buffer, header: string | string[] | undefined, secret: string, toleranceSeconds = 300): WarrantDeskEvent {
  const h = Array.isArray(header) ? header[0] : header;
  if (!h) throw new WebhookSignatureError('no WD-Signature header');
  const parts = Object.fromEntries(h.split(',').map((p) => {
    const i = p.indexOf('=');
    return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
  }));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1) throw new WebhookSignatureError('the WD-Signature header is malformed');
  if (Math.abs(Date.now() / 1000 - t) > toleranceSeconds) throw new WebhookSignatureError('the signature is too old');
  const body = typeof payload === 'string' ? payload : payload.toString('utf8');
  const want = Buffer.from(createHmac('sha256', secret).update(`${t}.${body}`).digest('hex'));
  const got = Buffer.from(String(parts.v1));
  if (want.length !== got.length || !timingSafeEqual(want, got)) throw new WebhookSignatureError('the signature does not match: check the endpoint’s signing secret');
  return JSON.parse(body) as WarrantDeskEvent;
}

export class WarrantDeskServer {
  private readonly apiUrl: string;
  private readonly f: typeof fetch;

  constructor(private readonly opts: ServerOptions) {
    if (!/^sk_(test|live)_/.test(opts.secretKey ?? '')) throw new Error('Pass your app’s secret key (sk_test_… or sk_live_…).');
    this.apiUrl = (opts.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, '');
    this.f = opts.fetch ?? ((...a) => fetch(...a));
  }

  private async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const res = await this.f(this.apiUrl + path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: { authorization: `Bearer ${this.opts.secretKey}`, ...(init.body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const out = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new WarrantDeskApiError(res.status, out.error ?? `Warrant Desk answered ${res.status}`);
    return out as T;
  }

  /** The app this key belongs to. */
  app(): Promise<App> {
    return this.call('/v1/app');
  }

  readonly accounts = {
    /** Newest first. Pass the last one's `created_at` as `after` for the next page; `search` matches address or reference. */
    list: async (q: { after?: string; limit?: number; search?: string } = {}): Promise<AppAccount[]> => {
      const p = new URLSearchParams();
      if (q.after) p.set('after', q.after);
      if (q.limit) p.set('limit', String(q.limit));
      if (q.search) p.set('q', q.search);
      return (await this.call<{ accounts: AppAccount[] }>(`/v1/accounts?${p}`)).accounts;
    },
    get: (address: string): Promise<AppAccount> => this.call(`/v1/accounts/${address}`),
    /** Links the account to your own id for the person (or clears it with null). */
    update: (address: string, change: { reference: string | null }): Promise<AppAccount> =>
      this.call(`/v1/accounts/${address}`, { method: 'PATCH', body: change }),
    /** Warrants and blocks concerning the account, which the person must be told about. */
    notices: async (address: string): Promise<WarrantDeskEvent[]> => (await this.call<{ notices: WarrantDeskEvent[] }>(`/v1/accounts/${address}/notices`)).notices,
  };

  readonly events = {
    /** Newest first. Pass the last one's `created` as `after` for the next page. */
    list: async (q: { after?: string; limit?: number; type?: EventType; account?: string } = {}): Promise<WarrantDeskEvent[]> => {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(q)) if (v !== undefined) p.set(k, String(v));
      return (await this.call<{ events: WarrantDeskEvent[] }>(`/v1/events?${p}`)).events;
    },
    get: (id: string): Promise<WarrantDeskEvent> => this.call(`/v1/events/${id}`),
  };

  readonly webhooks = {
    /** See `verifyWebhook`. */
    verify: verifyWebhook,
  };
}
