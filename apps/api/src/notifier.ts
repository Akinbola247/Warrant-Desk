/**
 * Email and in-app notices. Chain events come from the archive. Identity and
 * business-review results are recorded when those decisions land.
 *
 * A confidential transfer's amount is not in the email. Deposit and withdrawal
 * amounts are already public on the ledger, so those emails include them.
 */
import type { ChainEvent } from '@warrant-desk/chain';
import type { Db } from './db.js';
import { subjectKeys } from './self.js';
import type { Mailer } from './mailer.js';

const KIND_LABEL: Record<number, string> = {
  0: 'a tax authority',
  1: 'a financial regulator',
  2: 'a court',
  3: 'a law-enforcement agency',
};

const day = (unix: unknown) => new Date(Number(unix) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** A warrant's period in words. Its end is exclusive: the last day covered is the one before. */
const period = (from: unknown, to: unknown) => `${day(from)} to ${day(Number(to) - 1)}`;
const ADDRESS = /^[GC][A-Z2-7]{55}$/;

/** 7-decimal USDC, trailing zeros trimmed. */
export function formatUsdc(amount: bigint): string {
  const scale = 10_000_000n;
  const negative = amount < 0n;
  const v = negative ? -amount : amount;
  const whole = v / scale;
  const frac = (v % scale).toString().padStart(7, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${frac ? `.${frac}` : ''} USDC`;
}

interface Person {
  id: string;
  email: string;
}

interface Notice {
  people: Person[];
  kind: string;
  title: string;
  body: string;
  eventId?: string;
  dedupe?: string;
}

export class Notifier {
  constructor(
    private readonly db: Db,
    private readonly mailer: Mailer,
    private readonly registryId: string,
    private readonly tokenId: string,
    private readonly appOrigin: string,
    /** The policy contract, whose deny list blocks accounts. */
    private readonly policyId?: string,
  ) {}

  /** Archive listener. */
  onEvents = async (events: ChainEvent[]): Promise<void> => {
    for (const e of events) {
      for (const notice of await this.noticesFor(e)) await this.deliver(notice);
    }
  };

  /** After Self reports a person's identity result. */
  async identityResult(externalUserId: string): Promise<void> {
    const v = (
      await this.db.query(
        `select v.status, v.reason, v.user_id, u.email,
                coalesce(v.review->>'verification_id', v.session_id, '') as attempt from verifications v
         join users u on u.id = v.user_id where v.external_user_id = any($1) and v.user_id is not null`,
        [subjectKeys(externalUserId)],
      )
    ).rows[0];
    if (!v) return;
    const link = `${this.appOrigin}/verify`;
    const copy: Record<string, [string, string] | undefined> = {
      approved: ['Your identity was verified', `You are verified, so your personal account has no monthly limit.\n\nDetails: ${link}`],
      retry: ['Your identity check needs another try', `${v.reason ?? 'The check could not be completed.'}\n\nDetails: ${link}`],
      rejected: ['Your identity check was not accepted', `${v.reason ?? 'This document cannot be used.'}\n\nDetails: ${link}`],
      on_hold: ['Your identity check needs a review', `${v.reason ?? 'We could not read the country from your document.'}\n\nDetails: ${link}`],
    };
    const msg = copy[v.status as string];
    if (!msg) return;
    await this.deliver({
      people: [{ id: v.user_id, email: v.email }],
      kind: `identity_${v.status}`,
      title: msg[0],
      body: msg[1],
      // One notice per check: Self redelivers, and a person may try again.
      dedupe: `identity:${externalUserId}:${v.status}:${v.attempt}`,
    });
  }

  /** After the operator decides a business verification. */
  async businessDecision(orgId: string, approve: boolean, note?: string, at = new Date()): Promise<void> {
    const org = (await this.db.query('select legal_name from organizations where id = $1', [orgId])).rows[0];
    if (!org) return;
    const people = await this.orgAdmins(orgId);
    const link = `${this.appOrigin}/home`;
    const title = approve ? `${org.legal_name} was verified` : `${org.legal_name} needs a correction`;
    const body = approve
      ? `${org.legal_name} is verified. There is no monthly limit on moving money in or out any more.\n\nDetails: ${link}`
      : `Please correct the business details and send them again. Note from Warrant Desk: ${note ?? 'Check that the details match the register.'}\n\nDetails: ${link}`;
    await this.deliver({
      people,
      kind: approve ? 'business_approved' : 'business_returned',
      title,
      body,
      // A business may be sent back more than once, and each time matters.
      dedupe: approve ? `business:${orgId}:approved` : `business:${orgId}:returned:${at.getTime()}`,
    });
  }

  /** Warrant Desk's staff hear about an application that was sent, or sent again. */
  async applicationSent(a: { id: string; legalName: string; kind: 'authority' | 'custodian'; again: boolean }, at = new Date()): Promise<void> {
    const op = (await this.db.query(`select id from organizations where kind = 'operator' limit 1`)).rows[0];
    const link = op ? `${this.appOrigin}/operator/${op.id}/applications/${a.id}` : `${this.appOrigin}/home`;
    await this.deliver({
      people: await this.kindAdmins('operator'),
      kind: 'application_sent',
      title: `${a.again ? 'Corrected application' : 'New application'}: ${a.legalName}`,
      body: `${a.legalName} ${a.again ? 'sent its corrected application' : 'applied to join'} as ${a.kind === 'authority' ? 'an authority' : 'a custodian'}. Review it: ${link}`,
      dedupe: `application:${a.id}:sent:${at.getTime()}`,
    });
  }

  /** The applicant hears what Warrant Desk decided. */
  async applicationDecided(a: { id: string; userId: string; legalName: string; kind: 'authority' | 'custodian'; outcome: 'approve' | 'correct' | 'decline'; message: string | null }, at = new Date()): Promise<void> {
    const person = (await this.db.query('select id, email from users where id = $1', [a.userId])).rows[0] as Person | undefined;
    if (!person) return;
    const link = `${this.appOrigin}/applications/${a.id}`;
    const note = a.message ? `\n\nFrom Warrant Desk: ${a.message}` : '';
    const next = a.kind === 'authority'
      ? 'Next, create its account. Warrant Desk then asks the custodians to accredit it.'
      : 'Next, create its account and switch on its node. Warrant Desk then offers it a seat on the council.';
    const copy = {
      approve: [`${a.legalName} was approved`, `${a.legalName} is now on Warrant Desk, and you are its owner. ${next}${note}\n\nDetails: ${link}`],
      correct: [`${a.legalName}: one correction needed`, `Warrant Desk asks for a correction before it can decide.${note}\n\nCorrect it and send it again: ${link}`],
      decline: [`${a.legalName} was not approved`, `Warrant Desk did not approve this application. Its papers have been deleted.${note}\n\nDetails: ${link}`],
    }[a.outcome];
    await this.deliver({
      people: [person],
      kind: `application_${a.outcome === 'approve' ? 'approved' : a.outcome === 'correct' ? 'returned' : 'declined'}`,
      title: copy[0],
      body: copy[1],
      dedupe: `application:${a.id}:${a.outcome}:${at.getTime()}`,
    });
  }

  /**
   * Custodians hear about an order that was added after its warrant was
   * filed. One added while filing needs no second message.
   */
  async orderAdded(warrants: { id: number; filedAt: string }[], now = Date.now()): Promise<void> {
    for (const w of warrants) {
      if (now - Date.parse(w.filedAt) < 10 * 60_000) continue;
      await this.deliver({
        people: await this.kindAdmins('custodian'),
        kind: 'order_added',
        title: `The signed order for warrant #${w.id} was added`,
        body: `You can now open it in Warrant Desk and check it before you vote.\n\nDetails: ${this.appOrigin}/home`,
        dedupe: `order:${w.id}`,
      });
    }
  }

  /** A custodian cannot open the signed order behind a warrant and asks the authority to share it. */
  async orderRequested(r: {
    id: string; told: Person[]; custodian: string; sent: boolean; authorityOrgId: string;
    warrant: { id: number; reference: string }; automatic?: boolean;
  }): Promise<void> {
    const link = `${this.appOrigin}/org/${r.authorityOrgId}/warrants/${r.warrant.id}`;
    await this.deliver({
      people: r.told,
      kind: 'order_requested',
      title: r.automatic ? `${r.custodian} needs the signed order of warrant #${r.warrant.id}` : `${r.custodian} asks for the signed order of warrant #${r.warrant.id}`,
      body: (r.automatic
        ? `${r.custodian}, a custodian, set up its passkey after you sent the signed order for warrant #${r.warrant.id} (reference ${r.warrant.reference}), so it has no copy yet.\n\n`
        : `${r.custodian}, a custodian, cannot open the signed order for warrant #${r.warrant.id} (reference ${r.warrant.reference}) and needs it to decide.\n\n`)
        + (r.sent
          ? 'Sign in to Warrant Desk with your passkey: your browser shares it with them by itself. Your passkey gives the file to the custodians only, and Warrant Desk cannot open it.'
          : 'It was not sent in Warrant Desk. Open the warrant and choose the exact file you filed with. It is encrypted on your device, and only the custodians can open it.')
        + `\n\nOpen the warrant: ${link}`,
      dedupe: `order-request:${r.id}`,
    });
  }

  /** The authority shared the order a custodian asked for. */
  async orderShared(answered: { warrantId: number; custodianOrgId: string; authority?: string; person?: Person }[]): Promise<void> {
    for (const a of answered) {
      if (!a.person) continue;
      await this.deliver({
        people: [a.person],
        kind: 'order_shared',
        title: `The signed order for warrant #${a.warrantId} was shared with you`,
        body: `${a.authority ?? 'The authority'} shared it, as you asked. You can open it now and check it before you vote.\n\nOpen the warrant: ${this.appOrigin}/org/${a.custodianOrgId}/review/${a.warrantId}`,
        dedupe: `order-shared:${this.registryId}:${a.warrantId}:${a.custodianOrgId}`,
      });
    }
  }

  /** An authority asked Warrant Desk to block the account named in its warrant. */
  async blockRequested(r: { id: string; authority: string; account: string; reason: string; warrant: { id: number; reference: string } }): Promise<void> {
    const op = (await this.db.query(`select id from organizations where kind = 'operator' limit 1`)).rows[0];
    await this.deliver({
      people: await this.kindAdmins('operator'),
      kind: 'block_requested',
      title: `${r.authority} asks you to block an account`,
      body: `${r.authority} asks Warrant Desk to block ${r.account}, the account named in its warrant #${r.warrant.id} (reference ${r.warrant.reference}).\n\n`
        + `Reason they propose for the public record: ${r.reason}\n\n`
        + `Only you can block it. Read the request, then block the account or decline with an answer: ${this.appOrigin}${op ? `/operator/${op.id}/enforcement?tab=requests` : '/home'}`,
      dedupe: `block-request:${r.id}`,
    });
  }

  /** The operator decided an authority's request to block an account. */
  async blockDecided(people: Person[], r: { id: string; authorityOrgId: string; warrantId: number; account: string; outcome: string | null; answer: string | null }): Promise<void> {
    if (r.outcome !== 'blocked' && r.outcome !== 'declined') return;
    const link = `${this.appOrigin}/org/${r.authorityOrgId}/warrants/${r.warrantId}`;
    await this.deliver({
      people,
      kind: 'block_decided',
      title: r.outcome === 'blocked' ? `The account in warrant #${r.warrantId} is blocked` : `Warrant Desk did not block the account in warrant #${r.warrantId}`,
      body: (r.outcome === 'blocked'
        ? `As you asked, ${r.account} is blocked. It cannot send, receive, move money in or withdraw. The block and its reason are on the public record.`
        : `Warrant Desk declined your request to block ${r.account}.\n\nTheir answer: ${r.answer ?? ''}`)
        + `\n\nOpen the warrant: ${link}`,
      dedupe: `block-decided:${r.id}`,
    });
  }

  private async noticesFor(e: ChainEvent): Promise<Notice[]> {
    if (e.contractId === this.tokenId) return this.paymentNotices(e);
    if (this.policyId && e.contractId === this.policyId) return this.policyNotices(e);
    if (e.contractId === this.registryId) return this.registryNotices(e);
    return [];
  }

  private async paymentNotices(e: ChainEvent): Promise<Notice[]> {
    const home = `${this.appOrigin}/home`;
    const amount = (e.data as { amount?: bigint | string }).amount;
    const usdc = amount === undefined ? undefined : formatUsdc(BigInt(amount));
    if (e.name === 'deposit') {
      const to = String(e.topics[1] ?? '');
      if (!ADDRESS.test(to) || !usdc) return [];
      return [{
        people: await this.accountPeople(to),
        kind: 'deposit',
        title: `${usdc} was deposited`,
        body: `${usdc} arrived in your account. Open Warrant Desk and confirm to make it private and ready to spend.\n\nDetails: ${home}`,
        eventId: e.id,
      }];
    }
    if (e.name === 'withdraw') {
      const from = String(e.topics[0] ?? '');
      if (!ADDRESS.test(from) || !usdc) return [];
      return [{
        people: await this.accountPeople(from),
        kind: 'withdraw',
        title: `You withdrew ${usdc}`,
        body: `${usdc} moved from your private balance to a public Stellar account.\n\nDetails: ${home}`,
        eventId: e.id,
      }];
    }
    if (e.name === 'transfer') {
      const from = String(e.topics[0] ?? '');
      const to = String(e.topics[1] ?? '');
      const out: Notice[] = [];
      if (ADDRESS.test(from)) {
        out.push({
          people: await this.accountPeople(from),
          kind: 'payment_sent',
          title: 'You sent a private payment',
          body: `A private payment left your account. The amount is not in this email or on the public ledger. Open Warrant Desk to see it.\n\nDetails: ${home}`,
          eventId: e.id,
        });
      }
      if (ADDRESS.test(to)) {
        out.push({
          people: await this.accountPeople(to),
          kind: 'payment_received',
          title: 'You received a private payment',
          body: `A private payment arrived. The amount is not in this email. Open Warrant Desk to see it and add it to what you can spend.\n\nDetails: ${home}`,
          eventId: e.id,
        });
      }
      return out;
    }
    return [];
  }

  private async policyNotices(e: ChainEvent): Promise<Notice[]> {
    if (e.name !== 'account_denied' && e.name !== 'account_undenied') return [];
    const data = e.data as { account?: string; reason?: string };
    const account = String(e.topics[0] ?? data.account ?? '');
    if (!ADDRESS.test(account)) return [];
    const reason = String(data.reason ?? '');
    const blocked = e.name === 'account_denied';
    return [{
      people: await this.accountPeople(account),
      kind: blocked ? 'account_blocked' : 'account_unblocked',
      title: blocked ? 'Your Warrant Desk account is blocked' : 'Your Warrant Desk account can be used again',
      body: (blocked
        ? 'Warrant Desk blocked your account. Until it is unblocked you cannot send, receive, move money in or withdraw. Your balance stays where it is.'
        : 'Warrant Desk lifted the block on your account. You can send, receive, move money in and withdraw again.')
        + `\n\nThe reason on the public record: ${reason}\n\nDetails: ${this.appOrigin}/home`,
      eventId: e.id,
    }];
  }

  private async registryNotices(e: ChainEvent): Promise<Notice[]> {
    const home = `${this.appOrigin}/home`;
    const council = `${this.appOrigin}/home`;
    if (e.name === 'custodian_seated') {
      const account = String((e.data as { account?: string }).account ?? '');
      const seat = String(e.topics[0] ?? '');
      const name = String((e.data as { name?: string }).name ?? 'Your organization');
      if (!ADDRESS.test(account)) return [];
      return [{
        people: await this.accountPeople(account),
        kind: 'custodian_seated',
        title: `${name} has a seat on the council`,
        body: `${name} now holds seat ${seat}. There is nothing more to accept. Keep your node online: once all three seats are filled, the nodes create the key together.\n\nDetails: ${council}`,
        eventId: e.id,
      }];
    }
    if (e.name === 'network_activated') {
      return [{
        people: await this.kindAdmins('custodian'),
        kind: 'network_activated',
        title: 'The council is active',
        body: `All three custodians have a seat and hold their part of the key. Warrants can now be decided.\n\nDetails: ${council}`,
        eventId: e.id,
      }];
    }
    if (e.name === 'proposal_created') {
      const id = String(e.topics[0] ?? '');
      return [{
        people: await this.kindAdmins('custodian'),
        kind: 'proposal_opened',
        title: `Proposal #${id} needs a vote`,
        body: `Warrant Desk proposed a change to the council or its rules. It passes when two of the three custodians approve.\n\nDetails: ${council}`,
        eventId: e.id,
      }];
    }
    if (e.name === 'proposal_executed') {
      const id = String(e.topics[0] ?? '');
      return [{
        people: [...await this.kindAdmins('custodian'), ...await this.kindAdmins('operator')],
        kind: 'proposal_executed',
        title: `Proposal #${id} took effect`,
        body: `The change in proposal #${id} has been applied.\n\nDetails: ${council}`,
        eventId: e.id,
      }];
    }
    return this.warrantNotices(e, home);
  }

  private async warrantNotices(e: ChainEvent, link: string): Promise<Notice[]> {
    const id = String(e.topics[0]);
    const f = await this.filed(id);
    const requesterKind = f ? KIND_LABEL[Number(f.data.kind)] ?? 'an authority' : 'an authority';
    const covering = f ? period(f.data.from, f.data.to) : 'a period';
    const access = `${this.appOrigin}/access`;
    const out: Notice[] = [];

    if (e.name === 'warrant_filed') {
      const subject = e.topics[1] as [string, string] | undefined;
      out.push({
        people: await this.kindAdmins('custodian'),
        kind: 'warrant_to_review',
        title: `Warrant #${id} needs a decision`,
        body: subject?.[0] === 'Named'
          ? `Warrant #${id} from ${KIND_LABEL[Number(e.data.kind)] ?? 'an authority'} asks to see one account’s transactions from ${period(e.data.from, e.data.to)}. It needs approval from two of the three custodians.\n\nDetails: ${link}`
          : `Warrant #${id} was filed with delayed notice. The account is hidden from the public for now. It needs approval from two of the three custodians.\n\nDetails: ${link}`,
        eventId: e.id,
      });
      if (subject?.[0] === 'Named' && ADDRESS.test(subject[1])) {
        out.push({
          people: await this.accountPeople(subject[1]),
          kind: 'warrant_filed',
          title: 'A warrant was filed about your account',
          body: `Warrant #${id} from ${KIND_LABEL[Number(e.data.kind)] ?? 'an authority'} asks to see your transactions from ${period(e.data.from, e.data.to)}. Nothing is shared unless two of the three custodians approve it.\n\nDetails: ${access}`,
          eventId: e.id,
        });
      }
      return out;
    }

    if (e.name === 'subject_revealed') {
      const account = String(e.topics[1] ?? '');
      if (!ADDRESS.test(account)) return out;
      out.push({
        people: await this.accountPeople(account),
        kind: 'subject_revealed',
        title: 'You can now see a warrant about your account',
        body: `Warrant #${id} from ${requesterKind}, covering ${covering}, was filed with delayed notice. The delay is over, so you can now read it.\n\nDetails: ${access}`,
        eventId: e.id,
      });
      return out;
    }

    if (e.name === 'warrant_approved' || e.name === 'warrant_rejected' || e.name === 'warrant_disclosed') {
      const account = await this.subjectOf(id);
      const what = {
        warrant_approved: ['was approved by the custodians', 'The authority can now see your transactions from that period, and no others.'],
        warrant_rejected: ['was refused by the custodians', 'Nothing will be shared.'],
        warrant_disclosed: ['was used', 'The authority has received your transactions from that period.'],
      }[e.name];
      if (account) {
        out.push({
          people: await this.accountPeople(account),
          kind: e.name,
          title: `Warrant #${id} ${what[0]}`,
          body: `Warrant #${id} from ${requesterKind}, covering ${covering}, ${what[0]}. ${what[1]}\n\nDetails: ${access}`,
          eventId: e.id,
        });
      }
      const requester = f?.data.requester ? String(f.data.requester) : '';
      if (ADDRESS.test(requester)) {
        const authorityWhat = {
          warrant_approved: `The custodians approved warrant #${id}. You can now open the records for that period.`,
          warrant_rejected: `The custodians rejected warrant #${id}. No records will be shared.`,
          warrant_disclosed: `The records for warrant #${id} are ready to open.`,
        }[e.name];
        out.push({
          people: await this.accountPeople(requester),
          kind: `${e.name}_authority`,
          title: `Warrant #${id} ${what[0]}`,
          body: `${authorityWhat}\n\nDetails: ${link}`,
          eventId: e.id,
        });
      }
    }
    return out;
  }

  private async filed(warrantId: string) {
    const r = await this.db.query(
      `select data from events where contract_id = $1 and name = 'warrant_filed' and data->'topics'->>0 = $2`,
      [this.registryId, warrantId],
    );
    return r.rows[0]?.data as { topics: [string, [string, string]]; data: Record<string, string> } | undefined;
  }

  /** The account a warrant names, once it is public. */
  private async subjectOf(warrantId: string): Promise<string | undefined> {
    const f = await this.filed(warrantId);
    if (f?.topics[1]?.[0] === 'Named') return f.topics[1][1];
    const r = await this.db.query(
      `select data->'topics'->>1 as subject from events where contract_id = $1 and name = 'subject_revealed' and data->'topics'->>0 = $2`,
      [this.registryId, warrantId],
    );
    return r.rows[0]?.subject;
  }

  private async accountPeople(address: string): Promise<Person[]> {
    const r = await this.db.query(
      `select u.id, u.email from accounts a join users u on u.id = a.user_id where a.address = $1
       union
       select u.id, u.email from accounts a join memberships m on m.org_id = a.org_id join users u on u.id = m.user_id
       where a.address = $1 and m.role in ('owner', 'admin')`,
      [address],
    );
    return r.rows;
  }

  private async kindAdmins(kind: 'custodian' | 'operator'): Promise<Person[]> {
    const r = await this.db.query(
      `select distinct u.id, u.email from organizations o
       join memberships m on m.org_id = o.id and m.role in ('owner', 'admin')
       join users u on u.id = m.user_id
       where o.kind = $1`,
      [kind],
    );
    return r.rows;
  }

  private orgAdmins(orgId: string): Promise<Person[]> {
    return this.db
      .query(
        `select u.id, u.email from memberships m join users u on u.id = m.user_id
         where m.org_id = $1 and m.role in ('owner', 'admin')`,
        [orgId],
      )
      .then((r) => r.rows);
  }

  private async deliver(n: Notice): Promise<void> {
    const seen = new Set<string>();
    for (const u of n.people) {
      if (seen.has(u.id)) continue;
      seen.add(u.id);
      const ins = await this.db.query(
        `insert into notifications (user_id, kind, title, body, event_id, dedupe) values ($1,$2,$3,$4,$5,$6)
         on conflict do nothing returning id`,
        [u.id, n.kind, n.title, n.body, n.eventId ?? null, n.dedupe ?? null],
      );
      if (!ins.rowCount || !this.mailer.configured) continue;
      try {
        await this.mailer.send({ to: u.email, subject: n.title, text: n.body });
        await this.db.query('update notifications set emailed_at = now() where id = $1', [ins.rows[0].id]);
      } catch {
        // The in-app notice stands; email is retried by `retryEmails`.
      }
    }
  }

  /** Emails notices whose first delivery failed. */
  async retryEmails(): Promise<void> {
    if (!this.mailer.configured) return;
    const r = await this.db.query(
      `select n.id, n.title, n.body, u.email from notifications n join users u on u.id = n.user_id
       where n.emailed_at is null and n.created_at > now() - interval '3 days' limit 50`,
    );
    for (const n of r.rows) {
      await this.mailer.send({ to: n.email, subject: n.title, text: n.body });
      await this.db.query('update notifications set emailed_at = now() where id = $1', [n.id]);
    }
  }
}
