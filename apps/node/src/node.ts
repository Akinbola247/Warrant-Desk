/**
 * A custodian node: holds one seat's key share, takes part in key generation
 * and resharing, and answers disclosure requests for approved warrants.
 *
 * Everything the node does is decided from chain state and its own event
 * index. It never takes the operator's word for which events a warrant
 * covers, and it records on-chain what it disclosed and what it refused.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import type { Keypair } from '@stellar/stellar-sdk';
import { ChainError, type Deployment } from '@warrant-desk/chain';
import { GRUMPKIN_ORDER, type Point, pointFromBytes, toHex32 } from '@warrant-desk/sdk';
import { type Seat, combineReceived, deal, dealReshare, groupKey } from '@warrant-desk/sdk/threshold';
import { type DealingMessage, type Round, currentRound, encodePoint, makeDealingMessage, openDealingMessage, publicShareOf } from './dkg.js';
import { disclose } from './disclosure.js';
import type { EventIndex, IndexedEvent } from './eventIndex.js';
import { NodeRefusal, Phase, type RegistryPort, WarrantStatus, subjectPreimage } from './registry.js';
import type { NodeState, Store, StoredDisclosure } from './store.js';

/** Seconds after a window closes before the node treats it as settled on-chain. */
export const SETTLE_SECONDS = 120;

export class NodeError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly refusal?: { code: NodeRefusal; tx?: string },
  ) {
    super(message);
  }
}

export interface Peers {
  dealing(dealer: Seat, round: string, recipient: Seat): Promise<DealingMessage>;
  /** The same page of indexed events from both other seats. */
  indexPages(after: string | undefined): Promise<[IndexedEvent[], IndexedEvent[]]>;
}

export interface Logger {
  info(o: object | string, msg?: string): void;
  warn(o: object | string, msg?: string): void;
  error(o: object | string, msg?: string): void;
}

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const unhex = (s: string) => Uint8Array.from(Buffer.from(s, 'hex'));
const scalar = (s: string) => BigInt(s);
/** A dealer's line `c0 + c1·seat`: the share it sends to `seat`. */
const lineAt = (c: [string, string], seat: Seat) => (scalar(c[0]) + scalar(c[1]) * BigInt(seat)) % GRUMPKIN_ORDER;
const now = () => Math.floor(Date.now() / 1000);
const statusName = Object.fromEntries(Object.entries(WarrantStatus).map(([k, v]) => [v, k.toLowerCase()]));

export interface DisclosureResponse {
  warrant: string;
  seat: Seat;
  eventCount: number;
  scopeHash: string;
  partialsHash: string;
  box: unknown;
  attestTx?: string;
}

export class CustodianNode {
  round?: Round;
  private locks = new Map<string, Promise<unknown>>();

  constructor(
    readonly seat: Seat,
    readonly key: Keypair,
    readonly registry: RegistryPort,
    private readonly store: Store,
    readonly index: EventIndex,
    private readonly peers: Peers,
    private readonly log: Logger,
    private readonly net?: Deployment,
  ) {}

  /** One pass of the node's duties. Each duty fails on its own. */
  async tick(): Promise<void> {
    const duties: [string, () => Promise<unknown>][] = [
      ['index', () => (this.net ? this.index.sync(this.net, (after) => this.peers.indexPages(after)) : Promise.resolve())],
      ['promote', () => this.promote()],
      ['keygen', () => this.keygen()],
      ['attest', () => this.retryAttestations()],
      ['reveal', () => this.revealDue()],
    ];
    for (const [name, duty] of duties) {
      try {
        await duty();
      } catch (err) {
        this.log.error({ duty: name, err: (err as Error).message }, 'duty failed');
      }
    }
  }

  // ---------------------------------------------------------- key generation

  /** Deals, collects and posts this seat's share for the current round. */
  async keygen(): Promise<void> {
    const round = await currentRound(this.registry);
    this.round = round;
    if (!round) return;
    if (await this.alreadyPosted(round)) return;

    let s = this.store.load();
    if (s.pending?.round === round.id) {
      await this.post(round, s);
      return;
    }

    if (round.dealers.includes(this.seat) && !s.dealings[round.id]) {
      s = this.store.update((st) => {
        let d;
        if (round.kind === 'form') {
          d = deal();
        } else {
          if (!st.share || st.share.epoch !== round.epoch - 1) {
            throw new Error(`cannot reshare: this node holds no share for epoch ${round.epoch - 1}`);
          }
          d = dealReshare(scalar(st.share.value), this.seat, round.dealers);
        }
        st.dealings = {
          [round.id]: {
            coefficients: [toHex32(d.coefficients[0]), toHex32(d.coefficients[1])],
            commitments: [encodePoint(d.commitments[0]), encodePoint(d.commitments[1])],
          },
        };
        st.received = { [round.id]: st.received[round.id] ?? {} };
        return st;
      });
      this.log.info({ round: round.id }, 'dealt');
    }

    for (const dealer of round.dealers) {
      if (s.received[round.id]?.[dealer]) continue;
      try {
        const got = dealer === this.seat ? this.ownShare(round, s) : this.open(round, await this.peers.dealing(dealer, round.id, this.seat));
        s = this.store.update((st) => {
          st.received[round.id] = { ...st.received[round.id], [dealer]: got };
          return st;
        });
        this.log.info({ round: round.id, dealer }, 'share received');
      } catch (err) {
        this.log.warn({ round: round.id, dealer, err: (err as Error).message }, 'no usable share yet');
      }
    }

    const got = s.received[round.id] ?? {};
    if (!round.dealers.every((d) => got[d])) return;
    const value = combineReceived(round.dealers.map((d) => scalar(got[d].share)));
    const all = round.dealers.map((d) => got[d].commitments.map((c) => pointFromBytes(unhex(c))) as [Point, Point]);
    if (round.kind === 'form') this.log.info({ round: round.id, groupKey: encodePoint(groupKey(all)) }, 'group key computed');
    s = this.store.update((st) => {
      st.pending = { round: round.id, epoch: round.epoch, value: toHex32(value) };
      return st;
    });
    await this.post(round, s);
  }

  private ownShare(round: Round, s: NodeState) {
    const d = s.dealings[round.id];
    return { share: toHex32(lineAt(d.coefficients, this.seat)), commitments: d.commitments };
  }

  private open(round: Round, m: DealingMessage) {
    const { share, commitments } = openDealingMessage(this.registry.id, round, m, this.seat, this.key);
    return { share: toHex32(share), commitments: commitments.map(encodePoint) as [string, string] };
  }

  private async alreadyPosted(round: Round): Promise<boolean> {
    if (round.kind === 'form') return Boolean((await this.registry.custodian(this.seat))?.keyShare);
    return Boolean(await this.registry.pendingShare(this.seat));
  }

  private async post(round: Round, s: NodeState): Promise<void> {
    const pub = publicShareOf(scalar(s.pending!.value));
    try {
      const tx = await this.registry.postKeyShare(this.seat, pub);
      this.store.update((st) => {
        if (st.pending) st.pending.postTx = tx;
        return st;
      });
      this.log.info({ round: round.id, publicShare: hex(pub), tx }, 'public share posted');
    } catch (err) {
      const code = err instanceof ChainError ? err.code : undefined;
      const why = code === 304 ? 'shares are not on one line: a dealer sent inconsistent commitments' : code === 305 ? 'fewer than two independent custodians' : undefined;
      this.log.error({ round: round.id, code, err: (err as Error).message, why }, 'could not post public share');
      throw err;
    }
  }

  /** Puts a posted share in force once the registry has accepted the whole set. */
  async promote(): Promise<void> {
    const s = this.store.load();
    if (!s.pending) return;
    if ((await this.registry.phase()) !== Phase.Active || (await this.registry.epoch()) !== s.pending.epoch) return;
    const onChain = (await this.registry.custodian(this.seat))?.keyShare;
    if (!onChain || hex(onChain) !== hex(publicShareOf(scalar(s.pending.value)))) return;
    this.store.update((st) => {
      st.share = { epoch: st.pending!.epoch, value: st.pending!.value };
      st.pending = undefined;
      st.dealings = {};
      st.received = {};
      return st;
    });
    this.log.info({ epoch: s.pending.epoch }, 'key share in force');
  }

  /** This node's dealing for `recipient` in the current round, if it has one. */
  dealingFor(roundId: string, recipient: Seat): DealingMessage | undefined {
    const round = this.round;
    if (!round || round.id !== roundId || !round.dealers.includes(this.seat)) return undefined;
    const d = this.store.load().dealings[roundId];
    if (!d) return undefined;
    return makeDealingMessage(this.registry.id, round, this.seat, recipient, d.commitments, lineAt(d.coefficients, recipient), this.key);
  }

  // ---------------------------------------------------------- disclosure

  /** Answers an authority's request; one disclosure per warrant, repeated requests get the same one. */
  requestDisclosure(id: bigint, opening?: { subject: string; salt: Uint8Array }): Promise<DisclosureResponse> {
    const k = id.toString();
    const prev = this.locks.get(k) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => this.discloseOnce(id, opening));
    this.locks.set(k, next);
    return next.finally(() => {
      if (this.locks.get(k) === next) this.locks.delete(k);
    });
  }

  private async discloseOnce(id: bigint, opening?: { subject: string; salt: Uint8Array }): Promise<DisclosureResponse> {
    await this.promote();
    const k = id.toString();
    const done = this.store.load().disclosures[k];
    if (done) {
      if (!done.attestTx) await this.attest(id, done).catch(() => undefined);
      return this.response(id, this.store.load().disclosures[k]);
    }

    const w = await this.registry.warrant(id);
    switch (w.status) {
      case WarrantStatus.Approved:
        break;
      case WarrantStatus.Expired:
        return this.refuse(id, NodeRefusal.WarrantExpired, 'the warrant expired before it was used');
      case WarrantStatus.Disclosed:
        throw new NodeError(409, 'two other custodians have already disclosed this warrant');
      default:
        return this.refuse(id, NodeRefusal.WarrantNotApproved, `the warrant is ${statusName[w.status]}`);
    }
    const requester = await this.registry.requester(w.requester);
    if (!requester?.active) return this.refuse(id, NodeRefusal.WarrantNotApproved, 'the requesting authority is suspended');

    let subject: string;
    let keep: StoredDisclosure['opening'];
    if ('named' in w.subject) {
      subject = w.subject.named;
    } else if (w.revealed) {
      subject = w.revealed;
    } else {
      if (!opening) throw new NodeError(400, 'this warrant is sealed: send the subject and salt it was filed with');
      if (hex(sha256(subjectPreimage(opening.subject, opening.salt))) !== hex(w.subject.sealed)) {
        return this.refuse(id, NodeRefusal.RequestOutsideScope, 'the account given does not match the sealed subject');
      }
      // A verified subject must be in the authority's country. One never
      // verified has no country on record, as the registry allows at filing.
      const country = await this.registry.countryOf(opening.subject);
      if (country !== undefined && country !== requester.country) {
        return this.refuse(id, NodeRefusal.RequestOutsideScope, `the sealed subject is verified in ${country}, not ${requester.country}`);
      }
      subject = opening.subject;
      keep = { subject, salt: hex(opening.salt) };
    }

    const settled = w.to + SETTLE_SECONDS;
    if (now() < settled) throw new NodeError(409, `the warrant's period is still open; disclosure is possible from ${new Date(settled * 1000).toISOString()}`);
    if (this.index.state.syncedAt < settled) throw new NodeError(503, 'this node is still indexing the warrant period; try again shortly');

    const s = this.store.load();
    if (!s.share) throw new NodeError(503, 'this node holds no key share');
    const share = scalar(s.share.value);
    const events = this.index.scope(subject, w.from, w.to);
    const d = disclose({
      registry: this.registry.id,
      warrant: id,
      deliveryKey: w.deliveryKey,
      seat: this.seat,
      epoch: s.share.epoch,
      share,
      publicShare: publicShareOf(share),
      subject,
      from: w.from,
      to: w.to,
      events,
    });
    const stored: StoredDisclosure = {
      scopeHash: hex(d.scopeHash),
      partialsHash: hex(d.partialsHash),
      eventCount: d.eventCount,
      box: d.box,
      at: now(),
      opening: keep,
      embargoUntil: w.embargoUntil,
    };
    this.store.update((st) => {
      st.disclosures[k] = stored;
      return st;
    });
    this.log.info({ warrant: k, events: d.eventCount, scopeHash: stored.scopeHash }, 'disclosed');
    await this.attest(id, stored).catch((err) => this.log.error({ warrant: k, err: (err as Error).message }, 'attestation failed; will retry'));
    return this.response(id, this.store.load().disclosures[k]);
  }

  private response(id: bigint, d: StoredDisclosure): DisclosureResponse {
    return {
      warrant: id.toString(),
      seat: this.seat,
      eventCount: d.eventCount,
      scopeHash: d.scopeHash,
      partialsHash: d.partialsHash,
      box: d.box,
      attestTx: d.attestTx,
    };
  }

  disclosure(id: bigint): DisclosureResponse | undefined {
    const d = this.store.load().disclosures[id.toString()];
    return d && this.response(id, d);
  }

  private async attest(id: bigint, d: StoredDisclosure): Promise<void> {
    let tx: string;
    try {
      tx = await this.registry.attestDisclosure(id, this.seat, unhex(d.scopeHash), unhex(d.partialsHash), d.eventCount);
    } catch (err) {
      if (!(err instanceof ChainError && err.code === 311)) throw err;
      tx = 'recorded';
    }
    this.store.update((st) => {
      st.disclosures[id.toString()].attestTx = tx;
      return st;
    });
  }

  /** Refuses on the record: once per warrant and reason, on-chain. */
  private async refuse(id: bigint, code: NodeRefusal, note: string): Promise<never> {
    const k = `${id}:${code}`;
    let tx = this.store.load().refusals[k];
    if (!tx) {
      tx = await this.registry.logRefusal(this.seat, id, code, note);
      this.store.update((st) => {
        st.refusals[k] = tx;
        return st;
      });
      this.log.warn({ warrant: id.toString(), code, note, tx }, 'refused');
    }
    throw new NodeError(403, note, { code, tx });
  }

  private async retryAttestations(): Promise<void> {
    for (const [k, d] of Object.entries(this.store.load().disclosures)) {
      if (d.attestTx) continue;
      const w = await this.registry.warrant(BigInt(k));
      if (w.attested.includes(this.seat)) {
        this.store.update((st) => {
          st.disclosures[k].attestTx = 'recorded';
          return st;
        });
      } else if (w.status === WarrantStatus.Approved) {
        await this.attest(BigInt(k), d);
      }
    }
  }

  /** Unseals sealed warrants this node disclosed once their embargo has ended. */
  private async revealDue(): Promise<void> {
    for (const [k, d] of Object.entries(this.store.load().disclosures)) {
      if (!d.opening || d.revealTx || d.embargoUntil > now()) continue;
      const w = await this.registry.warrant(BigInt(k));
      let tx = 'revealed';
      if (!w.revealed) {
        try {
          tx = await this.registry.revealSubject(BigInt(k), d.opening.subject, unhex(d.opening.salt));
          this.log.info({ warrant: k, tx }, 'sealed subject revealed at the end of its embargo');
        } catch (err) {
          if (!(err instanceof ChainError && err.code === 324)) throw err;
        }
      }
      this.store.update((st) => {
        st.disclosures[k].revealTx = tx;
        return st;
      });
    }
  }

  // ---------------------------------------------------------- status

  async status() {
    const s = this.store.load();
    return {
      seat: this.seat,
      node: this.key.publicKey(),
      registry: this.registry.id,
      round: this.round?.id ?? null,
      share: s.share ? { epoch: s.share.epoch, publicShare: hex(publicShareOf(scalar(s.share.value))) } : null,
      pending: s.pending ? { round: s.pending.round, epoch: s.pending.epoch, posted: Boolean(s.pending.postTx) } : null,
      disclosures: Object.keys(s.disclosures).length,
      index: { events: this.index.size, ledger: this.index.state.ledger, syncedAt: this.index.state.syncedAt },
    };
  }
}
