/**
 * The operator's on-chain actions, each signed by the role key that the
 * contracts require: seating custodians (registry admin, while forming),
 * proposals and suspensions (registry operator), the deny list (policy
 * compliance desk). Proposals still need two custodians and a timelock;
 * nothing here can act alone on what the council decides.
 */
import { createHash } from 'node:crypto';
import type { Keypair } from '@stellar/stellar-sdk';
import { invoke, preview } from '@warrant-desk/chain';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { NotConfigured } from './mailer.js';
import { KINDS } from './registryView.js';

export class OperatorError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Rule {
  max_window_days: number;
  max_embargo_days: number;
  expiry_days: number;
}

export type ProposalInput =
  | { type: 'accredit'; orgId: string }
  | { type: 'setProfile'; name: string; rules: Partial<Record<(typeof KINDS)[number], Rule>> }
  | { type: 'assignCountry'; country: string; profile: string }
  | { type: 'replaceCustodian'; seat: number; orgId: string; independent: boolean }
  | { type: 'refreshShares' };

const kindIndex = (k: string) => {
  const i = KINDS.indexOf(k as (typeof KINDS)[number]);
  if (i < 0) throw new OperatorError(400, `unknown authority kind ${k}`);
  return i;
};

export class OperatorChain {
  constructor(
    private readonly db: Db,
    private readonly cfg: Config,
  ) {}

  private key(role: 'admin' | 'operator' | 'desk'): Keypair {
    const k = role === 'admin' ? this.cfg.keys.admin : role === 'operator' ? this.cfg.keys.operator : this.cfg.keys.desk;
    if (!k) throw new NotConfigured(`the ${role === 'desk' ? 'compliance desk' : role} signing key`);
    return k;
  }

  private registry(role: 'admin' | 'operator', method: string, args: Record<string, unknown>) {
    return invoke(this.cfg.chain, this.cfg.chain.contracts.registry, this.key(role), method, args);
  }

  /** The organization's live account, which is what the chain knows it by. */
  private async orgAccount(orgId: string, kind: string) {
    const o = (
      await this.db.query(
        `select o.*, a.address from organizations o
         left join accounts a on a.org_id = o.id and a.status = 'deployed'
         where o.id = $1`,
        [orgId],
      )
    ).rows[0];
    if (!o) throw new OperatorError(404, 'no such organization');
    if (o.kind !== kind) throw new OperatorError(400, `that organization is not a ${kind}`);
    if (!o.address) throw new OperatorError(409, 'the organization has no live account yet: an officer must sign in and create it');
    return o as { id: string; legal_name: string; country: string; authority_kind: string; node_address: string | null; address: string };
  }

  /** Seats a custodian while the council is forming. */
  async seat(seat: number, orgId: string, independent: boolean) {
    const o = await this.orgAccount(orgId, 'custodian');
    if (!o.node_address) throw new OperatorError(409, 'the custodian has not registered its node address yet');
    const r = await this.registry('admin', 'seat_custodian', {
      seat, account: o.address, node: o.node_address, name: o.legal_name, independent,
    });
    return { tx: r.txHash };
  }

  /** What the registry records about an authority's accreditation dossier. */
  private dossierHash(o: { id: string; legal_name: string; country: string; authority_kind: string }) {
    return createHash('sha256').update(JSON.stringify({ id: o.id, name: o.legal_name, country: o.country, kind: o.authority_kind })).digest();
  }

  private async action(p: ProposalInput) {
    switch (p.type) {
      case 'accredit': {
        const o = await this.orgAccount(p.orgId, 'authority');
        return {
          tag: 'AccreditRequester',
          values: [o.address, { name: o.legal_name, kind: kindIndex(o.authority_kind), country: o.country, dossier_hash: this.dossierHash(o) }],
        };
      }
      case 'setProfile': {
        const rules = new Map(Object.entries(p.rules).map(([k, r]) => [kindIndex(k), r]));
        if (!rules.size) throw new OperatorError(400, 'a profile needs at least one kind of authority');
        return { tag: 'SetProfile', values: [p.name, rules] };
      }
      case 'assignCountry':
        return { tag: 'AssignCountry', values: [p.country, p.profile] };
      case 'replaceCustodian': {
        const o = await this.orgAccount(p.orgId, 'custodian');
        if (!o.node_address) throw new OperatorError(409, 'the nominee has not registered its node address yet');
        return {
          tag: 'ReplaceCustodian',
          values: [{ seat: p.seat, account: o.address, node: o.node_address, name: o.legal_name, independent: p.independent }],
        };
      }
      case 'refreshShares':
        return { tag: 'RefreshShares', values: undefined };
    }
  }

  async propose(p: ProposalInput) {
    const r = await this.registry('operator', 'propose', { proposer: this.cfg.chain.roles.operator, action: await this.action(p) });
    return { id: Number(r.result), tx: r.txHash };
  }

  /** Checks a proposal against the live registry without opening it; resolves to the id it would get. */
  async previewProposal(p: ProposalInput) {
    const action = await this.action(p);
    const id = await preview<bigint | number>(this.cfg.chain, this.cfg.chain.contracts.registry, this.key('operator'), 'propose', {
      proposer: this.cfg.chain.roles.operator,
      action,
    });
    return { id: Number(id) };
  }

  async execute(id: number) {
    return { tx: (await this.registry('operator', 'execute', { id })).txHash };
  }

  async cancel(id: number) {
    return { tx: (await this.registry('operator', 'cancel', { id })).txHash };
  }

  async suspend(account: string, reason: string) {
    return { tx: (await this.registry('operator', 'suspend_requester', { requester: account, by: this.cfg.chain.roles.operator, reason })).txHash };
  }

  async deny(account: string, reason: string, undo = false) {
    const r = await invoke(this.cfg.chain, this.cfg.chain.contracts.policy, this.key('desk'), undo ? 'undeny' : 'deny', {
      account, reason, operator: this.cfg.chain.roles.complianceDesk,
    });
    return { tx: r.txHash };
  }
}
