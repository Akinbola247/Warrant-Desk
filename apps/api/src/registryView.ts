/**
 * Read models over the archived registry and policy events: the public log
 * with named fields, and warrants, authorities, proposals and refusals as
 * the chain's history folds them. Everything here is derived from events, so
 * anyone with the archive (or RPC) can recompute it.
 */
import type { Db } from './db.js';

/** Topic field names after the event name, per event (from the contracts' `#[topic]` fields). */
const TOPICS: Record<string, string[]> = {
  custodian_seated: ['seat'],
  seat_carried_over: ['seat'],
  requester_carried_over: ['requester'],
  seat_accepted: ['seat'],
  key_share_posted: ['seat'],
  proposal_created: ['id'],
  proposal_voted: ['id'],
  nomination_accepted: ['id'],
  proposal_queued: ['id'],
  proposal_executed: ['id'],
  proposal_rejected: ['id'],
  proposal_cancelled: ['id'],
  profile_set: ['name'],
  country_assigned: ['country'],
  requester_accredited: ['requester'],
  requester_suspended: ['requester'],
  warrant_filed: ['id', 'subject'],
  warrant_refused: ['refusal_id', 'requester'],
  warrant_voted: ['id'],
  warrant_approved: ['id'],
  warrant_rejected: ['id'],
  warrant_withdrawn: ['id'],
  disclosure_attested: ['id'],
  warrant_disclosed: ['id'],
  subject_revealed: ['id', 'subject'],
  jurisdiction_violation: ['id'],
  node_refusal: ['refusal_id', 'requester'],
  account_verified: ['account'],
  verification_revoked: ['account'],
  account_denied: ['account'],
  account_undenied: ['account'],
};

export interface LogEntry {
  id: string;
  name: string;
  contract: string;
  at: string;
  ledger: number;
  tx: string;
  fields: Record<string, unknown>;
}

interface Row {
  id: string;
  contract_id: string;
  ledger: number;
  closed_at: Date | string;
  tx_hash: string;
  name: string;
  data: { topics?: unknown[]; data?: unknown };
}

export function normalize(r: Row): LogEntry {
  const names = TOPICS[r.name] ?? [];
  const fields: Record<string, unknown> = {};
  (r.data.topics ?? []).forEach((t, i) => (fields[names[i] ?? `topic${i}`] = t));
  const body = r.data.data;
  if (body && typeof body === 'object' && !Array.isArray(body)) Object.assign(fields, body);
  else if (body !== undefined && body !== null) fields.value = body;
  return {
    id: r.id,
    name: r.name,
    contract: r.contract_id,
    at: new Date(r.closed_at).toISOString(),
    ledger: r.ledger,
    tx: r.tx_hash,
    fields,
  };
}

/** `Subject` as archived: `["Named", "G…"]` or `["Sealed", "<hex>"]`. */
export function subjectOf(v: unknown): { named?: string; sealed?: string } {
  if (Array.isArray(v)) return v[0] === 'Named' ? { named: String(v[1]) } : { sealed: String(v[1]) };
  const u = v as { tag?: string; values?: unknown[] };
  if (u?.tag) return u.tag === 'Named' ? { named: String(u.values?.[0]) } : { sealed: String(u.values?.[0]) };
  return {};
}

export const KINDS = ['tax_authority', 'financial_regulator', 'court', 'law_enforcement'] as const;

export const REFUSAL_REASONS: Record<number, string> = {
  1: 'Requester is not accredited',
  2: 'Requester is suspended',
  3: 'Subject is not a verified account',
  4: 'Subject is outside the requester’s jurisdiction',
  5: 'This kind of authority may not file in that country',
  6: 'The period is invalid',
  7: 'The period is longer than the rules allow',
  8: 'The embargo is longer than the rules allow',
  9: 'Only a sealed warrant may have an embargo',
  10: 'A sealed warrant must have an embargo',
  11: 'No legal instrument was attached',
  12: 'The network is not active yet',
  20: 'The request was outside the warrant’s scope',
  21: 'The warrant was not approved',
  22: 'The warrant had expired',
  23: 'The requester could not be authenticated',
};

export interface WarrantView {
  id: number;
  requester: string;
  requesterName?: string;
  kind: (typeof KINDS)[number];
  subject: { named?: string; sealed?: string };
  revealed?: string;
  violation: boolean;
  from: number;
  to: number;
  embargoUntil: number;
  docHash: string;
  reference: string;
  deliveryKey: string;
  status: 'pending' | 'approved' | 'rejected' | 'disclosed' | 'withdrawn' | 'expired';
  votes: { seat: number; approve: boolean; note: string; at: string }[];
  attestations: { seat: number; scopeHash: string; partialsHash: string; eventCount: number; at: string; tx: string }[];
  refusals: { seat: number; code: number; reason: string; note: string; at: string }[];
  filedAt: string;
  filedTx: string;
  expiresAt?: number;
  disclosedAt?: string;
  eventCount?: number;
  scopeHash?: string;
}

export class RegistryView {
  constructor(
    private readonly db: Db,
    private readonly registry: string,
    private readonly policy: string,
  ) {}

  private async rows(names: string[], contract = this.registry): Promise<LogEntry[]> {
    const r = await this.db.query(
      `select id, contract_id, ledger, closed_at, tx_hash, name, data from events
       where contract_id = $1 and name = any($2) order by id`,
      [contract, names],
    );
    return r.rows.map(normalize);
  }

  async log(before: string | undefined, limit: number): Promise<LogEntry[]> {
    const r = await this.db.query(
      `select id, contract_id, ledger, closed_at, tx_hash, name, data from events
       where contract_id = any($1) and name not in ('role_granted', 'role_revoked', 'admin_transfer_completed')
         and ($2::text is null or id < $2) order by id desc limit $3`,
      [[this.registry, this.policy], before ?? null, limit],
    );
    return r.rows.map(normalize);
  }

  async requesters(): Promise<{ account: string; name: string; kind: string; country: string; status: 'active' | 'suspended'; accreditedAt: string; suspension?: string }[]> {
    const out = new Map<string, { account: string; name: string; kind: string; country: string; status: 'active' | 'suspended'; accreditedAt: string; suspension?: string }>();
    for (const e of await this.rows(['requester_accredited', 'requester_carried_over', 'requester_suspended'])) {
      const f = e.fields;
      const account = String(f.requester);
      if (e.name === 'requester_accredited' || e.name === 'requester_carried_over') {
        // A carried-over accreditation keeps the date it was granted in the earlier registry.
        const accreditedAt = e.name === 'requester_carried_over' ? new Date(Number(f.accredited_at) * 1000).toISOString() : e.at;
        out.set(account, { account, name: String(f.name), kind: KINDS[Number(f.kind)], country: String(f.country), status: 'active', accreditedAt });
      } else if (out.has(account)) {
        Object.assign(out.get(account)!, { status: 'suspended', suspension: String(f.reason) });
      }
    }
    return [...out.values()];
  }

  /** Who holds each custodian seat now. */
  async seated(): Promise<{ seat: number; account: string; name: string }[]> {
    const out = new Map<number, { seat: number; account: string; name: string }>();
    for (const e of await this.rows(['custodian_seated', 'seat_carried_over'])) {
      const seat = Number(e.fields.seat);
      out.set(seat, { seat, account: String(e.fields.account), name: String(e.fields.name) });
    }
    return [...out.values()].sort((a, b) => a.seat - b.seat);
  }

  async warrants(): Promise<WarrantView[]> {
    const names = await this.requesters();
    const byId = new Map<number, WarrantView>();
    const events = await this.rows([
      'warrant_filed', 'warrant_voted', 'warrant_approved', 'warrant_rejected', 'warrant_withdrawn',
      'disclosure_attested', 'warrant_disclosed', 'subject_revealed', 'jurisdiction_violation', 'node_refusal',
    ]);
    for (const e of events) {
      const f = e.fields;
      const id = Number(e.name === 'node_refusal' ? f.warrant : f.id);
      if (e.name === 'warrant_filed') {
        byId.set(id, {
          id,
          requester: String(f.requester),
          requesterName: names.find((n) => n.account === f.requester)?.name,
          kind: KINDS[Number(f.kind)],
          subject: subjectOf(f.subject),
          violation: false,
          from: Number(f.from),
          to: Number(f.to),
          embargoUntil: Number(f.embargo_until),
          docHash: String(f.doc_hash),
          reference: String(f.reference),
          deliveryKey: String(f.delivery_key),
          status: 'pending',
          votes: [],
          attestations: [],
          refusals: [],
          filedAt: e.at,
          filedTx: e.tx,
        });
        continue;
      }
      const w = byId.get(id);
      if (!w) continue;
      switch (e.name) {
        case 'warrant_voted':
          w.votes.push({ seat: Number(f.seat), approve: Boolean(f.approve), note: String(f.note ?? ''), at: e.at });
          break;
        case 'warrant_approved':
          w.status = 'approved';
          w.expiresAt = Number(f.expires_at);
          break;
        case 'warrant_rejected':
          w.status = 'rejected';
          break;
        case 'warrant_withdrawn':
          w.status = 'withdrawn';
          break;
        case 'disclosure_attested':
          w.attestations.push({
            seat: Number(f.seat), scopeHash: String(f.scope_hash), partialsHash: String(f.partials_hash),
            eventCount: Number(f.event_count), at: e.at, tx: e.tx,
          });
          break;
        case 'warrant_disclosed':
          w.status = 'disclosed';
          w.disclosedAt = e.at;
          w.eventCount = Number(f.event_count);
          w.scopeHash = String(f.scope_hash);
          break;
        case 'subject_revealed':
          w.revealed = String(f.subject);
          break;
        case 'jurisdiction_violation':
          w.violation = true;
          break;
        case 'node_refusal':
          w.refusals.push({ seat: Number(f.seat), code: Number(f.code), reason: REFUSAL_REASONS[Number(f.code)] ?? 'Refused', note: String(f.note ?? ''), at: e.at });
          break;
      }
    }
    const now = Date.now() / 1000;
    for (const w of byId.values()) if (w.status === 'approved' && w.expiresAt && w.expiresAt < now) w.status = 'expired';
    return [...byId.values()].sort((a, b) => b.id - a.id);
  }

  async refusals() {
    const names = await this.requesters();
    return (await this.rows(['warrant_refused', 'node_refusal']))
      .map((e) => ({
        id: Number(e.fields.refusal_id),
        requester: String(e.fields.requester),
        requesterName: names.find((n) => n.account === e.fields.requester)?.name,
        code: Number(e.fields.code),
        reason: REFUSAL_REASONS[Number(e.fields.code)] ?? 'Refused',
        byNode: e.name === 'node_refusal',
        seat: e.fields.seat === undefined ? undefined : Number(e.fields.seat),
        warrant: e.fields.warrant === undefined ? undefined : Number(e.fields.warrant),
        note: e.fields.note ? String(e.fields.note) : undefined,
        at: e.at,
        tx: e.tx,
      }))
      .reverse();
  }

  async proposals() {
    const byId = new Map<number, {
      id: number; proposer: string; action: unknown; status: 'open' | 'queued' | 'executed' | 'rejected' | 'cancelled';
      votes: { seat: number; approve: boolean; note: string; at: string }[]; nomineeAccepted: boolean; executableAt?: number; createdAt: string;
    }>();
    for (const e of await this.rows([
      'proposal_created', 'proposal_voted', 'nomination_accepted', 'proposal_queued', 'proposal_executed', 'proposal_rejected', 'proposal_cancelled',
    ])) {
      const id = Number(e.fields.id);
      if (e.name === 'proposal_created') {
        byId.set(id, { id, proposer: String(e.fields.proposer), action: e.fields.action, status: 'open', votes: [], nomineeAccepted: false, createdAt: e.at });
        continue;
      }
      const p = byId.get(id);
      if (!p) continue;
      if (e.name === 'proposal_voted') p.votes.push({ seat: Number(e.fields.seat), approve: Boolean(e.fields.approve), note: String(e.fields.note ?? ''), at: e.at });
      if (e.name === 'nomination_accepted') p.nomineeAccepted = true;
      if (e.name === 'proposal_queued') Object.assign(p, { status: 'queued', executableAt: Number(e.fields.executable_at) });
      if (e.name === 'proposal_executed') p.status = 'executed';
      if (e.name === 'proposal_rejected') p.status = 'rejected';
      if (e.name === 'proposal_cancelled') p.status = 'cancelled';
    }
    return [...byId.values()].sort((a, b) => b.id - a.id);
  }

  async denyList() {
    const out = new Map<string, { account: string; reason: string; at: string; tx: string }>();
    for (const e of await this.rows(['account_denied', 'account_undenied'], this.policy)) {
      const account = String(e.fields.account);
      if (e.name === 'account_denied') out.set(account, { account, reason: String(e.fields.reason), at: e.at, tx: e.tx });
      else out.delete(account);
    }
    return [...out.values()];
  }

  /**
   * Every public key share, by the key version it belongs to. A custodian's
   * answer to a warrant is proven against the share it held at the time, so
   * answers given before a refresh are checked against the older shares.
   */
  async keyShares(): Promise<{ epoch: number; seat: number; share: string }[]> {
    const out = new Map<string, { epoch: number; seat: number; share: string }>();
    for (const e of await this.rows(['key_share_posted', 'seat_carried_over'])) {
      const seat = Number(e.fields.seat);
      // Shares posted while the council forms carry 0 and come into force as version 1.
      const epoch = Number(e.fields.epoch) || 1;
      out.set(`${epoch}:${seat}`, { epoch, seat, share: String(e.fields.share) });
    }
    return [...out.values()];
  }

  async rules() {
    const profiles = new Map<string, unknown>();
    const countries = new Map<string, string>();
    for (const e of await this.rows(['profile_set', 'country_assigned'])) {
      if (e.name === 'profile_set') profiles.set(String(e.fields.name), e.fields.rules);
      else countries.set(String(e.fields.country), String(e.fields.profile));
    }
    return { profiles: Object.fromEntries(profiles), countries: Object.fromEntries(countries) };
  }
}
