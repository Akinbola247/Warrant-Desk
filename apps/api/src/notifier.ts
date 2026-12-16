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

const day = (unix: unknown) => new Date(Number(unix) * 1000).toISOString().slice(0, 10);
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
        `select v.status, v.reason, v.user_id, u.email from verifications v
         join users u on u.id = v.user_id where v.external_user_id = any($1) and v.user_id is not null`,
        [subjectKeys(externalUserId)],
      )
    ).rows[0];
    if (!v) return;
    const link = `${this.appOrigin}/verify`;
    const copy: Record<string, [string, string] | undefined> = {
      approved: ['Your identity was verified', `Warrant Desk accepted your identity check.\n\nDetails: ${link}`],
      retry: ['Your identity check needs another try', `${v.reason ?? 'The check could not be completed.'}\n\nDetails: ${link}`],
      rejected: ['Your identity check was not accepted', `${v.reason ?? 'This document cannot be used.'}\n\nDetails: ${link}`],
      on_hold: ['Your identity check needs a review', `${v.reason ?? 'A country could not be read from the document.'}\n\nDetails: ${link}`],
    };
    const msg = copy[v.status as string];
    if (!msg) return;
    await this.deliver({
      people: [{ id: v.user_id, email: v.email }],
      kind: `identity_${v.status}`,
      title: msg[0],
      body: msg[1],
      dedupe: `identity:${externalUserId}:${v.status}`,
    });
  }

  /** After the operator decides a business verification. */
  async businessDecision(orgId: string, approve: boolean, note?: string): Promise<void> {
    const org = (await this.db.query('select legal_name from organizations where id = $1', [orgId])).rows[0];
    if (!org) return;
    const people = await this.orgAdmins(orgId);
    const link = `${this.appOrigin}/home`;
    const title = approve ? `${org.legal_name} was verified` : `${org.legal_name} needs a correction`;
    const body = approve
      ? `The operator verified ${org.legal_name}.\n\nDetails: ${link}`
      : `The operator sent ${org.legal_name} back: ${note ?? 'Please correct the submission.'}\n\nDetails: ${link}`;
    await this.deliver({
      people,
      kind: approve ? 'business_approved' : 'business_returned',
      title,
      body,
      dedupe: `business:${orgId}:${approve ? 'approved' : 'returned'}`,
    });
  }

  private async noticesFor(e: ChainEvent): Promise<Notice[]> {
    if (e.contractId === this.tokenId) return this.paymentNotices(e);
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
        body: `${usdc} arrived in your account. Open Warrant Desk to make it spendable.\n\nDetails: ${home}`,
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
        body: `${usdc} left your confidential balance for a public Stellar account.\n\nDetails: ${home}`,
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
          title: 'You sent a confidential payment',
          body: `A confidential payment left your account. The amount is not in this email, and it is not on the public ledger.\n\nDetails: ${home}`,
          eventId: e.id,
        });
      }
      if (ADDRESS.test(to)) {
        out.push({
          people: await this.accountPeople(to),
          kind: 'payment_received',
          title: 'You received a confidential payment',
          body: `A confidential payment arrived. Open your wallet to make it spendable and see the amount. The amount is not in this email.\n\nDetails: ${home}`,
          eventId: e.id,
        });
      }
      return out;
    }
    return [];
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
        title: `${name} is seated`,
        body: `The operator seated ${name} in seat ${seat}. The seat is live. Your node joins key generation once all three seats are filled. There is nothing further to accept.\n\nDetails: ${council}`,
        eventId: e.id,
      }];
    }
    if (e.name === 'network_activated') {
      return [{
        people: await this.kindAdmins('custodian'),
        kind: 'network_activated',
        title: 'The council is active',
        body: `All three custodians are seated and the auditor key was generated. Warrants can now be decided.\n\nDetails: ${council}`,
        eventId: e.id,
      }];
    }
    if (e.name === 'proposal_created') {
      const id = String(e.topics[0] ?? '');
      return [{
        people: await this.kindAdmins('custodian'),
        kind: 'proposal_opened',
        title: `Proposal #${id} needs a vote`,
        body: `A council proposal is open. Two of the three custodians decide it.\n\nDetails: ${council}`,
        eventId: e.id,
      }];
    }
    if (e.name === 'proposal_executed') {
      const id = String(e.topics[0] ?? '');
      return [{
        people: [...await this.kindAdmins('custodian'), ...await this.kindAdmins('operator')],
        kind: 'proposal_executed',
        title: `Proposal #${id} took effect`,
        body: `Proposal #${id} was executed.\n\nDetails: ${council}`,
        eventId: e.id,
      }];
    }
    return this.warrantNotices(e, home);
  }

  private async warrantNotices(e: ChainEvent, link: string): Promise<Notice[]> {
    const id = String(e.topics[0]);
    const f = await this.filed(id);
    const requesterKind = f ? KIND_LABEL[Number(f.data.kind)] ?? 'an authority' : 'an authority';
    const period = f ? `${day(f.data.from)} to ${day(f.data.to)}` : 'a period';
    const access = `${this.appOrigin}/access`;
    const out: Notice[] = [];

    if (e.name === 'warrant_filed') {
      const subject = e.topics[1] as [string, string] | undefined;
      out.push({
        people: await this.kindAdmins('custodian'),
        kind: 'warrant_to_review',
        title: `Warrant #${id} needs a decision`,
        body: subject?.[0] === 'Named'
          ? `Warrant #${id} from ${KIND_LABEL[Number(e.data.kind)] ?? 'an authority'} asks to see transactions from ${day(e.data.from)} to ${day(e.data.to)}. Two custodians decide it.\n\nDetails: ${link}`
          : `A sealed warrant was filed as #${id}. The account stays hidden until it is unsealed. Two custodians decide it.\n\nDetails: ${link}`,
        eventId: e.id,
      });
      if (subject?.[0] === 'Named' && ADDRESS.test(subject[1])) {
        out.push({
          people: await this.accountPeople(subject[1]),
          kind: 'warrant_filed',
          title: 'A warrant was filed about your account',
          body: `Warrant #${id} from ${KIND_LABEL[Number(e.data.kind)] ?? 'an authority'} asks to see your transactions from ${day(e.data.from)} to ${day(e.data.to)}. Two of the three custodians must approve it before anything is disclosed.\n\nDetails: ${access}`,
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
        title: 'A sealed warrant about your account was unsealed',
        body: `Warrant #${id} from ${requesterKind}, covering ${period}, was filed under seal and has now been unsealed.\n\nDetails: ${access}`,
        eventId: e.id,
      });
      return out;
    }

    if (e.name === 'warrant_approved' || e.name === 'warrant_rejected' || e.name === 'warrant_disclosed') {
      const account = await this.subjectOf(id);
      const what = {
        warrant_approved: ['was approved by the custodians', 'The authority may now receive the disclosure for that period only.'],
        warrant_rejected: ['was rejected by the custodians', 'Nothing will be disclosed.'],
        warrant_disclosed: ['was carried out', 'Your transactions from that period were disclosed to the authority.'],
      }[e.name];
      if (account) {
        out.push({
          people: await this.accountPeople(account),
          kind: e.name,
          title: `Warrant #${id} ${what[0]}`,
          body: `Warrant #${id} from ${requesterKind}, covering ${period}, ${what[0]}. ${what[1]}\n\nDetails: ${access}`,
          eventId: e.id,
        });
      }
      const requester = f?.data.requester ? String(f.data.requester) : '';
      if (ADDRESS.test(requester)) {
        const authorityWhat = {
          warrant_approved: `The council approved warrant #${id}. You can now request the disclosure for that period.`,
          warrant_rejected: `The council rejected warrant #${id}. Nothing will be disclosed.`,
          warrant_disclosed: `Warrant #${id} was carried out. The disclosure for that period is available.`,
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
