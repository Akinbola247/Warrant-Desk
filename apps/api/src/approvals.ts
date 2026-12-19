/**
 * Calls from an organization's account that need more than one person.
 *
 * A business can ask for two approvals on its payments: its account's team
 * policy then refuses a payment signed by one person alone. The first
 * officer signs as usual and the call waits here; each officer who approves
 * signs the same authorization entry (same nonce, same expiry), and the
 * signatures are merged. Once the team's rule is met, the calls are sent in
 * order through the relayer, by whoever approved last.
 *
 * The chain decides: the API counts signatures only to know when to send,
 * and to show who has approved. A signature that does not verify makes the
 * send fail, and nothing moves.
 *
 * A confidential payment is proved against the balance as it stands, so
 * while one waits nothing else may change that balance: one request that
 * moves money per account, and no other spending from it meanwhile.
 */
import { Address, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { type Need, type Team, addressCredentials, callContexts, meets, mergeSigned, needFor, patiently, peopleSigned, signedBy } from '@warrant-desk/chain';
import type { FastifyBaseLogger } from 'fastify';
import { teamOf } from './access.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { type Call, RelayError, type Relayer } from './relayer.js';

/** How long a request can wait for approval: about a week at five seconds a ledger. */
export const APPROVAL_LEDGERS = 120_960;

export type ApprovalKind = 'pay' | 'withdraw' | 'bank' | 'payroll' | 'team';

export interface Item {
  contract: string;
  fn: string;
  args: string[];
  /** Authorization entries, base64 XDR: the account's, with signatures merged in, and each approving member's own. */
  auth: string[];
  anchor?: { id: string; token: string };
}

export interface ApprovalRow {
  id: string;
  account: string;
  org_id: string;
  created_by: string | null;
  created_at: string;
  kind: ApprovalKind;
  title: string;
  money: boolean;
  items: Item[];
  after: unknown;
  valid_until: string;
  status: 'waiting' | 'sending' | 'sent' | 'failed' | 'cancelled' | 'expired';
  sent: string[];
  error: string | null;
  closed_at: string | null;
}

export class ApprovalError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const WAITING_PAYMENT = 'A payment from this account is waiting for approval. Approve it or cancel it first.';

const decode = (e: string) => xdr.SorobanAuthorizationEntry.fromXDR(e, 'base64');
const addressOf = (e: xdr.SorobanAuthorizationEntry) => {
  const c = addressCredentials(e.credentials);
  return c ? Address.fromScAddress(c.address).toString() : null;
};

/** The account a call spends from, when it moves money: a confidential payment, a withdrawal, a merge or deposit, a USDC transfer. */
export function spendsFrom(cfg: Config, call: Pick<Call, 'contract' | 'fn' | 'args'>): string | null {
  const t = cfg.chain.contracts;
  const moves = (call.contract === t.token && ['deposit', 'merge', 'withdraw', 'confidential_transfer'].includes(call.fn)) || (call.contract === t.usdc && call.fn === 'transfer');
  if (!moves || !call.args[0]) return null;
  try {
    const from = scValToNative(xdr.ScVal.fromXDR(call.args[0], 'base64'));
    return typeof from === 'string' ? from : null;
  } catch {
    return null;
  }
}

export class Approvals {
  private readonly teams = new Map<string, { at: number; team: Promise<Team | null> }>();
  private latest: { at: number; ledger: Promise<number> } | null = null;
  private readonly server: rpc.Server;

  constructor(
    private readonly db: Db,
    private readonly cfg: Config,
    private readonly relayer: Relayer,
    private readonly log: FastifyBaseLogger,
    /** Records what follows once a request's calls have landed, such as a change of access. */
    private readonly afterSent: (row: ApprovalRow) => Promise<void> = async () => undefined,
    private readonly readTeam: (account: string) => Promise<Team | null> = (a) => teamOf(cfg, a),
  ) {
    this.server = new rpc.Server(cfg.chain.rpcUrl);
  }

  /** The account's team, read at most every ten seconds unless `fresh`. */
  team(account: string, fresh = false): Promise<Team | null> {
    const c = this.teams.get(account);
    if (c && !fresh && Date.now() - c.at < 10_000) return c.team;
    const team = this.readTeam(account);
    this.teams.set(account, { at: Date.now(), team });
    team.catch(() => this.teams.delete(account));
    return team;
  }

  /** Forgets the team read for an account whose rules may just have changed. */
  forget(account: string) {
    this.teams.delete(account);
  }

  ledger(): Promise<number> {
    if (this.latest && Date.now() - this.latest.at < 5_000) return this.latest.ledger;
    const ledger = patiently(() => this.server.getLatestLedger()).then((l) => l.sequence);
    this.latest = { at: Date.now(), ledger };
    ledger.catch(() => (this.latest = null));
    return ledger;
  }

  /**
   * What an organization's account needs to sign these entries, when one
   * person is not enough. Null for every other call.
   */
  async needOf(auth: string[]): Promise<(Need & { account: string }) | null> {
    if (!this.cfg.chain.contracts.team) return null;
    const entries = auth.map(decode);
    const addresses = entries.map(addressOf).filter((a): a is string => Boolean(a?.startsWith('C')));
    if (!addresses.length) return null;
    const orgs = (await this.db.query(`select address from accounts where address = any($1) and org_id is not null and status = 'deployed'`, [addresses])).rows.map((r) => r.address as string);
    for (const account of orgs) {
      const team = await this.team(account);
      if (!team) continue;
      const ledger = await this.ledger();
      for (const e of entries) {
        if (addressOf(e) !== account) continue;
        const need = needFor(team, account, callContexts(e.rootInvocation), ledger);
        if (need.people > 1) return { ...need, account };
      }
    }
    return null;
  }

  /** Why this call cannot be made now, if a payment from its account is waiting for approval. */
  async held(call: Pick<Call, 'contract' | 'fn' | 'args'>): Promise<string | null> {
    const from = spendsFrom(this.cfg, call);
    if (!from) return null;
    const r = await this.db.query(`select 1 from approvals where account = $1 and money and status in ('waiting', 'sending')`, [from]);
    return r.rowCount ? WAITING_PAYMENT : null;
  }

  /** How `userId` signs for `account`: as its creator (any passkey on the owner rule), or through their own account on the team. */
  private async identity(userId: string, account: string): Promise<{ admin: boolean; member: string | null }> {
    const r = await this.db.query(
      `select (p.user_id = $2) as admin, (select s.member from account_signers s where s.account = a.address and s.user_id = $2) as member
       from accounts a left join passkeys p on p.credential_id = a.credential_id where a.address = $1`,
      [account, userId],
    );
    return { admin: Boolean(r.rows[0]?.admin), member: (r.rows[0]?.member as string | null) ?? null };
  }

  /** The signatures on `entry` not already on `before` all belong to this person, and there is at least one. */
  private assertOwnSignatures(entry: xdr.SorobanAuthorizationEntry, who: { admin: boolean; member: string | null }, before?: xdr.SorobanAuthorizationEntry) {
    const had = before ? signedBy(before) : { admin: false, members: [] };
    const all = signedBy(entry);
    const s = { admin: all.admin && !had.admin, members: all.members.filter((m) => !had.members.includes(m)) };
    if (!s.admin && !s.members.length) throw new ApprovalError(400, 'the request carries no new signature');
    if ((s.admin && !who.admin) || s.members.some((m) => m !== who.member)) throw new ApprovalError(403, 'a request can carry only your own signature');
  }

  private async rowFor(id: string): Promise<ApprovalRow> {
    const row = (await this.db.query('select * from approvals where id = $1', [id])).rows[0] as ApprovalRow | undefined;
    if (!row) throw new ApprovalError(404, 'no such request');
    return row;
  }

  private async assertMember(userId: string, orgId: string) {
    const r = await this.db.query(`select 1 from memberships where user_id = $1 and org_id = $2 and role in ('owner', 'admin', 'officer')`, [userId, orgId]);
    if (!r.rowCount) throw new ApprovalError(403, 'only officers of this organization can do this');
  }

  /** Splits an item's entries into the account's and the rest, checking there is exactly one for the account. */
  private split(account: string, auth: string[]) {
    const entries = auth.map(decode);
    const mine = entries.filter((e) => addressOf(e) === account);
    if (mine.length !== 1) throw new ApprovalError(400, 'each call needs exactly one entry for the account');
    return { entry: mine[0], others: entries.filter((e) => addressOf(e) !== account) };
  }

  /** Starts a request with the first person's signatures. */
  async create(userId: string, input: { account: string; kind: ApprovalKind; title: string; items: Item[]; after?: unknown }): Promise<ApprovalRow> {
    const acct = (await this.db.query(`select org_id, status from accounts where address = $1`, [input.account])).rows[0];
    if (!acct?.org_id || acct.status !== 'deployed') throw new ApprovalError(400, 'approvals are for an organization’s account');
    await this.assertMember(userId, acct.org_id);
    const team = await this.team(input.account, true);
    if (!team) throw new ApprovalError(400, 'this account has no team, so one person is enough');
    const who = await this.identity(userId, input.account);
    let validUntil = Infinity;
    for (const item of input.items) {
      if (!(await this.relayer.allows(item, userId))) throw new ApprovalError(403, 'this account is not allowed to do that here');
      const { entry } = this.split(input.account, item.auth);
      this.assertOwnSignatures(entry, who);
      validUntil = Math.min(validUntil, addressCredentials(entry.credentials)!.signatureExpirationLedger);
    }
    const ledger = await this.ledger();
    if (validUntil <= ledger + 60) throw new ApprovalError(400, 'these signatures expire too soon to wait for approval; start again');
    const money = input.items.some((i) => spendsFrom(this.cfg, i) === input.account);
    let row: ApprovalRow;
    try {
      row = (
        await this.db.query(
          `insert into approvals (account, org_id, created_by, kind, title, money, items, after, valid_until)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
          [input.account, acct.org_id, userId, input.kind, input.title, money, JSON.stringify(input.items), input.after === undefined ? null : JSON.stringify(input.after), validUntil],
        )
      ).rows[0];
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new ApprovalError(409, WAITING_PAYMENT);
      throw err;
    }
    return this.finishIfReady(row, userId);
  }

  /** Adds one more person's signatures, and sends the calls once the team's rule is met. */
  async approve(userId: string, id: string, items: { auth: string[]; anchor?: { id: string; token: string } }[]): Promise<ApprovalRow> {
    const row = await this.rowFor(id);
    await this.assertMember(userId, row.org_id);
    if (row.status !== 'waiting') throw new ApprovalError(409, row.status === 'sending' || row.status === 'sent' ? 'this has already been approved' : 'this request is closed');
    if (Number(row.valid_until) < (await this.ledger())) {
      await this.close(row.id, 'expired', null);
      throw new ApprovalError(409, 'this request waited too long and has expired; ask for it again');
    }
    if (items.length !== row.items.length) throw new ApprovalError(400, 'approve every call in the request');
    const who = await this.identity(userId, row.account);
    const merged: Item[] = row.items.map((item, i) => {
      const stored = this.split(row.account, item.auth);
      const added = this.split(row.account, items[i].auth);
      const before = signedBy(stored.entry);
      if ((who.admin && before.admin) || (who.member && before.members.includes(who.member))) throw new ApprovalError(409, 'you have already approved this');
      this.assertOwnSignatures(added.entry, who, stored.entry);
      let entry: xdr.SorobanAuthorizationEntry;
      try {
        entry = mergeSigned(stored.entry, added.entry);
      } catch (err) {
        throw new ApprovalError(400, (err as Error).message);
      }
      // A member's approval comes with their own account's entry; one per member.
      const others = new Map<string, xdr.SorobanAuthorizationEntry>();
      for (const e of [...stored.others, ...added.others]) others.set(addressOf(e) ?? '', e);
      return {
        ...item,
        auth: [entry, ...others.values()].map((e) => e.toXDR('base64')),
        ...(items[i].anchor ? { anchor: items[i].anchor } : {}),
      };
    });
    const updated = (
      await this.db.query(`update approvals set items = $2 where id = $1 and status = 'waiting' returning *`, [row.id, JSON.stringify(merged)])
    ).rows[0] as ApprovalRow | undefined;
    if (!updated) throw new ApprovalError(409, 'this request changed meanwhile; look again');
    return this.finishIfReady(updated, userId);
  }

  /** What each call still needs, and who has signed so far. */
  async progress(row: Pick<ApprovalRow, 'account' | 'items'>, fresh = false) {
    const team = await this.team(row.account, fresh);
    const ledger = await this.ledger();
    let need: Need = { people: 1, admin: false };
    let got: Need & { members: string[] } = { people: Infinity, admin: true, members: [] };
    for (const item of row.items) {
      const { entry } = this.split(row.account, item.auth);
      const n = team ? needFor(team, row.account, callContexts(entry.rootInvocation), ledger) : { people: 1, admin: false };
      const g = team ? peopleSigned(team, entry, ledger) : { people: 0, admin: false, members: [] };
      need = { people: Math.max(need.people, n.people), admin: need.admin || n.admin };
      if (g.people < got.people) got = g;
    }
    if (!row.items.length) got = { people: 0, admin: false, members: [] };
    return { need, got, ready: meets(need, got) };
  }

  private async finishIfReady(row: ApprovalRow, userId: string): Promise<ApprovalRow> {
    const { ready } = await this.progress(row, true);
    if (!ready) return row;
    const sending = (await this.db.query(`update approvals set status = 'sending', closed_at = now() where id = $1 and status = 'waiting' returning *`, [row.id])).rows[0] as ApprovalRow | undefined;
    if (!sending) return this.rowFor(row.id);
    this.send(sending, userId).catch((err) => this.log.error({ err, approval: row.id }, 'recording an approved request failed'));
    return sending;
  }

  /** Sends the calls in order. A failure stops the rest: a later payment was proved against the balance the earlier one leaves. */
  private async send(row: ApprovalRow, userId: string) {
    const sent = [...row.sent];
    try {
      for (let i = sent.length; i < row.items.length; i++) {
        const { auth, ...call } = row.items[i];
        const r = await this.relayer.submit(call, auth, userId);
        sent.push(r.hash);
        await this.db.query('update approvals set sent = $2 where id = $1', [row.id, JSON.stringify(sent)]);
      }
      this.forget(row.account);
      let error: string | null = null;
      try {
        await this.afterSent(row);
      } catch (err) {
        this.log.error({ err, approval: row.id }, 'recording after an approval failed');
        error = `Sent, but the change could not be recorded: ${(err as Error).message}`;
      }
      await this.db.query(`update approvals set status = 'sent', error = $2, closed_at = now() where id = $1`, [row.id, error]);
    } catch (err) {
      this.forget(row.account);
      const done = sent.length ? ` ${sent.length} of ${row.items.length} went through; the rest did not.` : ' Nothing was sent.';
      const why = err instanceof RelayError ? err.message : 'the network did not accept it';
      this.log.warn({ err, approval: row.id }, 'sending an approved request failed');
      await this.db.query(`update approvals set status = 'failed', error = $2, closed_at = now() where id = $1`, [row.id, `${why.charAt(0).toUpperCase()}${why.slice(1)}.${done}`]);
    }
  }

  private close(id: string, status: 'cancelled' | 'expired', userId: string | null) {
    return this.db.query(`update approvals set status = $2, closed_by = $3, closed_at = now() where id = $1 and status = 'waiting'`, [id, status, userId]);
  }

  /** Withdraws a request: by whoever asked for it, or the account's creator. */
  async cancel(userId: string, id: string) {
    const row = await this.rowFor(id);
    await this.assertMember(userId, row.org_id);
    const who = await this.identity(userId, row.account);
    if (row.created_by !== userId && !who.admin) throw new ApprovalError(403, 'only the person who asked, or the account’s creator, can cancel this');
    if (row.status !== 'waiting') throw new ApprovalError(409, 'this request is no longer waiting');
    await this.close(id, 'cancelled', userId);
  }

  /** An organization's requests: every one still open, and the last month's closed ones. */
  async list(userId: string, orgId: string) {
    const r = await this.db.query(`select 1 from memberships where user_id = $1 and org_id = $2`, [userId, orgId]);
    if (!r.rowCount) throw new ApprovalError(403, 'you are not a member of this organization');
    // A send interrupted by a restart: what landed is on the chain, the rest is not.
    await this.db.query(
      `update approvals set status = 'failed', error = 'Sending was interrupted. Check the account’s activity to see what went through.'
       where org_id = $1 and status = 'sending' and closed_at < now() - interval '15 minutes'`,
      [orgId],
    );
    const ledger = await this.ledger();
    await this.db.query(`update approvals set status = 'expired', closed_at = now() where org_id = $1 and status = 'waiting' and valid_until < $2`, [orgId, ledger]);
    const rows = (
      await this.db.query(
        `select a.*, u.name as created_by_name from approvals a left join users u on u.id = a.created_by
         where a.org_id = $1 and (a.status in ('waiting', 'sending') or a.created_at > now() - interval '30 days')
         order by a.created_at desc limit 50`,
        [orgId],
      )
    ).rows as (ApprovalRow & { created_by_name: string | null })[];
    const names = await this.signerNames(rows[0]?.account);
    const who = rows[0] ? await this.identity(userId, rows[0].account) : { admin: false, member: null };
    const out = [];
    for (const row of rows) {
      const signed = row.items[0] ? signedBy(this.split(row.account, row.items[0].auth).entry) : { admin: false, members: [] };
      const by = [...(signed.admin ? [names.creator ?? 'The account’s creator'] : []), ...signed.members.map((m) => names.members.get(m) ?? m)];
      const mine = (who.admin && signed.admin) || (who.member !== null && signed.members.includes(who.member));
      const open = row.status === 'waiting';
      const p = open ? await this.progress(row).catch(() => null) : null;
      out.push({
        id: row.id,
        account: row.account,
        kind: row.kind,
        title: row.title,
        status: row.status,
        error: row.error,
        createdAt: row.created_at,
        createdBy: row.created_by_name,
        createdById: row.created_by,
        closedAt: row.closed_at,
        validUntil: Number(row.valid_until),
        approvedBy: by,
        /** People the team needs, and whether the creator must be one of them. */
        needs: p?.need ?? null,
        have: p?.got.people ?? by.length,
        /** Whether the account's creator is among those who signed. */
        creatorSigned: signed.admin,
        signedByMe: mine,
        canCancel: open && (row.created_by === userId || who.admin),
        sent: row.sent,
        // Anchor tokens stay on the server.
        items: row.items.map((i) => ({ contract: i.contract, fn: i.fn, args: i.args, auth: open ? i.auth : [], ...(i.anchor ? { anchor: { id: i.anchor.id } } : {}) })),
      });
    }
    return { ledger, approvals: out };
  }

  /** The names behind the signatures on an account: its creator, and each member's own account. */
  private async signerNames(account: string | undefined) {
    if (!account) return { creator: null, members: new Map<string, string>() };
    const creator = (await this.db.query(`select u.name from accounts a join passkeys p on p.credential_id = a.credential_id join users u on u.id = p.user_id where a.address = $1`, [account])).rows[0]?.name ?? null;
    const members = new Map<string, string>(
      (await this.db.query(`select s.member, u.name from account_signers s join users u on u.id = s.user_id where s.account = $1 and s.member is not null`, [account])).rows.map((r) => [r.member, r.name]),
    );
    return { creator: creator as string | null, members };
  }
}
