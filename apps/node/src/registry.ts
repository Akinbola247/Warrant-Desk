/**
 * What the node needs from the registry and policy contracts. `ChainRegistry`
 * is the live implementation; tests use an in-memory one with the same rules.
 */
import { Address, type Keypair } from '@stellar/stellar-sdk';
import { type Deployment, type Native, invoke, read } from '@warrant-desk/chain';

export const Phase = { Forming: 0, Active: 1, Resharing: 2 } as const;
export type Phase = (typeof Phase)[keyof typeof Phase];

export const WarrantStatus = { Pending: 0, Approved: 1, Rejected: 2, Disclosed: 3, Withdrawn: 4, Expired: 5 } as const;
export type WarrantStatus = (typeof WarrantStatus)[keyof typeof WarrantStatus];

/** Refusal codes a node may record (`RefusalCode` in the registry). */
export const NodeRefusal = {
  RequestOutsideScope: 20,
  WarrantNotApproved: 21,
  WarrantExpired: 22,
  RequesterNotAuthenticated: 23,
} as const;
export type NodeRefusal = (typeof NodeRefusal)[keyof typeof NodeRefusal];

export interface Custodian {
  account: string;
  node: string;
  name: string;
  independent: boolean;
  accepted: boolean;
  /** `k_i·H`, 64 bytes, when posted. */
  keyShare?: Uint8Array;
}

export type Subject = { named: string } | { sealed: Uint8Array };

export interface Warrant {
  id: bigint;
  requester: string;
  subject: Subject;
  /** Unix seconds; `to` is exclusive. */
  from: number;
  to: number;
  embargoUntil: number;
  deliveryKey: Uint8Array;
  status: WarrantStatus;
  revealed?: string;
  /** Seats that have attested a disclosure. */
  attested: number[];
}

export interface Requester {
  country: string;
  active: boolean;
}

export interface RegistryPort {
  readonly id: string;
  phase(): Promise<Phase>;
  epoch(): Promise<number>;
  custodian(seat: number): Promise<Custodian | undefined>;
  pendingShare(seat: number): Promise<Uint8Array | undefined>;
  warrant(id: bigint): Promise<Warrant>;
  requester(account: string): Promise<Requester | undefined>;
  /** The country the policy contract holds for a verified (or formerly verified) account. */
  countryOf(account: string): Promise<string | undefined>;

  postKeyShare(seat: number, share: Uint8Array): Promise<string>;
  attestDisclosure(id: bigint, seat: number, scopeHash: Uint8Array, partialsHash: Uint8Array, eventCount: number): Promise<string>;
  logRefusal(seat: number, warrant: bigint, code: NodeRefusal, note: string): Promise<string>;
  revealSubject(id: bigint, subject: string, salt: Uint8Array): Promise<string>;
}

/** The preimage a sealed subject commits to: `xdr(ScVal::Address) || salt`. */
export function subjectPreimage(subject: string, salt: Uint8Array): Uint8Array {
  const x = new Address(subject).toScVal().toXDR();
  const out = new Uint8Array(x.length + salt.length);
  out.set(x);
  out.set(salt, x.length);
  return out;
}

// ------------------------------------------------------------ live

const bytes = (b: Native) => new Uint8Array(b as Buffer);
const num = (b: Native) => Number(b as bigint);

/** Unions arrive as `{ tag, values }` from the spec-built client. */
function union(v: Native): { tag: string; values: Native[] } {
  const u = v as { tag: string; values?: Native[] };
  return { tag: u.tag, values: u.values ?? [] };
}

function seats(m: Native): number[] {
  if (m instanceof Map) return [...m.keys()].map(Number);
  if (Array.isArray(m)) return m.map((e) => Number(Array.isArray(e) ? e[0] : e));
  return Object.keys((m ?? {}) as object).map(Number);
}

export class ChainRegistry implements RegistryPort {
  readonly id: string;

  constructor(
    private readonly net: Deployment,
    private readonly signer: Keypair,
  ) {
    this.id = net.contracts.registry;
  }

  private read<T>(method: string, args: Record<string, unknown> = {}) {
    return read<T>(this.net, this.id, method, args);
  }

  private async send(method: string, args: Record<string, unknown>): Promise<string> {
    return (await invoke(this.net, this.id, this.signer, method, args)).txHash;
  }

  async phase() {
    return num(await this.read<Native>('phase')) as Phase;
  }

  async epoch() {
    return num(await this.read<Native>('epoch'));
  }

  async custodian(seat: number) {
    const c = await this.read<Record<string, Native> | undefined>('custodian', { seat });
    if (!c) return undefined;
    return {
      account: String(c.account),
      node: String(c.node),
      name: String(c.name),
      independent: Boolean(c.independent),
      accepted: Boolean(c.accepted),
      keyShare: c.key_share ? bytes(c.key_share) : undefined,
    };
  }

  async pendingShare(seat: number) {
    const s = await this.read<Native | undefined>('pending_share', { seat });
    return s ? bytes(s) : undefined;
  }

  async warrant(id: bigint): Promise<Warrant> {
    const w = await this.read<Record<string, Native>>('warrant', { id });
    const s = union(w.subject);
    return {
      id,
      requester: String(w.requester),
      subject: s.tag === 'Named' ? { named: String(s.values[0]) } : { sealed: bytes(s.values[0]) },
      from: num(w.from),
      to: num(w.to),
      embargoUntil: num(w.embargo_until),
      deliveryKey: bytes(w.delivery_key),
      status: num(w.status) as WarrantStatus,
      revealed: w.revealed ? String(w.revealed) : undefined,
      attested: seats(w.attestations),
    };
  }

  async requester(account: string) {
    const r = await this.read<Record<string, Native> | undefined>('requester', { account });
    if (!r) return undefined;
    return { country: String(r.country), active: num(r.status) === 0 };
  }

  async countryOf(account: string) {
    const c = await read<Native | undefined>(this.net, this.net.contracts.policy, 'country_of', { account });
    return c ? String(c) : undefined;
  }

  postKeyShare(seat: number, share: Uint8Array) {
    return this.send('post_key_share', { seat, share: Buffer.from(share) });
  }

  attestDisclosure(id: bigint, seat: number, scopeHash: Uint8Array, partialsHash: Uint8Array, eventCount: number) {
    return this.send('attest_disclosure', {
      id,
      seat,
      scope_hash: Buffer.from(scopeHash),
      partials_hash: Buffer.from(partialsHash),
      event_count: eventCount,
    });
  }

  logRefusal(seat: number, warrant: bigint, code: NodeRefusal, note: string) {
    return this.send('log_refusal', { seat, warrant, code, note });
  }

  revealSubject(id: bigint, subject: string, salt: Uint8Array) {
    return this.send('reveal_subject', { id, subject, salt: Buffer.from(salt) });
  }
}
