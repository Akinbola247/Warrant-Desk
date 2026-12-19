/**
 * Organizations joining Warrant Desk.
 *
 * A business sets itself up: whoever creates it owns it, and its details are
 * checked later, before payroll or larger amounts. An authority or a custodian
 * applies first. The applicant, whose own identity must be verified, fills in
 * who the organization is and attaches its papers, encrypted in their browser
 * to Warrant Desk's staff. Staff approve it, ask for one correction at a time,
 * or decline it. Approving makes the applicant the organization's owner; an
 * authority then goes to the custodians as before, a custodian to a seat.
 *
 * Until approved, the organization exists in status 'applied' with nobody in
 * it, which keeps it out of every list and lets its papers use the documents
 * store unchanged. Declining or withdrawing deletes it, papers and all.
 */
import type { Db } from './db.js';
import { inTx } from './db.js';
import type { Kyc } from './kyc.js';
import type { Notifier } from './notifier.js';

export class ApplicationError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type ApplicationKind = 'authority' | 'custodian';
export type ApplicationStatus = 'draft' | 'sent' | 'correction' | 'approved' | 'declined' | 'withdrawn';
export type AuthorityKind = 'tax_authority' | 'financial_regulator' | 'court' | 'law_enforcement';

export interface ApplicationBody {
  kind: ApplicationKind;
  legalName: string;
  country: string;
  authorityKind?: AuthorityKind;
  registrationNumber?: string;
  website?: string;
  independent?: boolean;
  independenceNote?: string;
  position: string;
  workEmail?: string;
}

/** Statuses in which the applicant may still change what they send. */
export const EDITABLE: ApplicationStatus[] = ['draft', 'correction'];
const OPEN: ApplicationStatus[] = ['draft', 'sent', 'correction'];
/** Open applications one person may have at once. */
export const MAX_OPEN = 3;
/** Businesses one person may own before any of them is verified. */
export const MAX_UNVERIFIED_BUSINESSES = 3;

interface Row {
  id: string;
  user_id: string;
  org_id: string | null;
  kind: ApplicationKind;
  legal_name: string;
  country: string;
  authority_kind: AuthorityKind | null;
  registration_number: string | null;
  website: string | null;
  independent: boolean | null;
  independence_note: string | null;
  position: string;
  work_email: string | null;
  status: ApplicationStatus;
  message: string | null;
  sent_at: Date | null;
  decided_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** The host of a web address or the domain of an email, lower case, without "www.". */
export function domainOf(s: string | null | undefined): string | null {
  if (!s) return null;
  try {
    const host = s.includes('@') ? s.split('@').pop()! : new URL(s.includes('://') ? s : `https://${s}`).hostname;
    return host.toLowerCase().replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/** Whether a work email sits at the organization's website or one of its subdomains. */
export function emailMatchesSite(email: string | null | undefined, site: string | null | undefined): boolean {
  const e = domainOf(email);
  const w = domainOf(site);
  return Boolean(e && w && (e === w || e.endsWith(`.${w}`) || w.endsWith(`.${e}`)));
}

export class Applications {
  constructor(
    private readonly db: Db,
    private readonly kyc: Kyc,
    private readonly notifier: Notifier,
    private readonly audit: (actor: string | null, action: string, target: string | null, detail?: object) => Promise<unknown>,
  ) {}

  // ------------------------------------------------------------ businesses

  /** A business set up by the person creating it, who becomes its owner. */
  async createBusiness(userId: string, body: { legalName: string; country: string }): Promise<{ id: string }> {
    const id = await inTx(this.db, async (tx) => {
      await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`business:${userId}`]);
      const waiting = (
        await tx.query(
          `select count(*)::int as n from memberships m join organizations o on o.id = m.org_id
           where m.user_id = $1 and m.role = 'owner' and o.kind = 'business'
             and not exists (select 1 from verifications v where v.org_id = o.id and v.status = 'approved')`,
          [userId],
        )
      ).rows[0].n as number;
      if (waiting >= MAX_UNVERIFIED_BUSINESSES) {
        throw new ApplicationError(409, `you already own ${waiting} businesses that are not verified yet. Send the details of one of them first`);
      }
      const org = (
        await tx.query(`insert into organizations (kind, legal_name, country) values ('business', $1, $2) returning id`, [body.legalName, body.country])
      ).rows[0].id as string;
      await tx.query(`insert into memberships (user_id, org_id, role) values ($1, $2, 'owner')`, [userId, org]);
      return org;
    });
    await this.audit(userId, 'organization.created', id, { kind: 'business', legalName: body.legalName, country: body.country, by: 'owner' });
    return { id };
  }

  // ------------------------------------------------------------ the applicant

  private async verified(userId: string): Promise<boolean> {
    return (await this.kyc.status({ userId })).status === 'approved';
  }

  private async own(userId: string, id: string): Promise<Row> {
    const r = (await this.db.query('select * from applications where id = $1 and user_id = $2', [id, userId])).rows[0] as Row | undefined;
    if (!r) throw new ApplicationError(404, 'no such application');
    return r;
  }

  private async event(applicationId: string, actor: string | null, action: string, note?: string | null) {
    await this.db.query('insert into application_events (application_id, actor, action, note) values ($1, $2, $3, $4)', [applicationId, actor, action, note ?? null]);
  }

  private check(body: ApplicationBody) {
    if ((body.kind === 'authority') !== Boolean(body.authorityKind)) throw new ApplicationError(400, 'say what kind of authority it is');
    if (body.kind === 'custodian' && body.independent === undefined) throw new ApplicationError(400, 'say whether it is independent of Warrant Desk');
    if (body.kind === 'custodian' && body.independent && !body.independenceNote?.trim()) throw new ApplicationError(400, 'say how you know it is independent');
  }

  private values(body: ApplicationBody) {
    const custodian = body.kind === 'custodian';
    return [
      body.legalName,
      body.country,
      body.kind === 'authority' ? body.authorityKind : null,
      body.registrationNumber?.trim() || null,
      body.website?.trim() || null,
      custodian ? Boolean(body.independent) : null,
      custodian ? body.independenceNote?.trim() || null : null,
      body.position,
      body.workEmail?.trim() || null,
    ];
  }

  /** Starts an application as a draft, so that papers can be attached before it is sent. */
  async create(userId: string, body: ApplicationBody): Promise<{ id: string; orgId: string }> {
    this.check(body);
    if (!(await this.verified(userId))) throw new ApplicationError(403, 'verify your own identity first. Applying for an authority or a custodian needs it');
    const out = await inTx(this.db, async (tx) => {
      await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`application:${userId}`]);
      const open = (await tx.query('select count(*)::int as n from applications where user_id = $1 and status = any($2)', [userId, OPEN])).rows[0].n as number;
      if (open >= MAX_OPEN) throw new ApplicationError(409, `you already have ${open} open applications. Finish or withdraw one first`);
      const orgId = (
        await tx.query(`insert into organizations (kind, legal_name, country, authority_kind, status) values ($1, $2, $3, $4, 'applied') returning id`, [
          body.kind,
          body.legalName,
          body.country,
          body.kind === 'authority' ? body.authorityKind : null,
        ])
      ).rows[0].id as string;
      const id = (
        await tx.query(
          `insert into applications (user_id, org_id, kind, legal_name, country, authority_kind, registration_number, website, independent, independence_note, position, work_email)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
          [userId, orgId, body.kind, ...this.values(body)],
        )
      ).rows[0].id as string;
      await tx.query(`insert into application_events (application_id, actor, action) values ($1, $2, 'created')`, [id, userId]);
      return { id, orgId };
    });
    await this.audit(userId, 'application.created', out.id, { kind: body.kind, legalName: body.legalName, country: body.country });
    return out;
  }

  /** Changes a draft, or an application Warrant Desk sent back. Its kind stays. */
  async update(userId: string, id: string, body: ApplicationBody): Promise<void> {
    const a = await this.own(userId, id);
    if (!EDITABLE.includes(a.status)) throw new ApplicationError(409, 'Warrant Desk is checking this application. It can change only if Warrant Desk asks for a correction');
    if (body.kind !== a.kind) throw new ApplicationError(400, 'start a new application for another kind of organization');
    this.check(body);
    await inTx(this.db, async (tx) => {
      await tx.query(
        `update applications set legal_name = $2, country = $3, authority_kind = $4, registration_number = $5, website = $6,
           independent = $7, independence_note = $8, position = $9, work_email = $10, updated_at = now() where id = $1`,
        [id, ...this.values(body)],
      );
      await tx.query('update organizations set legal_name = $2, country = $3, authority_kind = $4 where id = $1', [
        a.org_id,
        body.legalName,
        body.country,
        body.kind === 'authority' ? body.authorityKind : null,
      ]);
    });
  }

  private async papers(orgId: string | null, kind: ApplicationKind): Promise<number> {
    if (!orgId) return 0;
    return (await this.db.query('select count(*)::int as n from documents where org_id = $1 and kind = $2', [orgId, kind])).rows[0].n as number;
  }

  /** Sends a draft, or sends a corrected application again. */
  async send(userId: string, id: string): Promise<void> {
    const a = await this.own(userId, id);
    if (!EDITABLE.includes(a.status)) throw new ApplicationError(409, 'this application has already been sent');
    if (!(await this.verified(userId))) throw new ApplicationError(403, 'verify your own identity first. Applying for an authority or a custodian needs it');
    if (!(await this.papers(a.org_id, a.kind))) throw new ApplicationError(400, 'add at least one paper that shows who the organization is');
    await this.db.query(`update applications set status = 'sent', sent_at = coalesce(sent_at, now()), updated_at = now() where id = $1`, [id]);
    await this.event(id, userId, 'sent');
    await this.audit(userId, a.status === 'draft' ? 'application.sent' : 'application.resent', id, {});
    await this.notifier.applicationSent({ id, legalName: a.legal_name, kind: a.kind, again: a.status === 'correction' });
  }

  /** Withdraws an application that is not decided yet. Its papers are deleted with it. */
  async withdraw(userId: string, id: string): Promise<void> {
    const a = await this.own(userId, id);
    if (!OPEN.includes(a.status)) throw new ApplicationError(409, 'this application is already closed');
    await this.close(a.id, a.org_id, 'withdrawn', userId, null);
    await this.audit(userId, 'application.withdrawn', id, {});
  }

  private async close(id: string, orgId: string | null, status: 'withdrawn' | 'declined', actor: string, message: string | null) {
    await inTx(this.db, async (tx) => {
      await tx.query(
        `update applications set status = $2, message = coalesce($3, message), decided_by = case when $2 = 'declined' then $4::uuid else decided_by end,
           decided_at = case when $2 = 'declined' then now() else decided_at end, updated_at = now() where id = $1`,
        [id, status, message, actor],
      );
      await tx.query('insert into application_events (application_id, actor, action, note) values ($1, $2, $3, $4)', [id, actor, status, message]);
      // Only an organization nobody has joined yet: never one that was approved.
      if (orgId) await tx.query(`delete from organizations where id = $1 and status = 'applied'`, [orgId]);
    });
  }

  private async events(id: string, staffNames: boolean) {
    const r = await this.db.query(
      `select e.at, e.action, e.note, e.actor, u.name, a.user_id = e.actor as applicant
       from application_events e join applications a on a.id = e.application_id left join users u on u.id = e.actor
       where e.application_id = $1 order by e.at, e.id`,
      [id],
    );
    return r.rows.map((e) => ({
      at: (e.at as Date).toISOString(),
      action: e.action as string,
      note: e.note as string | null,
      // Applicants see "Warrant Desk" for staff; staff see each other's names.
      by: e.applicant ? (e.name as string | null) ?? 'The applicant' : staffNames ? (e.name as string | null) ?? 'Warrant Desk' : 'Warrant Desk',
      applicant: Boolean(e.applicant),
    }));
  }

  private view(a: Row) {
    return {
      id: a.id,
      orgId: a.org_id,
      kind: a.kind,
      status: a.status,
      legalName: a.legal_name,
      country: a.country,
      authorityKind: a.authority_kind,
      registrationNumber: a.registration_number,
      website: a.website,
      independent: a.independent,
      independenceNote: a.independence_note,
      position: a.position,
      workEmail: a.work_email,
      message: a.message,
      sentAt: iso(a.sent_at),
      decidedAt: iso(a.decided_at),
      createdAt: a.created_at.toISOString(),
      updatedAt: a.updated_at.toISOString(),
    };
  }

  async mine(userId: string) {
    const r = await this.db.query('select * from applications where user_id = $1 order by created_at desc', [userId]);
    return { applications: (r.rows as Row[]).map((a) => this.view(a)) };
  }

  async get(userId: string, id: string) {
    const a = await this.own(userId, id);
    return { application: { ...this.view(a), papers: await this.papers(a.org_id, a.kind), events: await this.events(id, false) } };
  }

  // ------------------------------------------------------------ Warrant Desk's staff

  /** Every application that was sent, newest first. Drafts stay with their applicant. */
  async list() {
    const r = await this.db.query(
      `select a.*, u.name as applicant_name, u.email as applicant_email,
              (select count(*)::int from documents d where d.org_id = a.org_id and d.kind = a.kind) as papers,
              (select max(e.at) from application_events e where e.application_id = a.id and e.action = 'opened') as opened_at,
              (select u2.name from application_events e join users u2 on u2.id = e.actor
                where e.application_id = a.id and e.action = 'opened' order by e.at limit 1) as opened_by
       from applications a join users u on u.id = a.user_id
       where a.status <> 'draft' order by coalesce(a.sent_at, a.created_at) desc`,
    );
    const counts: Record<string, number> = { sent: 0, correction: 0, approved: 0, declined: 0, withdrawn: 0 };
    const applications = [];
    for (const a of r.rows) {
      counts[a.status] = (counts[a.status] ?? 0) + 1;
      applications.push({
        ...this.view(a as Row),
        applicant: { name: a.applicant_name as string | null, email: a.applicant_email as string },
        papers: a.papers as number,
        openedAt: iso(a.opened_at),
        openedBy: a.opened_by as string | null,
      });
    }
    // An application withdrawn before it was ever sent was never Warrant Desk's to see.
    return { applications: applications.filter((a) => a.sentAt), counts };
  }

  private async staffRow(id: string): Promise<Row> {
    const a = (await this.db.query(`select * from applications where id = $1 and sent_at is not null`, [id])).rows[0] as Row | undefined;
    if (!a) throw new ApplicationError(404, 'no such application');
    return a;
  }

  /** One application, with what staff need to decide it. The first look by each staff member is recorded. */
  async review(staffId: string, id: string) {
    const a = await this.staffRow(id);
    const seen = await this.db.query(`select 1 from application_events where application_id = $1 and actor = $2 and action = 'opened'`, [id, staffId]);
    if (!seen.rowCount && a.user_id !== staffId) await this.event(id, staffId, 'opened');
    const u = (await this.db.query('select name, email, created_at from users where id = $1', [a.user_id])).rows[0];
    const identity = await this.kyc.status({ userId: a.user_id });
    const others = (
      await this.db.query(
        `select o.legal_name, o.kind, m.role from memberships m join organizations o on o.id = m.org_id where m.user_id = $1 and o.id is distinct from $2 order by o.created_at`,
        [a.user_id, a.org_id],
      )
    ).rows;
    const accredited =
      a.kind === 'authority'
        ? ((await this.db.query(`select count(*)::int as n from organizations where kind = 'authority' and country = $1 and status <> 'applied'`, [a.country])).rows[0].n as number)
        : null;
    return {
      application: {
        ...this.view(a),
        papers: await this.papers(a.org_id, a.kind),
        events: await this.events(id, true),
        applicant: {
          id: a.user_id,
          name: u.name as string | null,
          email: u.email as string,
          signedUpAt: (u.created_at as Date).toISOString(),
          identity: { status: identity.status as string, country: (identity.country as string | null) ?? null, at: iso((identity.reviewed_at as Date | null) ?? null), by: identity.by as string | undefined },
          organizations: others.map((o) => ({ name: o.legal_name as string, kind: o.kind as string, role: o.role as string })),
          emailMatchesSite: emailMatchesSite(a.work_email, a.website),
        },
        sameCountryAuthorities: accredited,
        mine: a.user_id === staffId,
      },
    };
  }

  /** Approves, asks for a correction, or declines. Nobody decides their own application. */
  async decide(staffId: string, id: string, outcome: 'approve' | 'correct' | 'decline', message?: string): Promise<{ orgId: string | null }> {
    const a = await this.staffRow(id);
    if (a.user_id === staffId) throw new ApplicationError(403, 'another member of staff has to decide your own application');
    if (a.status !== 'sent') throw new ApplicationError(409, a.status === 'correction' ? 'this application is waiting for the applicant to correct it' : 'this application has already been decided');
    const note = message?.trim() || null;
    if (outcome !== 'approve' && !note) throw new ApplicationError(400, outcome === 'correct' ? 'say what needs correcting' : 'give a reason, for the applicant');
    if (outcome === 'decline') {
      await this.close(id, a.org_id, 'declined', staffId, note);
    } else if (outcome === 'correct') {
      await this.db.query(`update applications set status = 'correction', message = $2, updated_at = now() where id = $1`, [id, note]);
      await this.event(id, staffId, 'correction', note);
    } else {
      if (!a.org_id) throw new ApplicationError(409, 'this application has no organization any more');
      await inTx(this.db, async (tx) => {
        const moved = await tx.query(`update organizations set status = 'onboarding' where id = $1 and status = 'applied'`, [a.org_id]);
        if (!moved.rowCount) throw new ApplicationError(409, 'this organization has already been set up');
        await tx.query(`insert into memberships (user_id, org_id, role) values ($1, $2, 'owner') on conflict (user_id, org_id) do update set role = 'owner'`, [a.user_id, a.org_id]);
        await tx.query(`update applications set status = 'approved', message = $2, decided_by = $3, decided_at = now(), updated_at = now() where id = $1`, [id, note, staffId]);
        await tx.query(`insert into application_events (application_id, actor, action, note) values ($1, $2, 'approved', $3)`, [id, staffId, note]);
      });
    }
    await this.audit(staffId, `application.${outcome === 'approve' ? 'approved' : outcome === 'correct' ? 'returned' : 'declined'}`, id, { kind: a.kind, legalName: a.legal_name, ...(note ? { message: note } : {}) });
    await this.notifier.applicationDecided({ id, userId: a.user_id, legalName: a.legal_name, kind: a.kind, outcome, message: note });
    return { orgId: outcome === 'approve' ? a.org_id : null };
  }

  /** Whether this person applied for this organization and may still change its papers. */
  async editableBy(userId: string, orgId: string): Promise<boolean> {
    return Boolean((await this.db.query('select 1 from applications where user_id = $1 and org_id = $2 and status = any($3)', [userId, orgId, EDITABLE])).rowCount);
  }
}
