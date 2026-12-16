/**
 * One node's disclosure for one warrant: a partial decryption with a DLEQ
 * proof for every withdrawal and transfer of the subject inside the
 * warrant's window, sealed to the warrant's delivery key.
 *
 * The authority opens the box, checks `sha256(plaintext)` against this
 * node's on-chain attestation, verifies each proof against the seat's public
 * share, combines two nodes' partials per event, and opens the event's
 * auditor ciphertexts — each opening is checked against the commitment
 * carried by the transaction, so nothing can be made up along the way.
 *
 * A transfer's auditor ciphertexts share one ephemeral key for both sides.
 * Disclosing a transfer the subject received therefore also opens the
 * sender's balance after it; this is how the token's auditor encryption
 * works, and the scope is listed on-chain by event count and hash.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { box, pointFromBytes, pointToBytes, toHex32 } from '@warrant-desk/sdk';
import { type Seat, partialDecrypt } from '@warrant-desk/sdk/threshold';
import type { IndexedEvent } from './eventIndex.js';

export interface DisclosedEvent extends IndexedEvent {
  /** `k_seat·R`, 64-byte hex. */
  P: string;
  c: string;
  z: string;
}

export interface DisclosurePlaintext {
  version: 1;
  registry: string;
  warrant: string;
  seat: Seat;
  epoch: number;
  /** `k_seat·H` the proofs verify against. */
  publicShare: string;
  subject: string;
  from: number;
  to: number;
  scopeHash: string;
  events: DisclosedEvent[];
}

export interface Disclosure {
  scopeHash: Uint8Array;
  partialsHash: Uint8Array;
  eventCount: number;
  box: box.Sealed;
}

const enc = new TextEncoder();
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/** Binds a proof to one event of one warrant: it cannot be replayed into another disclosure. */
export const proofContext = (registry: string, warrant: bigint, eventId: string) => enc.encode(`${registry}|${warrant}|${eventId}`);

/** What two nodes must agree on: the ids of the events in scope, sorted. */
export function scopeHash(events: { id: string }[]): Uint8Array {
  return sha256(enc.encode(events.map((e) => e.id).sort().join('\n')));
}

export const disclosureAad = (registry: string, warrant: bigint, seat: Seat) =>
  enc.encode(`warrant-desk/disclosure/v1|${registry}|${warrant}|${seat}`);

export function disclose(args: {
  registry: string;
  warrant: bigint;
  deliveryKey: Uint8Array;
  seat: Seat;
  epoch: number;
  share: bigint;
  publicShare: Uint8Array;
  subject: string;
  from: number;
  to: number;
  events: IndexedEvent[];
}): Disclosure {
  const events = [...args.events].sort((a, b) => (a.id < b.id ? -1 : 1));
  const scope = scopeHash(events);
  const disclosed = events.map((e): DisclosedEvent => {
    const R = pointFromBytes(Uint8Array.from(Buffer.from(e.R, 'hex')));
    const p = partialDecrypt(args.seat, args.share, R, proofContext(args.registry, args.warrant, e.id));
    return { ...e, P: hex(pointToBytes(p.point)), c: toHex32(p.c), z: toHex32(p.z) };
  });
  const plain: DisclosurePlaintext = {
    version: 1,
    registry: args.registry,
    warrant: args.warrant.toString(),
    seat: args.seat,
    epoch: args.epoch,
    publicShare: hex(args.publicShare),
    subject: args.subject,
    from: args.from,
    to: args.to,
    scopeHash: hex(scope),
    events: disclosed,
  };
  const bytes = enc.encode(JSON.stringify(plain));
  return {
    scopeHash: scope,
    partialsHash: sha256(bytes),
    eventCount: events.length,
    box: box.seal(args.deliveryKey, bytes, disclosureAad(args.registry, args.warrant, args.seat)),
  };
}
