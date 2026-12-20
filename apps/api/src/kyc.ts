/**
 * Identity verification and its on-chain record in the policy contract.
 *
 * People verify with Self: a zero-knowledge proof from the chip of their
 * passport or biometric ID card that they are 18 or over and not on an OFAC
 * list, revealing only the document's issuing country and nationality. The
 * signed webhook approves; Self's nullifier lets one person verify one account.
 * People are recorded at the full tier: once verified, there is no monthly
 * limit on what they add or withdraw.
 *
 * Businesses are verified by the operator's compliance desk from their
 * registration details, submitted by an owner or admin who has verified
 * themselves; approval records them at the full tier, in the country they are
 * registered in.
 *
 * Approval writes `set_verified(account, kind, tier, country)`.
 */
import { randomUUID } from 'node:crypto';
import { invoke } from '@warrant-desk/chain';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { NotConfigured } from './mailer.js';
import { Self, SelfApiError, type VerificationCompleted, documentCountry, subjectKeys } from './self.js';

export type Subject = { userId: string } | { orgId: string };

export interface BusinessDetails {
  registrationNumber: string;
  registry: string;
  address: string;
  website?: string;
}

export class KycError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const PartyKind = { person: 0, business: 1 } as const;
const TierValue = { basic: 0, full: 1 } as const;

/** Writes to the policy contract as the KYC service; returns the tx hash. */
export type PolicyWriter = (method: 'set_verified' | 'revoke', args: Record<string, unknown>) => Promise<string>;

const REASONS = {
  invalid: 'This document cannot be used. You must be 18 or over and not on a sanctions list.',
  error: 'Self could not complete the check. Please try again.',
  expired: 'The check ran out of time before it was finished. Please start again.',
  duplicate: 'This document has already been used to verify another Warrant Desk account. Each person can verify one account.',
  noCountry: 'Self could not tell us which country issued your document. Warrant Desk staff will look at it.',
};

export class Kyc {
  readonly self?: Self;
  private readonly writePolicy: PolicyWriter;

  constructor(
    private readonly db: Db,
    private readonly cfg: Config,
    deps: { self?: Self; writePolicy?: PolicyWriter } = {},
  ) {
    this.self = deps.self ?? (cfg.self ? new Self(cfg.self) : undefined);
    this.writePolicy =
      deps.writePolicy ??
      (async (method, args) => {
        if (!cfg.keys.kyc) throw new NotConfigured('the KYC service signing key');
        const ids = [cfg.chain.contracts.policy, cfg.chain.contracts.legacyPolicy].filter((id): id is string => Boolean(id));
        let primary = '';
        for (const [i, id] of ids.entries()) {
          const hash = (await invoke(cfg.chain, id, cfg.keys.kyc, method, args)).txHash;
          if (i === 0) primary = hash;
        }
        return primary;
      });
  }

  private requireSelf(): Self {
    if (!this.self) throw new NotConfigured('identity verification (Self)');
    return this.self;
  }

  private set(id: string, fields: Record<string, unknown>) {
    const keys = Object.keys(fields);
    return this.db.query(
      `update verifications set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1`,
      [id, ...keys.map((k) => fields[k])],
    );
  }

  // ------------------------------------------------------------ people (Self)

  /** Opens a Self session for a person; they complete it at the returned URL. */
  async start(userId: string): Promise<{ url: string; expiresAt: string }> {
    const self = this.requireSelf();
    const externalUserId = `user-${userId}`;
    const v = (
      await this.db.query(
        `insert into verifications (user_id, external_user_id, provider) values ($1, $2, 'self')
         on conflict (external_user_id) do update set updated_at = now() returning id, status`,
        [userId, externalUserId],
      )
    ).rows[0];
    if (v.status === 'approved') throw new KycError(409, 'you are already verified');
    if (v.status === 'rejected') throw new KycError(409, 'this account cannot be verified; contact Warrant Desk support');
    const s = await self.createSession({
      // The hosted page builds its QR from this and requires a UUID. A
      // prefixed id leaves the page on "Loading verification…" forever.
      externalUuid: userId,
      successUrl: `${this.cfg.origin}/verify?result=done`,
      failureUrl: `${this.cfg.origin}/verify?result=failed`,
    });
    await this.set(v.id, { session_id: s.id, reason: null, status: v.status === 'pending' ? 'not_started' : v.status });
    return { url: s.verificationUrl, expiresAt: s.expiresAt };
  }

  /**
   * Applies Self's signed `verification.completed`. Idempotent: Self
   * redelivers. Events for another flow or environment are ignored.
   */
  async handleWebhook(e: VerificationCompleted): Promise<void> {
    const self = this.requireSelf();
    if (e.flow_id !== self.cfg.flowId || e.environment !== self.environment) return;
    const v = (await this.db.query('select * from verifications where external_user_id = any($1) and user_id is not null', [subjectKeys(e.external_uuid)])).rows[0];
    if (!v) return; // not one of ours
    if (v.status === 'approved' || v.status === 'rejected') return;
    const review = JSON.stringify({ verification_id: e.verification_id, status: e.status, reason: e.reason, verified_at: e.verified_at, environment: e.environment });

    if (e.status !== 'valid') {
      await this.set(v.id, { status: 'retry', reason: e.reason && e.status === 'invalid' ? `${REASONS.invalid} (${e.reason})` : REASONS[e.status], review });
      return;
    }
    if (!e.nullifier) {
      await this.set(v.id, { status: 'retry', reason: REASONS.error, review });
      return;
    }
    const other = (await this.db.query('select id from verifications where nullifier = $1 and id <> $2', [e.nullifier, v.id])).rows[0];
    if (other) {
      await this.set(v.id, { status: 'rejected', reason: REASONS.duplicate, review });
      return;
    }
    const country = documentCountry(e.proof_attributes);
    if (!country) {
      await this.set(v.id, { status: 'on_hold', reason: REASONS.noCountry, review });
      return;
    }
    try {
      await this.set(v.id, { status: 'approved', tier: 'full', country, nullifier: e.nullifier, reason: null, review });
    } catch (err) {
      // The same document completing two sessions at once: the index decides.
      if ((err as { code?: string }).code === '23505') {
        await this.set(v.id, { status: 'rejected', reason: REASONS.duplicate, review });
        return;
      }
      throw err;
    }
    await this.syncOnChain(v.id);
  }

  /**
   * Brings a person's status up to date from their Self session, for when the
   * webhook is slow. It never approves: only the webhook carries the
   * nullifier. A valid session shows as pending until the webhook lands.
   */
  async refresh(userId: string): Promise<void> {
    if (!this.self) return;
    const v = (await this.db.query(`select id, status, session_id, reason from verifications where external_user_id = $1`, [`user-${userId}`])).rows[0];
    if (!v?.session_id || !['not_started', 'pending', 'retry'].includes(v.status)) return;
    // A session Self no longer knows, such as one opened with the other
    // environment's key, can never finish: it counts as expired.
    const s = await this.self.session(v.session_id).catch((err) => {
      if (err instanceof SelfApiError && err.status === 404) return { status: 'expired' as const };
      throw err;
    });
    const next =
      s.status === 'valid'
        ? { status: 'pending', reason: null }
        : s.status === 'pending'
          ? undefined
          : { status: v.status === 'pending' ? 'pending' : 'retry', reason: v.status === 'pending' ? null : REASONS[s.status] };
    if (next && (next.status !== v.status || next.reason !== v.reason)) await this.set(v.id, next);
  }

  /** Refreshes every person whose Self session may still produce a result. */
  async refreshOpen(): Promise<number> {
    if (!this.self) return 0;
    const open = (
      await this.db.query(
        `select user_id from verifications
         where user_id is not null and session_id is not null and status in ('not_started', 'pending')
           and updated_at > now() - interval '1 day'`,
      )
    ).rows;
    // One session that cannot be read must not hold up everyone after it.
    let failed: unknown;
    for (const v of open) await this.refresh(v.user_id).catch((err) => { failed ??= err; });
    if (failed) throw failed;
    return open.length;
  }

  // ------------------------------------------------------------ people, by the compliance desk

  /**
   * How people verify on this server: with Self when it is configured, and
   * otherwise by the operator's compliance desk, which checks the person by
   * its own means. A server that uses Self never takes desk requests, so the
   * one-document-one-account rule cannot be side-stepped there.
   */
  get personMethod(): 'self' | 'desk' {
    return this.self ? 'self' : 'desk';
  }

  /** A person asks the compliance desk to verify them, naming their document's country. */
  async requestDesk(userId: string, country: string): Promise<void> {
    if (this.self) throw new KycError(409, 'this server verifies people with Self: start the check instead');
    const r = await this.db.query(
      `insert into verifications (user_id, external_user_id, provider, status, country)
       values ($1, $2, 'desk', 'pending', $3)
       on conflict (external_user_id) do update
         set status = 'pending', provider = 'desk', country = excluded.country, reason = null, updated_at = now()
         where verifications.status in ('not_started', 'retry')
       returning id`,
      [userId, `user-${userId}`, country],
    );
    if (!r.rowCount) throw new KycError(409, 'you are already verified or waiting for the compliance desk');
  }

  /** People waiting for the compliance desk, oldest first. */
  async pendingPeople() {
    return (
      await this.db.query(
        `select v.user_id, u.name, u.email, v.country, v.updated_at as submitted_at, u.created_at as joined_at
         from verifications v join users u on u.id = v.user_id
         where v.user_id is not null and v.provider = 'desk' and v.status = 'pending'
         order by v.updated_at`,
      )
    ).rows;
  }

  /** The desk's decision about a person. Sending back needs a note they can act on. */
  async reviewPerson(userId: string, reviewerId: string, approve: boolean, note?: string): Promise<string | undefined> {
    const v = (
      await this.db.query(`select id from verifications where user_id = $1 and provider = 'desk' and status = 'pending'`, [userId])
    ).rows[0];
    if (!v) throw new KycError(404, 'this person is not waiting for the compliance desk');
    if (reviewerId === userId) throw new KycError(403, 'someone else at the compliance desk must check you');
    const review = JSON.stringify({ desk: true, attempt: randomUUID(), approve });
    if (!approve) {
      if (!note?.trim()) throw new KycError(400, 'say what the person must do');
      await this.set(v.id, { status: 'retry', reason: note.trim(), review, reviewed_by: reviewerId, reviewed_at: new Date() });
      return undefined;
    }
    await this.set(v.id, { status: 'approved', tier: 'full', reason: null, review, reviewed_by: reviewerId, reviewed_at: new Date() });
    return this.syncOnChain(v.id);
  }

  // ------------------------------------------------------------ businesses (compliance desk)

  /**
   * An owner or admin submits the business for review. Whether they verified
   * their own identity is shown to the compliance desk; it is not required.
   */
  async submitBusiness(orgId: string, userId: string, d: BusinessDetails): Promise<void> {
    const org = (await this.db.query('select kind from organizations where id = $1', [orgId])).rows[0];
    if (org?.kind !== 'business') throw new KycError(400, 'only businesses are verified this way');
    const r = await this.db.query(
      `insert into verifications (org_id, external_user_id, provider, status, business, submitted_by)
       values ($1, $2, 'desk', 'pending', $3, $4)
       on conflict (external_user_id) do update
         set status = 'pending', business = excluded.business, submitted_by = excluded.submitted_by, reason = null, updated_at = now()
         where verifications.status in ('not_started', 'retry')
       returning id`,
      [orgId, `org-${orgId}`, JSON.stringify(d), userId],
    );
    if (!r.rowCount) throw new KycError(409, 'this business is already verified or under review');
  }

  /** Businesses waiting for the compliance desk, oldest first. */
  async pendingBusinesses() {
    return (
      await this.db.query(
        `select v.org_id, o.legal_name, o.country, v.business, v.updated_at as submitted_at,
                u.name as submitted_by_name, u.email as submitted_by_email,
                coalesce(uv.status = 'approved', false) as submitter_verified,
                case when uv.status = 'approved' then uv.country end as submitter_country
         from verifications v
         join organizations o on o.id = v.org_id
         left join users u on u.id = v.submitted_by
         left join verifications uv on uv.user_id = v.submitted_by
         where v.org_id is not null and v.status = 'pending'
         order by v.updated_at`,
      )
    ).rows;
  }

  /** The desk's decision. A rejection asks the business to correct and resubmit. */
  async reviewBusiness(orgId: string, reviewerId: string, approve: boolean, note?: string): Promise<string | undefined> {
    const v = (
      await this.db.query(
        `select v.id, o.country from verifications v join organizations o on o.id = v.org_id where v.org_id = $1 and v.status = 'pending'`,
        [orgId],
      )
    ).rows[0];
    if (!v) throw new KycError(404, 'no submission from this business is waiting for review');
    if (!approve) {
      if (!note?.trim()) throw new KycError(400, 'say what the business must correct');
      await this.set(v.id, { status: 'retry', reason: note.trim(), reviewed_by: reviewerId, reviewed_at: new Date() });
      return undefined;
    }
    await this.set(v.id, { status: 'approved', tier: 'full', country: v.country, reason: null, reviewed_by: reviewerId, reviewed_at: new Date() });
    return this.syncOnChain(v.id);
  }

  // ------------------------------------------------------------ both

  async status(subject: Subject) {
    const r = await this.db.query(
      `select status, tier, country, reason, account, onchain_tx, onchain_at, business, reviewed_at, provider
       from verifications where external_user_id = $1`,
      ['orgId' in subject ? `org-${subject.orgId}` : `user-${subject.userId}`],
    );
    const row = r.rows[0] ?? { status: 'not_started' };
    if ('orgId' in subject) return row;
    // How a person verifies here, and how this record was made.
    return { ...row, method: this.personMethod, by: row.provider === 'desk' ? 'desk' : row.provider ? 'self' : undefined, provider: undefined };
  }

  /** The live Stellar account a verification is recorded against. */
  private async accountFor(v: { user_id: string | null; org_id: string | null }): Promise<string | undefined> {
    const r = v.org_id
      ? await this.db.query(`select address from accounts where org_id = $1 and status = 'deployed' order by created_at limit 1`, [v.org_id])
      : await this.db.query(
          `select address from accounts where user_id = $1 and org_id is null and status = 'deployed' order by created_at limit 1`,
          [v.user_id],
        );
    return r.rows[0]?.address;
  }

  /**
   * Moves people who were verified at the basic tier, which has a monthly
   * limit, to the full tier, which has none. A failed write leaves the person
   * at basic, so the next pass tries again.
   */
  async raiseBasic(): Promise<{ raised: number; failed: number }> {
    const rows = (await this.db.query(`select id from verifications where status = 'approved' and tier = 'basic' and user_id is not null`)).rows;
    let raised = 0;
    let failed = 0;
    for (const { id } of rows) {
      await this.set(id, { tier: 'full' });
      try {
        await this.syncOnChain(id);
        raised += 1;
      } catch {
        await this.set(id, { tier: 'basic' });
        failed += 1;
      }
    }
    return { raised, failed };
  }

  /**
   * Records an approved verification in the policy contract once the subject
   * has an account. Safe to call repeatedly; called again when an account is
   * linked after approval.
   */
  async syncOnChain(verificationId: string): Promise<string | undefined> {
    const v = (await this.db.query('select * from verifications where id = $1', [verificationId])).rows[0];
    if (!v || v.status !== 'approved') return undefined;
    const account = await this.accountFor(v);
    if (!account) return undefined;
    const txHash = await this.writePolicy('set_verified', {
      account,
      kind: v.org_id ? PartyKind.business : PartyKind.person,
      tier: TierValue[v.tier as 'basic' | 'full'],
      country: v.country,
      operator: this.cfg.chain.roles.kycService,
    });
    await this.db.query('update verifications set account = $2, onchain_tx = $3, onchain_at = now() where id = $1', [
      v.id,
      account,
      txHash,
    ]);
    return txHash;
  }
}
