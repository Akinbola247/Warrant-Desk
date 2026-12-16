/**
 * Key generation and resharing between nodes.
 *
 * Rounds are derived from chain state, so every node agrees on them without
 * talking: forming starts once all three seats are accepted; resharing starts
 * when the registry enters `Resharing` (a custodian was replaced, or shares
 * are refreshed). Dealers are every seat while forming, and while resharing
 * the seats that still hold a public share on-chain.
 *
 * Transport is pull: each node serves, per round and recipient, its dealing
 * commitments and the recipient's share sealed to that recipient's node key.
 * The dealing is signed with the dealer's node key, so where a dealing comes
 * from does not matter, only who signed it. The registry is the broadcast
 * channel's referee: shares derived from inconsistent commitments are not on
 * one line, and the contract refuses them.
 */
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { type Point, bigintToBytes32, bytesToBigint, mul, H, pointFromBytes, pointToBytes } from '@warrant-desk/sdk';
import { box } from '@warrant-desk/sdk';
import { type Seat, SEATS, lagrangeAtZero, verifyDealtShare } from '@warrant-desk/sdk/threshold';
import { sha256 } from '@noble/hashes/sha2.js';
import { type Custodian, Phase, type RegistryPort } from './registry.js';

export interface Round {
  id: string;
  kind: 'form' | 'reshare';
  /** The epoch the round's shares belong to. */
  epoch: number;
  dealers: Seat[];
  /** Every seat receives. */
  nodes: Record<Seat, string>;
  /** Dealers' current public shares, while resharing. */
  dealerShares: Partial<Record<Seat, Point>>;
}

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const unhex = (s: string) => Uint8Array.from(Buffer.from(s, 'hex'));

/** The round the council is in, or `undefined` when there is nothing to generate. */
export async function currentRound(reg: RegistryPort): Promise<Round | undefined> {
  const phase = await reg.phase();
  if (phase === Phase.Active) return undefined;
  const seats = await Promise.all(SEATS.map((s) => reg.custodian(s)));
  if (seats.some((c) => !c?.accepted)) return undefined;
  const cs = seats as Custodian[];
  const nodes = Object.fromEntries(cs.map((c, i) => [SEATS[i], c.node])) as Record<Seat, string>;
  const tag = hex(sha256(new TextEncoder().encode(`${reg.id}|${cs.map((c) => c.node).join('|')}`))).slice(0, 16);
  if (phase === Phase.Forming) {
    return { id: `form-${tag}`, kind: 'form', epoch: 1, dealers: [...SEATS], nodes, dealerShares: {} };
  }
  const epoch = (await reg.epoch()) + 1;
  const dealers = SEATS.filter((_, i) => cs[i].keyShare);
  const dealerShares = Object.fromEntries(dealers.map((s) => [s, pointFromBytes(cs[s - 1].keyShare!)]));
  return { id: `reshare-${epoch}-${tag}`, kind: 'reshare', epoch, dealers, nodes, dealerShares };
}

// ------------------------------------------------------------ wire format

export interface DealingMessage {
  round: string;
  dealer: Seat;
  recipient: Seat;
  /** `[c0·H, c1·H]`, 64-byte hex each. */
  commitments: [string, string];
  share: box.Sealed;
  /** ed25519 signature by the dealer's node key, base64. */
  signature: string;
}

const enc = new TextEncoder();

function signed(registry: string, m: Omit<DealingMessage, 'signature'>): Buffer {
  return Buffer.from(
    ['warrant-desk/dkg/v1', registry, m.round, m.dealer, m.recipient, ...m.commitments, m.share.epk, m.share.nonce, m.share.ciphertext].join('\n'),
  );
}

const aad = (registry: string, round: string, dealer: Seat, recipient: Seat) =>
  enc.encode(`warrant-desk/dkg/v1|${registry}|${round}|${dealer}|${recipient}`);

/** X25519 key of a node, from its on-chain ed25519 address. */
export const nodeBoxKey = (address: string) => box.edPublicToX25519(StrKey.decodeEd25519PublicKey(address));

export function makeDealingMessage(
  registry: string,
  round: Round,
  dealer: Seat,
  recipient: Seat,
  commitments: [string, string],
  share: bigint,
  key: Keypair,
): DealingMessage {
  const sealed = box.seal(nodeBoxKey(round.nodes[recipient]), bigintToBytes32(share), aad(registry, round.id, dealer, recipient));
  const m = { round: round.id, dealer, recipient, commitments, share: sealed };
  return { ...m, signature: Buffer.from(key.sign(signed(registry, m))).toString('base64') };
}

/**
 * Checks and opens a dealing addressed to this node. Returns the share and
 * the dealer's commitments, or throws saying why the dealing is not usable.
 */
export function openDealingMessage(
  registry: string,
  round: Round,
  m: DealingMessage,
  me: Seat,
  key: Keypair,
): { share: bigint; commitments: [Point, Point] } {
  if (m.round !== round.id || m.recipient !== me || !round.dealers.includes(m.dealer)) {
    throw new Error('dealing is for another round, recipient or dealer');
  }
  const { signature, ...body } = m;
  if (!Keypair.fromPublicKey(round.nodes[m.dealer]).verify(signed(registry, body), Buffer.from(signature, 'base64'))) {
    throw new Error(`dealing is not signed by seat ${m.dealer}'s node`);
  }
  const commitments = m.commitments.map((c) => pointFromBytes(unhex(c))) as [Point, Point];
  const secret = box.edSeedToX25519(key.rawSecretKey());
  const share = bytesToBigint(box.open(secret, m.share, aad(registry, round.id, m.dealer, me)));
  if (!verifyDealtShare(share, me, commitments)) throw new Error(`seat ${m.dealer}'s share does not match its commitments`);
  if (round.kind === 'reshare') {
    // The dealer must reshare its own share: c0 = λ·k_dealer, checked as λ·K_dealer.
    const K = round.dealerShares[m.dealer]!;
    if (!commitments[0].equals(mul(K, lagrangeAtZero(m.dealer, round.dealers)))) {
      throw new Error(`seat ${m.dealer} did not reshare its current share`);
    }
  }
  return { share, commitments };
}

export const encodePoint = (p: Point) => hex(pointToBytes(p));
export const publicShareOf = (share: bigint) => pointToBytes(mul(H, share));
