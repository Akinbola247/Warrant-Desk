/**
 * Self (self.xyz) identity verification, over its REST API
 * (https://edge.dashboard.self.xyz, Bearer API key). A person scans the chip
 * of their passport or biometric ID card with the Self app, which proves the
 * flow's rules (age, OFAC screening) in zero knowledge and reveals only what
 * the flow asks for: here the issuing country and nationality.
 *
 * Results arrive as `verification.completed` webhooks signed with Svix
 * (HMAC-SHA256 over `id.timestamp.body`). Only the webhook carries the
 * nullifier, so only the webhook can approve; polling a session only keeps the
 * person's status current.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import countries from 'i18n-iso-countries';
import { z } from 'zod';

export interface SelfConfig {
  apiKey: string;
  flowId: string;
  webhookSecret?: string;
  baseUrl: string;
}

export const sessionCreated = z.object({
  id: z.string(),
  externalUuid: z.string(),
  verificationUrl: z.string().url(),
  expiresAt: z.string(),
});
export type SessionCreated = z.infer<typeof sessionCreated>;

export const sessionDetail = z.object({
  id: z.string(),
  status: z.enum(['pending', 'valid', 'invalid', 'error', 'expired']),
  externalUuid: z.string(),
  completedAt: z.string().nullable(),
  expiresAt: z.string(),
});
export type SessionDetail = z.infer<typeof sessionDetail>;

export const verificationCompleted = z.object({
  type: z.literal('verification.completed'),
  verification_id: z.string(),
  external_uuid: z.string(),
  flow_id: z.string(),
  environment: z.enum(['test', 'live']),
  status: z.enum(['valid', 'invalid', 'error', 'expired']),
  reason: z.string().optional(),
  proof_attributes: z.record(z.string(), z.unknown()),
  nullifier: z.string().nullable(),
  verified_at: z.string(),
});
export type VerificationCompleted = z.infer<typeof verificationCompleted>;

export class SelfApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class WebhookSignatureError extends Error {}

/** A UUID, the only user id Self's hosted page will put in its QR code. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Ids a Self `externalUuid` may be stored under. The hosted page copies it
 * into the QR as `userId` and rejects anything that is not a UUID, so a
 * session sends the person's id. Rows opened before that are `user-<id>`.
 */
export function subjectKeys(externalUuid: string): string[] {
  return UUID.test(externalUuid) ? [externalUuid, `user-${externalUuid}`] : [externalUuid];
}

const TOLERANCE_S = 300;

export class Self {
  constructor(
    readonly cfg: SelfConfig,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  /** Test keys verify mock documents only; live keys verify real ones. */
  get environment(): 'test' | 'live' {
    return this.cfg.apiKey.startsWith('sk_live_') ? 'live' : 'test';
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await this.fetchFn(this.cfg.baseUrl + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.cfg.apiKey}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: { error?: { code?: string; message?: string } } | undefined;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      throw new SelfApiError(res.status, json?.error?.code ?? 'unknown_error', `Self ${method} ${path} failed (${res.status}): ${json?.error?.message ?? text.slice(0, 200)}`);
    }
    return json;
  }

  /** Opens a verification session; the person completes it at `verificationUrl`. */
  async createSession(input: { externalUuid: string; successUrl: string; failureUrl: string }): Promise<SessionCreated> {
    return sessionCreated.parse(
      await this.request('POST', '/v1/sessions', {
        flowId: this.cfg.flowId,
        externalUuid: input.externalUuid,
        expiresInSeconds: 3600,
        successUrl: input.successUrl,
        failureUrl: input.failureUrl,
      }),
    );
  }

  async session(id: string): Promise<SessionDetail> {
    return sessionDetail.parse(await this.request('GET', `/v1/sessions/${encodeURIComponent(id)}`));
  }

  /**
   * Checks a webhook's Svix signature over its exact bytes and parses it.
   * Returns undefined for event types other than `verification.completed`.
   */
  verifyWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>, now = Date.now()): VerificationCompleted | undefined {
    const secret = this.cfg.webhookSecret;
    if (!secret) throw new WebhookSignatureError('no webhook secret is configured');
    const h = (name: string) => {
      const v = headers[name];
      return Array.isArray(v) ? v[0] : v;
    };
    const id = h('svix-id');
    const ts = h('svix-timestamp');
    const sigs = h('svix-signature');
    if (!id || !ts || !sigs) throw new WebhookSignatureError('missing signature headers');
    if (!/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > TOLERANCE_S) throw new WebhookSignatureError('timestamp outside tolerance');
    const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
    const expected = createHmac('sha256', key).update(`${id}.${ts}.`).update(raw).digest();
    const ok = sigs.split(' ').some((part) => {
      const [version, sig] = part.split(',');
      if (version !== 'v1' || !sig) return false;
      const got = Buffer.from(sig, 'base64');
      return got.length === expected.length && timingSafeEqual(got, expected);
    });
    if (!ok) throw new WebhookSignatureError('bad signature');
    const body = JSON.parse(raw.toString('utf8')) as { type?: string };
    if (body.type !== 'verification.completed') return undefined;
    return verificationCompleted.parse(body);
  }
}

/** Signs a payload the way Self's webhooks are signed (for tests and tooling). */
export function signWebhook(secret: string, id: string, ts: number, raw: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest('base64')}`;
}

// ICAO 9303 codes that are not ISO 3166 alpha-3.
const ICAO: Record<string, string> = { D: 'DEU', GBD: 'GBR', GBN: 'GBR', GBO: 'GBR', GBP: 'GBR', GBS: 'GBR' };

/**
 * The jurisdiction recorded on-chain: the country that issued the document,
 * else the holder's nationality, as ISO alpha-2. Undefined when neither is
 * revealed or the code is not a country (e.g. the UN or a stateless document).
 */
export function documentCountry(attrs: Record<string, unknown>): string | undefined {
  for (const key of ['issuingState', 'nationality']) {
    const raw = attrs[key];
    if (typeof raw !== 'string') continue;
    const code = raw.replace(/</g, '').trim().toUpperCase();
    const alpha3 = ICAO[code] ?? code;
    const alpha2 = alpha3.length === 3 ? countries.alpha3ToAlpha2(alpha3) : undefined;
    if (alpha2) return alpha2;
  }
  return undefined;
}
