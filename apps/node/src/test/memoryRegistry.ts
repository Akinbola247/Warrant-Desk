/**
 * The registry's rules for custodians and warrants, in memory, for tests of
 * three nodes talking to each other. Mirrors contracts/registry: the line
 * check on public shares, same-key resharing, two matching attestations,
 * refusals and reveals.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { ChainError } from '@warrant-desk/chain';
import { pointFromBytes, pointToBytes } from '@warrant-desk/sdk';
import { keyFromPublicShares } from '@warrant-desk/sdk/threshold';
import {
  type Custodian,
  type NodeRefusal,
  Phase,
  type RegistryPort,
  type Requester,
  type Warrant,
  WarrantStatus,
  subjectPreimage,
} from '../registry.js';

export interface Refusal {
  seat: number;
  warrant: bigint;
  code: NodeRefusal;
  note: string;
}

let txs = 0;
const tx = () => `tx${++txs}`;
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

export class MemoryRegistry implements RegistryPort {
  readonly id = 'CMEMORYREGISTRY';
  phaseNow: Phase = Phase.Forming;
  epochNow = 0;
  groupKey?: Uint8Array;
  seats = new Map<number, Custodian>();
  pending = new Map<number, Uint8Array>();
  warrants = new Map<bigint, Warrant & { attestations: Map<number, string> }>();
  requesters = new Map<string, Requester>();
  countries = new Map<string, string>();
  refusals: Refusal[] = [];
  /** Calls made by nodes, for assertions. */
  calls: { method: string; seat?: number }[] = [];

  seat(seat: number, node: string, independent = true) {
    this.seats.set(seat, { account: `GACCOUNT${seat}`, node, name: `Custodian ${seat}`, independent, accepted: true });
  }

  async phase() {
    return this.phaseNow;
  }
  async epoch() {
    return this.epochNow;
  }
  async custodian(seat: number) {
    const c = this.seats.get(seat);
    return c && { ...c };
  }
  async pendingShare(seat: number) {
    return this.pending.get(seat);
  }
  async warrant(id: bigint) {
    const w = this.warrants.get(id);
    if (!w) throw new ChainError('warrant failed', 320);
    return { ...w, attested: [...w.attestations.keys()] };
  }
  async requester(account: string) {
    return this.requesters.get(account);
  }
  async countryOf(account: string) {
    return this.countries.get(account);
  }

  async postKeyShare(seat: number, share: Uint8Array) {
    this.calls.push({ method: 'post_key_share', seat });
    pointFromBytes(share);
    if (this.phaseNow === Phase.Forming) {
      this.seats.get(seat)!.keyShare = share;
      const all = [1, 2, 3].map((s) => this.seats.get(s)?.keyShare);
      if (all.every(Boolean)) {
        this.groupKey = this.derive(all as Uint8Array[]);
        this.phaseNow = Phase.Active;
        this.epochNow = 1;
      }
    } else if (this.phaseNow === Phase.Resharing) {
      this.pending.set(seat, share);
      const all = [1, 2, 3].map((s) => this.pending.get(s));
      if (all.every(Boolean)) {
        if (hex(this.derive(all as Uint8Array[])) !== hex(this.groupKey!)) {
          this.pending.delete(seat);
          throw new ChainError('post_key_share failed: SharesChangeKey', 328);
        }
        [1, 2, 3].forEach((s, i) => (this.seats.get(s)!.keyShare = all[i]));
        this.pending.clear();
        this.epochNow += 1;
        this.phaseNow = Phase.Active;
      }
    } else {
      throw new ChainError('post_key_share failed: WrongPhase', 301);
    }
    return tx();
  }

  private derive(all: Uint8Array[]): Uint8Array {
    try {
      const [a, b, c] = all.map(pointFromBytes);
      return pointToBytes(keyFromPublicShares(a, b, c));
    } catch {
      throw new ChainError('post_key_share failed: SharesInconsistent', 304);
    }
  }

  /** `ReplaceCustodian` after its timelock. */
  replace(seat: number, node: string) {
    this.seat(seat, node);
    this.startResharing();
  }

  startResharing() {
    this.phaseNow = Phase.Resharing;
  }

  file(w: Omit<Warrant, 'attested' | 'status' | 'revealed'> & { status?: WarrantStatus }) {
    this.warrants.set(w.id, { ...w, status: w.status ?? WarrantStatus.Pending, attested: [], attestations: new Map() });
  }

  setStatus(id: bigint, status: WarrantStatus) {
    this.warrants.get(id)!.status = status;
  }

  async attestDisclosure(id: bigint, seat: number, scopeHash: Uint8Array, partialsHash: Uint8Array, _count: number) {
    this.calls.push({ method: 'attest_disclosure', seat });
    const w = this.warrants.get(id)!;
    if (!this.seats.get(seat)?.keyShare) throw new ChainError('attest failed', 302);
    if (w.status !== WarrantStatus.Approved) throw new ChainError('attest failed', 321);
    if (w.attestations.has(seat)) throw new ChainError('attest failed', 311);
    const matched = [...w.attestations.values()].some((a) => a.startsWith(hex(scopeHash)));
    w.attestations.set(seat, `${hex(scopeHash)}:${hex(partialsHash)}`);
    if (matched) w.status = WarrantStatus.Disclosed;
    return tx();
  }

  async logRefusal(seat: number, warrant: bigint, code: NodeRefusal, note: string) {
    this.calls.push({ method: 'log_refusal', seat });
    this.refusals.push({ seat, warrant, code, note });
    return tx();
  }

  async revealSubject(id: bigint, subject: string, salt: Uint8Array) {
    this.calls.push({ method: 'reveal_subject' });
    const w = this.warrants.get(id)!;
    if (!('sealed' in w.subject)) throw new ChainError('reveal failed', 323);
    if (w.revealed) throw new ChainError('reveal failed', 324);
    if (hex(sha256(subjectPreimage(subject, salt))) !== hex(w.subject.sealed)) throw new ChainError('reveal failed', 325);
    w.revealed = subject;
    return tx();
  }
}
