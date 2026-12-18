/**
 * Requests from an authority to block the account named in one of its
 * warrants. Blocking stays with the operator's compliance desk, which puts
 * the account on the policy's deny list with a public reason. A request
 * gives nothing by itself, and the operator may decline it with an answer.
 */
import type { Db } from './db.js';
import type { RegistryView, WarrantView } from './registryView.js';

const ACTING = ['owner', 'admin', 'officer'];
/** A warrant still standing: filed and not refused, withdrawn or run out. */
const STANDING = ['pending', 'approved', 'disclosed'];

export class BlockError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface BlockRequest {
  id: string;
  warrantId: number;
  account: string;
  authorityOrgId: string;
  authority: string;
  reason: string;
  note: string | null;
  requestedBy: string | null;
  requestedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  outcome: 'blocked' | 'declined' | 'withdrawn' | null;
  answer: string | null;
  tx: string | null;
}

interface Person {
  id: string;
  email: string;
}

export class BlockRequests {
  constructor(
    private readonly db: Db,
    private readonly view: RegistryView,
  ) {}

  private async warrant(warrantId: number) {
    const w = (await this.view.warrants()).find((x) => x.id === warrantId);
    if (!w) throw new BlockError(404, 'no such warrant');
    const authority = (await this.db.query(
      `select o.id, o.legal_name from accounts a join organizations o on o.id = a.org_id where a.address = $1 and o.kind = 'authority'`,
      [w.requester],
    )).rows[0] as { id: string; legal_name: string } | undefined;
    if (!authority) throw new BlockError(404, 'the authority that filed this warrant is not on Warrant Desk');
    return { w, authority };
  }

  private async acting(userId: string, orgId: string) {
    const r = await this.db.query('select role from memberships where user_id = $1 and org_id = $2', [userId, orgId]);
    return ACTING.includes(r.rows[0]?.role ?? '');
  }

  private async rows(where: string, args: unknown[]): Promise<BlockRequest[]> {
    const r = await this.db.query(
      `select b.*, o.legal_name as authority, ru.name as requester_name, du.name as decider_name
       from block_requests b join organizations o on o.id = b.authority_org_id
       left join users ru on ru.id = b.requested_by left join users du on du.id = b.decided_by
       where b.registry = $1 and ${where} order by b.decided_at is not null, b.created_at desc`,
      [this.view.registry, ...args],
    );
    return r.rows.map((x) => ({
      id: x.id,
      warrantId: Number(x.warrant_id),
      account: x.account,
      authorityOrgId: x.authority_org_id,
      authority: x.authority,
      reason: x.reason,
      note: x.note,
      requestedBy: x.requester_name,
      requestedAt: (x.created_at as Date).toISOString(),
      decidedAt: x.decided_at ? (x.decided_at as Date).toISOString() : null,
      decidedBy: x.decider_name,
      outcome: x.outcome,
      answer: x.answer,
      tx: x.tx,
    }));
  }

  /** The account a warrant names on the public record, if it does. */
  static account(w: WarrantView): string | undefined {
    return w.subject.named ?? w.revealed;
  }

  /**
   * Someone acting for the authority that filed a standing warrant asks for
   * its account to be blocked. One open request per warrant.
   */
  async ask(userId: string, warrantId: number, reason: string, note: string | undefined) {
    const { w, authority } = await this.warrant(warrantId);
    if (!(await this.acting(userId, authority.id))) {
      throw new BlockError(403, 'only owners, admins and officers of the authority that filed this warrant can ask for a block');
    }
    if (!STANDING.includes(w.status)) throw new BlockError(409, `this warrant was ${w.status}. To ask for a block, file a new warrant`);
    const account = BlockRequests.account(w);
    if (!account) {
      throw new BlockError(409, 'the public record hides this account, and a block is public. Tell the holder from the warrant first, then ask');
    }
    if ((await this.view.denyList()).some((d) => d.account === account)) throw new BlockError(409, 'this account is already blocked');
    try {
      const r = await this.db.query(
        `insert into block_requests (registry, warrant_id, account, authority_org_id, requested_by, reason, note)
         values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [this.view.registry, warrantId, account, authority.id, userId, reason, note || null],
      );
      return { id: r.rows[0].id as string, warrant: w, account, authority: authority.legal_name, authorityOrgId: authority.id, reason };
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new BlockError(409, 'a request for this warrant is already waiting for Warrant Desk');
      throw err;
    }
  }

  /** Every request about one warrant, for the authority that filed it. */
  async forWarrant(userId: string, warrantId: number) {
    const { authority } = await this.warrant(warrantId);
    if (!(await this.acting(userId, authority.id))) throw new BlockError(404, 'no such warrant');
    return this.rows('b.warrant_id = $2', [warrantId]);
  }

  /** The authority takes back a request the operator has not decided. */
  async withdraw(userId: string, id: string) {
    const r = (await this.db.query('select authority_org_id from block_requests where id = $1 and registry = $2', [id, this.view.registry])).rows[0];
    if (!r || !(await this.acting(userId, r.authority_org_id))) throw new BlockError(404, 'no such request');
    const u = await this.db.query(
      `update block_requests set decided_at = now(), decided_by = $2, outcome = 'withdrawn' where id = $1 and decided_at is null`,
      [id, userId],
    );
    if (!u.rowCount) throw new BlockError(409, 'Warrant Desk has already decided this request');
  }

  /** For the operator: open requests first, then those decided in the last 90 days. */
  async all() {
    return this.rows(`(b.decided_at is null or b.decided_at > now() - interval '90 days')`, []);
  }

  async get(id: string) {
    const [r] = await this.rows('b.id = $2', [id]);
    if (!r) throw new BlockError(404, 'no such request');
    return r;
  }

  /** Records the operator's decision on an open request. */
  async decide(id: string, userId: string, d: { outcome: 'blocked'; tx: string } | { outcome: 'declined'; answer: string }) {
    const u = await this.db.query(
      `update block_requests set decided_at = now(), decided_by = $2, outcome = $3, answer = $4, tx = $5 where id = $1 and decided_at is null`,
      [id, userId, d.outcome, d.outcome === 'declined' ? d.answer : null, d.outcome === 'blocked' ? d.tx : null],
    );
    if (!u.rowCount) throw new BlockError(409, 'this request has already been decided or withdrawn');
    return this.get(id);
  }

  /** An account was blocked some other way: every open request for it is answered. */
  async settle(account: string, userId: string, tx: string) {
    const r = await this.db.query(
      `update block_requests set decided_at = now(), decided_by = $3, outcome = 'blocked', tx = $4
       where registry = $1 and account = $2 and decided_at is null returning id`,
      [this.view.registry, account, userId, tx],
    );
    return Promise.all(r.rows.map((x) => this.get(x.id)));
  }

  /** Whom to tell about a request: who asked, and the authority's owners and admins. */
  async authorityPeople(req: BlockRequest): Promise<Person[]> {
    const r = await this.db.query(
      `select u.id, u.email from users u where u.id = (select requested_by from block_requests where id = $1)
       union
       select u.id, u.email from memberships m join users u on u.id = m.user_id where m.org_id = $2 and m.role in ('owner', 'admin')`,
      [req.id, req.authorityOrgId],
    );
    return r.rows;
  }
}
