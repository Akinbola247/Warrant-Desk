/**
 * Holder notices: "who looked at my money". When the archive sees a warrant
 * event about an account, the account's owner is told, in the app and by
 * email. Sealed warrants say nothing until their subject is revealed.
 */
import type { ChainEvent } from '@warrant-desk/chain';
import type { Db } from './db.js';
import type { Mailer } from './mailer.js';

const KIND_LABEL: Record<number, string> = {
  0: 'a tax authority',
  1: 'a financial regulator',
  2: 'a court',
  3: 'a law-enforcement agency',
};

const day = (unix: unknown) => new Date(Number(unix) * 1000).toISOString().slice(0, 10);

interface Notice {
  account: string;
  warrantId: string;
  kind: string;
  title: string;
  body: string;
}

export class Notifier {
  constructor(
    private readonly db: Db,
    private readonly mailer: Mailer,
    private readonly registryId: string,
    private readonly appOrigin: string,
  ) {}

  /** Archive listener. */
  onEvents = async (events: ChainEvent[]): Promise<void> => {
    for (const e of events) {
      if (e.contractId !== this.registryId) continue;
      const notice = await this.noticeFor(e);
      if (notice) await this.deliver(notice, e.id);
    }
  };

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

  private async noticeFor(e: ChainEvent): Promise<Notice | undefined> {
    const id = String(e.topics[0]);
    const f = await this.filed(id);
    const requester = f ? KIND_LABEL[Number(f.data.kind)] ?? 'an authority' : 'an authority';
    const period = f ? `${day(f.data.from)} to ${day(f.data.to)}` : 'a period';
    const link = `${this.appOrigin}/access`;
    switch (e.name) {
      case 'warrant_filed': {
        const subject = e.topics[1] as [string, string];
        if (subject[0] !== 'Named') return undefined;
        return {
          account: subject[1], warrantId: id, kind: 'warrant_filed',
          title: `A warrant was filed about your account`,
          body: `Warrant #${id} from ${KIND_LABEL[Number(e.data.kind)] ?? 'an authority'} asks to see your transactions from ${day(e.data.from)} to ${day(e.data.to)}. Two of the three custodians must approve it before anything is disclosed.\n\nDetails: ${link}`,
        };
      }
      case 'subject_revealed':
        return {
          account: String(e.topics[1]), warrantId: id, kind: 'subject_revealed',
          title: `A sealed warrant about your account was unsealed`,
          body: `Warrant #${id} from ${requester}, covering ${period}, was filed under seal and has now been unsealed.\n\nDetails: ${link}`,
        };
      case 'warrant_approved':
      case 'warrant_rejected':
      case 'warrant_disclosed': {
        const account = await this.subjectOf(id);
        if (!account) return undefined; // still sealed
        const what = {
          warrant_approved: ['was approved by the custodians', 'The authority may now receive the disclosure for that period only.'],
          warrant_rejected: ['was rejected by the custodians', 'Nothing will be disclosed.'],
          warrant_disclosed: ['was carried out', 'Your transactions from that period were disclosed to the authority.'],
        }[e.name];
        return {
          account, warrantId: id, kind: e.name,
          title: `Warrant #${id} ${what[0]}`,
          body: `Warrant #${id} from ${requester}, covering ${period}, ${what[0]}. ${what[1]}\n\nDetails: ${link}`,
        };
      }
      default:
        return undefined;
    }
  }

  private async deliver(n: Notice, eventId: string): Promise<void> {
    const owners = await this.db.query(
      `select u.id, u.email from accounts a join users u on u.id = a.user_id where a.address = $1
       union
       select u.id, u.email from accounts a join memberships m on m.org_id = a.org_id join users u on u.id = m.user_id
       where a.address = $1 and m.role in ('owner', 'admin')`,
      [n.account],
    );
    for (const u of owners.rows) {
      const ins = await this.db.query(
        `insert into notifications (user_id, kind, title, body, event_id) values ($1,$2,$3,$4,$5)
         on conflict (user_id, kind, event_id) do nothing returning id`,
        [u.id, n.kind, n.title, n.body, eventId],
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
