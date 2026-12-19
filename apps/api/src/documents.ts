/**
 * Documents people attach: the signed order behind a warrant, a business's
 * registration papers, an authority's papers and a custodian's papers. An
 * authority's or custodian's papers can come with its application, before
 * anyone has joined it. Browsers encrypt them before
 * sending and share each file's key with the passkeys named here, so this
 * code decides who may fetch what but cannot open anything it stores.
 */
import { createHash } from 'node:crypto';
import type { Db } from './db.js';
import { inTx } from './db.js';
import type { RegistryView } from './registryView.js';

export class DocumentError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const DOCUMENT_KINDS = ['order', 'business', 'authority', 'custodian'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

const MB = 1024 * 1024;
export const MAX_FILE = 10 * MB;
const MAX_PER_ORG = 50 * MB;
/** What the browser's encryption adds: a nonce and a tag. */
const OVERHEAD = 28;

export interface SealedBox {
  epk: string;
  nonce: string;
  ciphertext: string;
}

export interface KeyFor {
  credentialId: string;
  sealed: SealedBox;
}

export interface NewDocument {
  kind: DocumentKind;
  orgId: string;
  fingerprint: string;
  size: number;
  info: Buffer;
  content: Buffer;
  keys: KeyFor[];
}

interface Person {
  user_id: string;
  passkeys: { credentialId: string; publicKey: string | null }[];
}

/** People who may open a document together: one custodian, or Warrant Desk's staff. */
interface Group {
  orgId: string;
  name: string;
  /** Council seat, for a custodian. */
  seat?: number;
  people: Person[];
}

interface Row {
  id: string;
  kind: DocumentKind;
  org_id: string;
  fingerprint: string;
  size: number;
  uploaded_by: string | null;
  created_at: Date;
}

const ACTING = ['owner', 'admin', 'officer'];
const DESK = ['owner', 'admin'];

export class Documents {
  constructor(
    private readonly db: Db,
    private readonly view: RegistryView,
    /** Room for every document together. The database volume is small. */
    private readonly maxTotal: number,
  ) {}

  private async role(userId: string, orgId: string): Promise<string | undefined> {
    return (await this.db.query('select role from memberships where user_id = $1 and org_id = $2', [userId, orgId])).rows[0]?.role;
  }

  private async people(orgId: string, roles: string[]): Promise<Person[]> {
    return (
      await this.db.query(
        `select m.user_id, coalesce(json_agg(json_build_object('credentialId', p.credential_id, 'publicKey', p.sealing_key)
                  order by p.created_at) filter (where p.credential_id is not null), '[]') as passkeys
         from memberships m left join passkeys p on p.user_id = m.user_id
         where m.org_id = $1 and m.role = any($2) group by m.user_id`,
        [orgId, roles],
      )
    ).rows;
  }

  private async custodians(): Promise<Group[]> {
    const out: Group[] = [];
    for (const s of await this.view.seated()) {
      const org = (await this.db.query(`select o.id from accounts a join organizations o on o.id = a.org_id where a.address = $1 and o.kind = 'custodian'`, [s.account])).rows[0];
      if (org) out.push({ orgId: org.id, name: s.name, seat: s.seat, people: await this.people(org.id, ACTING) });
    }
    return out;
  }

  private async desk(): Promise<Group[]> {
    const orgs = (await this.db.query(`select id from organizations where kind = 'operator'`)).rows;
    const people = (await Promise.all(orgs.map((o) => this.people(o.id, DESK)))).flat();
    return orgs.length ? [{ orgId: orgs[0].id, name: 'Warrant Desk', people }] : [];
  }

  /** Who a kind of document is for, besides whoever adds it. */
  private async audience(kind: DocumentKind): Promise<Group[]> {
    if (kind === 'order') return this.custodians();
    if (kind === 'business' || kind === 'custodian') return this.desk();
    return [...(await this.desk()), ...(await this.custodians())];
  }

  private async org(id: string) {
    const o = (await this.db.query(`select o.id, o.kind, o.legal_name, o.status, a.address from organizations o left join accounts a on a.org_id = o.id where o.id = $1`, [id])).rows[0];
    if (!o) throw new DocumentError(404, 'no such organization');
    return o as { id: string; kind: string; legal_name: string; status: string; address: string | null };
  }

  /** The application this person made for this organization, while it is not yet approved. */
  private async application(userId: string, orgId: string): Promise<{ status: string } | undefined> {
    return (await this.db.query(
      `select a.status from applications a join organizations o on o.id = a.org_id where a.user_id = $1 and a.org_id = $2 and o.status = 'applied'`,
      [userId, orgId],
    )).rows[0];
  }

  private async isDesk(userId: string): Promise<boolean> {
    return Boolean((await this.desk())[0]?.people.some((p) => p.user_id === userId));
  }

  /** Stops anyone who may not add this kind of document for this organization. */
  private async mayAdd(userId: string, kind: DocumentKind, orgId: string) {
    const org = await this.org(orgId);
    if (org.kind !== (kind === 'order' ? 'authority' : kind)) throw new DocumentError(400, 'that organization does not use this kind of document');
    if (org.status === 'applied') {
      // Before approval, only the applicant adds papers, and only while they may change the application.
      const a = kind === 'authority' || kind === 'custodian' ? await this.application(userId, orgId) : undefined;
      if (!a) throw new DocumentError(403, 'only the person applying for this organization can add its papers');
      if (!['draft', 'correction'].includes(a.status)) throw new DocumentError(409, 'Warrant Desk is checking these papers. They can change only if it asks for a correction');
      return org;
    }
    const role = await this.role(userId, orgId);
    const allowed = kind === 'order' ? ACTING.includes(role ?? '') : kind === 'business' ? DESK.includes(role ?? '') : DESK.includes(role ?? '') || (await this.isDesk(userId));
    if (!allowed) throw new DocumentError(403, 'your role in this organization does not allow this');
    return org;
  }

  /** Whether the person may see that a document exists, and fetch it if it was shared with them. */
  private async maySee(userId: string, d: Pick<Row, 'kind' | 'org_id' | 'fingerprint'>): Promise<boolean> {
    if (ACTING.includes((await this.role(userId, d.org_id)) ?? '')) return true;
    if (d.kind !== 'order' && (await this.isDesk(userId))) return true;
    if ((d.kind === 'authority' || d.kind === 'custodian') && (await this.application(userId, d.org_id))) return true;
    if (d.kind === 'business' || d.kind === 'custodian') return false;
    if (!(await this.custodians()).some((g) => g.people.some((p) => p.user_id === userId))) return false;
    // An authority's papers reach the custodians once Warrant Desk has put them forward.
    return d.kind === 'order' || (await this.putForward(d.org_id)).has(d.fingerprint);
  }

  /** Fingerprints of an authority's papers that a proposal has named. */
  private async putForward(orgId: string): Promise<Set<string>> {
    const r = await this.db.query('select manifest from dossiers where org_id = $1', [orgId]);
    return new Set(r.rows.flatMap((x) => (JSON.parse(x.manifest) as { documents: string[] }).documents));
  }

  private async myPasskeys(userId: string) {
    return (await this.db.query('select credential_id, sealing_key from passkeys where user_id = $1', [userId])).rows as { credential_id: string; sealing_key: string | null }[];
  }

  private summary = (g: Group) => ({ name: g.name, seat: g.seat, people: g.people.length, ready: g.people.filter((p) => p.passkeys.some((k) => k.publicKey)).length });

  /** The sealing keys a new document's key goes to: its audience's, and the person's own. */
  async recipients(userId: string, kind: DocumentKind, orgId: string) {
    await this.mayAdd(userId, kind, orgId);
    const groups = await this.audience(kind);
    const keys = new Map<string, string>();
    for (const g of groups) for (const p of g.people) for (const k of p.passkeys) if (k.publicKey) keys.set(k.credentialId, k.publicKey);
    for (const k of await this.myPasskeys(userId)) if (k.sealing_key) keys.set(k.credential_id, k.sealing_key);
    return { groups: groups.map(this.summary), keys: [...keys].map(([credentialId, publicKey]) => ({ credentialId, publicKey })) };
  }

  private async ordersOf(account: string | null, fingerprint: string) {
    return account ? (await this.view.warrants()).filter((w) => w.requester === account && w.docHash.toLowerCase() === fingerprint) : [];
  }

  async add(userId: string, d: NewDocument): Promise<{ id: string; warrants: { id: number; filedAt: string }[] }> {
    const org = await this.mayAdd(userId, d.kind, d.orgId);
    if (d.size > MAX_FILE) throw new DocumentError(413, 'the file is larger than 10 MB');
    if (d.content.length !== d.size + OVERHEAD) throw new DocumentError(400, 'the encrypted file is incomplete; add it again');
    const warrants = d.kind === 'order' ? await this.ordersOf(org.address, d.fingerprint) : [];
    if (d.kind === 'order' && !warrants.length) throw new DocumentError(409, 'this is not the file any of your warrants was filed with');
    if (d.kind === 'business') await this.businessEditable(d.orgId);
    const { keys } = await this.recipients(userId, d.kind, d.orgId);
    const allowed = new Set(keys.map((k) => k.credentialId));
    if (d.keys.some((k) => !allowed.has(k.credentialId))) throw new DocumentError(409, 'the people who may open this have changed; add it again');
    const mine = new Set((await this.myPasskeys(userId)).map((k) => k.credential_id));
    if (!d.keys.some((k) => mine.has(k.credentialId))) throw new DocumentError(400, 'your own passkey has to be able to open the file');
    const id = await inTx(this.db, async (tx) => {
      // One at a time, so that two uploads cannot both take the last of the room.
      await tx.query('select pg_advisory_xact_lock(7313)');
      const used = (await tx.query('select coalesce(sum(size), 0)::bigint as total, coalesce(sum(size) filter (where org_id = $1), 0)::bigint as org from documents', [d.orgId])).rows[0];
      if (Number(used.org) + d.size > MAX_PER_ORG) throw new DocumentError(413, 'this organization has reached its 50 MB of documents; remove one first');
      if (Number(used.total) + d.size > this.maxTotal) throw new DocumentError(507, 'there is no room for more documents right now; Warrant Desk has to add some');
      const r = await tx.query(
        `insert into documents (kind, org_id, fingerprint, size, info, content, uploaded_by) values ($1,$2,$3,$4,$5,$6,$7)
         on conflict (org_id, kind, fingerprint) do nothing returning id`,
        [d.kind, d.orgId, d.fingerprint, d.size, d.info, d.content, userId],
      );
      if (!r.rowCount) throw new DocumentError(409, 'this file has already been added');
      for (const k of d.keys) {
        await tx.query('insert into document_keys (document_id, credential_id, sealed, shared_by) values ($1,$2,$3,$4) on conflict do nothing', [r.rows[0].id, k.credentialId, JSON.stringify(k.sealed), userId]);
      }
      return r.rows[0].id as string;
    });
    return { id, warrants: warrants.map((w) => ({ id: w.id, filedAt: w.filedAt })) };
  }

  /** The documents of one organization the person may see, with what they need to open them. */
  async list(userId: string, q: { kind: DocumentKind; orgId?: string; account?: string; fingerprint?: string }) {
    const orgId = q.orgId ?? (await this.db.query('select org_id from accounts where address = $1', [q.account])).rows[0]?.org_id;
    if (!orgId) return { documents: [] };
    const rows: (Row & { info: Buffer; uploader: string | null })[] = (
      await this.db.query(
        `select d.id, d.kind, d.org_id, d.fingerprint, d.size, d.info, d.uploaded_by, d.created_at, u.name as uploader
         from documents d left join users u on u.id = d.uploaded_by
         where d.kind = $1 and d.org_id = $2 and ($3::text is null or d.fingerprint = $3) order by d.created_at`,
        [q.kind, orgId, q.fingerprint ?? null],
      )
    ).rows;
    const visible = [];
    for (const d of rows) if (await this.maySee(userId, d)) visible.push(d);
    if (!visible.length) return { documents: [] };
    const groups = await this.audience(q.kind);
    const mine = new Set((await this.myPasskeys(userId)).map((k) => k.credential_id));
    const role = await this.role(userId, orgId);
    const named = q.kind === 'authority' ? await this.putForward(orgId) : new Set<string>();
    return {
      documents: await Promise.all(
        visible.map(async (d) => {
          const keys = (await this.db.query('select credential_id, sealed from document_keys where document_id = $1', [d.id])).rows as { credential_id: string; sealed: SealedBox }[];
          const opens = (await this.db.query('select user_id, at from document_opens where document_id = $1 order by at', [d.id])).rows as { user_id: string; at: Date }[];
          const held = new Set(keys.map((k) => k.credential_id));
          const boxes = keys.filter((k) => mine.has(k.credential_id)).map((k) => ({ credentialId: k.credential_id, sealed: k.sealed }));
          return {
            id: d.id,
            fingerprint: d.fingerprint,
            size: d.size,
            info: d.info.toString('base64'),
            addedAt: d.created_at.toISOString(),
            addedBy: d.uploaded_by === userId ? 'you' : d.uploader,
            boxes,
            readers: groups.map((g) => ({
              ...this.summary(g),
              able: g.people.filter((p) => p.passkeys.some((k) => held.has(k.credentialId))).length,
              openedAt: opens.find((o) => g.people.some((p) => p.user_id === o.user_id))?.at.toISOString() ?? null,
            })),
            // Only someone who can open the file can share it on.
            missing: boxes.length
              ? groups.flatMap((g) => g.people.flatMap((p) => p.passkeys.filter((k) => k.publicKey && !held.has(k.credentialId)).map((k) => ({ credentialId: k.credentialId, publicKey: k.publicKey! }))))
              : [],
            putForward: named.has(d.fingerprint),
            removable: !(await this.keptBecause(userId, role, d)),
          };
        }),
      ),
    };
  }

  private async find(userId: string, id: string): Promise<Row> {
    const d = (await this.db.query('select id, kind, org_id, fingerprint, size, uploaded_by, created_at from documents where id = $1', [id])).rows[0] as Row | undefined;
    if (!d || !(await this.maySee(userId, d))) throw new DocumentError(404, 'no such document');
    return d;
  }

  private async holds(userId: string, id: string): Promise<boolean> {
    return Boolean((await this.db.query('select 1 from document_keys k join passkeys p on p.credential_id = k.credential_id where k.document_id = $1 and p.user_id = $2', [id, userId])).rowCount);
  }

  /** The encrypted file, for someone it was shared with. */
  async content(userId: string, id: string): Promise<{ content: Buffer; document: Row; first: boolean }> {
    const document = await this.find(userId, id);
    if (!(await this.holds(userId, id))) throw new DocumentError(403, 'this document has not been shared with your passkey yet');
    const { content } = (await this.db.query('select content from documents where id = $1', [id])).rows[0];
    const first = Boolean((await this.db.query('insert into document_opens (document_id, user_id) values ($1, $2) on conflict do nothing', [id, userId])).rowCount);
    return { content, document, first };
  }

  /** Adds people who may open a document but could not be given its key before. */
  async share(userId: string, id: string, keys: KeyFor[]): Promise<{ shared: number; kind: DocumentKind; orgId: string; fingerprint: string }> {
    const d = await this.find(userId, id);
    if (!(await this.holds(userId, id))) throw new DocumentError(403, 'only someone who can open this document can share it');
    const allowed = new Set((await this.audience(d.kind)).flatMap((g) => g.people.flatMap((p) => p.passkeys.map((k) => k.credentialId))));
    let shared = 0;
    for (const k of keys) {
      if (!allowed.has(k.credentialId)) throw new DocumentError(400, 'this document is not for that person');
      shared += (await this.db.query('insert into document_keys (document_id, credential_id, sealed, shared_by) values ($1,$2,$3,$4) on conflict do nothing', [id, k.credentialId, JSON.stringify(k.sealed), userId])).rowCount ?? 0;
    }
    return { shared, kind: d.kind, orgId: d.org_id, fingerprint: d.fingerprint };
  }

  private async businessStatus(orgId: string): Promise<string> {
    return (await this.db.query('select status from verifications where external_user_id = $1', [`org-${orgId}`])).rows[0]?.status ?? 'not_started';
  }

  private async businessEditable(orgId: string) {
    if (!['not_started', 'retry'].includes(await this.businessStatus(orgId))) throw new DocumentError(409, 'the papers cannot change while they are being checked, or after');
  }

  /** Why a document cannot be removed by this person now, or nothing. */
  private async keptBecause(userId: string, role: string | undefined, d: Row): Promise<string | undefined> {
    const admin = DESK.includes(role ?? '');
    if (d.uploaded_by !== userId && !admin) return 'only the person who added it, or an owner or admin, can remove a document';
    const applying = await this.application(userId, d.org_id);
    if (applying && !['draft', 'correction'].includes(applying.status)) return 'Warrant Desk is checking these papers. They can change only if it asks for a correction';
    if (d.kind === 'order') {
      const waiting = (await this.ordersOf((await this.org(d.org_id)).address, d.fingerprint)).some((w) => w.status === 'pending');
      return waiting ? 'custodians are still deciding on this order, so it has to stay' : undefined;
    }
    if (d.kind === 'business') return ['not_started', 'retry'].includes(await this.businessStatus(d.org_id)) ? undefined : 'the papers cannot change while they are being checked, or after';
    if (d.kind === 'custodian') return undefined;
    return (await this.putForward(d.org_id)).has(d.fingerprint) ? 'custodians were asked to vote on this paper, so it has to stay' : undefined;
  }

  /**
   * Documents this person can open that people who may read them still lack,
   * so that their browser can pass the key on without being asked. Sharing
   * only ever reaches a document's own readers.
   */
  async toShare(userId: string) {
    const held = (await this.db.query(
      `select distinct d.kind, d.org_id, d.fingerprint from documents d
       join document_keys k on k.document_id = d.id join passkeys p on p.credential_id = k.credential_id
       where p.user_id = $1 order by d.kind, d.org_id`,
      [userId],
    )).rows as { kind: DocumentKind; org_id: string; fingerprint: string }[];
    const out = [];
    for (const h of held.slice(0, 50)) {
      const { documents } = await this.list(userId, { kind: h.kind, orgId: h.org_id, fingerprint: h.fingerprint });
      out.push(...documents.filter((d) => d.boxes.length && d.missing.length));
    }
    return { documents: out };
  }

  /**
   * When a custodian's passkey becomes able to receive files: the pending
   * warrants whose order was sent before that, each asked for on their behalf.
   */
  async askForMissedOrders(userId: string) {
    if (!(await this.custodians()).some((g) => g.people.some((p) => p.user_id === userId))) return [];
    const asked = [];
    for (const w of (await this.view.warrants()).filter((x) => x.status === 'pending')) {
      try {
        const authority = (await this.db.query(`select o.id from accounts a join organizations o on o.id = a.org_id where a.address = $1`, [w.requester])).rows[0];
        // Only an order that was sent: one that was never sent is not something this custodian missed.
        if (!authority || !(await this.orderOf(authority.id, w.docHash.toLowerCase()))) continue;
        const r = await this.requestOrder(userId, w.id);
        if (r.told.length) asked.push(r);
      } catch (err) {
        if (!(err instanceof DocumentError)) throw err;
      }
    }
    return asked;
  }

  // ------------------------------------------------------------ asking an authority for its order

  private async orderOf(orgId: string, fingerprint: string) {
    return (await this.db.query(`select id, uploaded_by from documents where kind = 'order' and org_id = $1 and fingerprint = $2`, [orgId, fingerprint])).rows[0] as
      { id: string; uploaded_by: string | null } | undefined;
  }

  /** The warrant and the authority that filed it, for a request about its order. */
  private async warrantFor(warrantId: number) {
    const w = (await this.view.warrants()).find((x) => x.id === warrantId);
    if (!w) throw new DocumentError(404, 'no such warrant');
    const authority = (await this.db.query(`select o.id, o.legal_name from accounts a join organizations o on o.id = a.org_id where a.address = $1 and o.kind = 'authority'`, [w.requester])).rows[0] as
      { id: string; legal_name: string } | undefined;
    if (!authority) throw new DocumentError(404, 'the authority that filed this warrant is not on Warrant Desk');
    return { w, authority, fingerprint: w.docHash.toLowerCase() };
  }

  private async emails(userIds: string[]) {
    return (await this.db.query('select id, email from users where id = any($1)', [userIds])).rows as { id: string; email: string }[];
  }

  /**
   * A custodian asks the authority to share the signed order behind a pending
   * warrant. It records the request and says whom to tell; sharing stays with
   * the authority, whose browser alone can give the custodians the file's key.
   * Asking again within a day returns the open request without telling anyone again.
   */
  async requestOrder(userId: string, warrantId: number) {
    const { w, authority, fingerprint } = await this.warrantFor(warrantId);
    const custodian = (await this.custodians()).find((g) => g.people.some((p) => p.user_id === userId));
    if (!custodian) throw new DocumentError(403, 'only owners, admins and officers of a custodian with a seat can ask for an order');
    if (w.status !== 'pending') throw new DocumentError(409, 'this warrant has been decided, so the order is no longer needed for it');
    const doc = await this.orderOf(authority.id, fingerprint);
    if (doc && (await this.holds(userId, doc.id))) throw new DocumentError(409, 'you can already open the order');
    if (!(await this.myPasskeys(userId)).some((k) => k.sealing_key)) {
      throw new DocumentError(409, 'your passkey cannot receive documents yet. Reload this page on the device you sign in with, then ask again');
    }
    const open = (await this.db.query(
      `select id, created_at from order_requests where registry = $1 and warrant_id = $2 and custodian_org_id = $3
       and answered_at is null and created_at > now() - interval '1 day' order by created_at desc limit 1`,
      [this.view.registry, warrantId, custodian.orgId],
    )).rows[0];
    if (open) return { id: open.id as string, requestedAt: (open.created_at as Date).toISOString(), told: [], authority: authority.legal_name, custodian: custodian.name, warrant: w, authorityOrgId: authority.id, custodianOrgId: custodian.orgId, sent: Boolean(doc) };
    // Only the officer who sent the order can share it on; anyone acting for the authority can send it.
    const acting = (await this.people(authority.id, ACTING)).map((p) => p.user_id);
    const told = doc?.uploaded_by && acting.includes(doc.uploaded_by) ? [doc.uploaded_by] : acting;
    const r = (await this.db.query(
      'insert into order_requests (registry, warrant_id, custodian_org_id, requested_by) values ($1,$2,$3,$4) returning id, created_at',
      [this.view.registry, warrantId, custodian.orgId, userId],
    )).rows[0];
    return { id: r.id as string, requestedAt: (r.created_at as Date).toISOString(), told: await this.emails(told), authority: authority.legal_name, custodian: custodian.name, warrant: w, authorityOrgId: authority.id, custodianOrgId: custodian.orgId, sent: Boolean(doc) };
  }

  /** Requests about one warrant's order: all of them for the authority, a custodian's own for a custodian. */
  async orderRequests(userId: string, warrantId: number) {
    const { authority } = await this.warrantFor(warrantId);
    const forAuthority = ACTING.includes((await this.role(userId, authority.id)) ?? '');
    const custodian = (await this.custodians()).find((g) => g.people.some((p) => p.user_id === userId));
    if (!forAuthority && !custodian) throw new DocumentError(404, 'no such warrant');
    const names = new Map((await this.custodians()).map((g) => [g.orgId, g.name]));
    const rows = (await this.db.query(
      `select r.id, r.custodian_org_id, r.created_at, r.answered_at, u.name as by from order_requests r left join users u on u.id = r.requested_by
       where r.registry = $1 and r.warrant_id = $2 and ($3::uuid is null or r.custodian_org_id = $3) order by r.created_at desc`,
      [this.view.registry, warrantId, forAuthority ? null : custodian!.orgId],
    )).rows;
    return {
      requests: rows.map((r) => ({
        id: r.id as string,
        custodian: names.get(r.custodian_org_id) ?? 'A former custodian',
        by: forAuthority ? undefined : (r.by as string | null) ?? undefined,
        requestedAt: (r.created_at as Date).toISOString(),
        answeredAt: r.answered_at ? (r.answered_at as Date).toISOString() : null,
      })),
    };
  }

  /**
   * After an order is sent or shared: the open requests it answered, now that
   * someone acting for each asking custodian can open it.
   */
  async answerRequests(orgId: string, fingerprint: string) {
    const doc = await this.orderOf(orgId, fingerprint);
    const address = (await this.org(orgId)).address;
    if (!doc || !address) return [];
    const warrants = await this.ordersOf(address, fingerprint);
    if (!warrants.length) return [];
    const custodians = await this.custodians();
    const holders = new Set((await this.db.query('select credential_id from document_keys where document_id = $1', [doc.id])).rows.map((r) => r.credential_id as string));
    const able = new Set(custodians.filter((g) => g.people.some((p) => p.passkeys.some((k) => holders.has(k.credentialId)))).map((g) => g.orgId));
    const open = (await this.db.query(
      `select id, warrant_id, custodian_org_id, requested_by from order_requests where registry = $1 and warrant_id = any($2) and answered_at is null`,
      [this.view.registry, warrants.map((w) => w.id)],
    )).rows.filter((r) => able.has(r.custodian_org_id));
    if (!open.length) return [];
    await this.db.query('update order_requests set answered_at = now() where id = any($1)', [open.map((r) => r.id)]);
    const people = await this.emails(open.map((r) => r.requested_by).filter(Boolean));
    return open.map((r) => ({
      warrantId: Number(r.warrant_id),
      custodianOrgId: r.custodian_org_id as string,
      authority: warrants[0].requesterName,
      person: people.find((p) => p.id === r.requested_by),
    }));
  }

  async remove(userId: string, id: string): Promise<Row> {
    const d = await this.find(userId, id);
    const kept = await this.keptBecause(userId, await this.role(userId, d.org_id), d);
    if (kept) throw new DocumentError(409, kept);
    await this.db.query('delete from documents where id = $1', [id]);
    return d;
  }

  // ------------------------------------------------------------ what an authority's proposal names

  /**
   * The text whose SHA-256 goes on Stellar with an authority's proposal: who
   * it is, and the fingerprint of each of its papers. Anyone who holds the
   * papers and this text can check that both are what was voted on.
   */
  static manifest(o: { legal_name: string; country: string; authority_kind: string; address: string }, fingerprints: string[]): { text: string; hash: Buffer } {
    const text = JSON.stringify({ version: 1, account: o.address, name: o.legal_name, country: o.country, kind: o.authority_kind, documents: [...fingerprints].sort() });
    return { text, hash: createHash('sha256').update(text).digest() };
  }

  /** The text behind a `dossier_hash`, for those who vote on it and those it is about. */
  async dossier(userId: string, hash: string): Promise<{ orgId: string; manifest: string }> {
    const d = (await this.db.query('select org_id, manifest from dossiers where hash = $1', [hash])).rows[0];
    const sees = d && (ACTING.includes((await this.role(userId, d.org_id)) ?? '') || (await this.isDesk(userId)) || (await this.custodians()).some((g) => g.people.some((p) => p.user_id === userId)));
    if (!sees) throw new DocumentError(404, 'no papers were added in Warrant Desk for this proposal');
    return { orgId: d.org_id, manifest: d.manifest };
  }
}
