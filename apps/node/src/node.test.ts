import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256 } from '@noble/hashes/sha2.js';
import { Keypair } from '@stellar/stellar-sdk';
import {
  GRUMPKIN_ORDER,
  H,
  accountKeys,
  box,
  buildTransfer,
  bytesToBigint,
  emptyWallet,
  initCrypto,
  mul,
  pointFromBytes,
  pointToBytes,
} from '@warrant-desk/sdk';
import {
  type Seat,
  combinePartials,
  lagrangeAtZero,
  openTransfer,
  randomScalar,
  verifyPartial,
} from '@warrant-desk/sdk/threshold';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeDealingMessage, openDealingMessage, currentRound } from './dkg.js';
import { type DisclosurePlaintext, disclosureAad, proofContext } from './disclosure.js';
import { EventIndex, type IndexedEvent } from './eventIndex.js';
import { CustodianNode, type DisclosureResponse } from './node.js';
import { HttpPeers } from './peers.js';
import { Phase, WarrantStatus, subjectPreimage } from './registry.js';
import { buildServer } from './server.js';
import { Store } from './store.js';
import { MemoryRegistry } from './test/memoryRegistry.js';

const TOKEN = 'CD32XH2IJTPH6FLY4ORDYVV7BXJWP3VTF5UHZZETP2WSCJSFM6LFEB6M';
const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);
const quiet = { info() {}, warn() {}, error() {} };

interface Running {
  node: CustodianNode;
  app: FastifyInstance;
  store: Store;
  url: string;
}

const reg = new MemoryRegistry();
const urls: Record<number, string> = {};
const running = new Map<Seat, Running>();
const retired: Running[] = [];

async function start(seat: Seat, key = Keypair.random()): Promise<Running> {
  const dir = mkdtempSync(join(tmpdir(), `wd-node-${seat}-`));
  const store = new Store(dir, randomBytes(32));
  const node = new CustodianNode(seat, key, reg, store, new EventIndex(dir, 0), new HttpPeers(urls, seat, 2000), quiet);
  const app = await buildServer(node);
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  urls[seat] = url;
  const r = { node, app, store, url };
  running.set(seat, r);
  return r;
}

async function tickUntil(done: () => boolean | Promise<boolean>, rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    for (const r of running.values()) await r.node.tick();
    if (await done()) return;
  }
  throw new Error('nodes did not converge');
}

async function post(seat: Seat, id: bigint, body?: object) {
  const res = await fetch(`${urls[seat]}/warrants/${id}/disclosure`, {
    method: 'POST',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as DisclosureResponse & { error?: string; refusal?: { code: number } } };
}

// ------------------------------------------------------------ the people and their transfers

const ada = Keypair.random().publicKey();
const bola = Keypair.random().publicKey();
const chidi = Keypair.random().publicKey();
const requester = Keypair.random().publicKey();
const keys = (a: string) => ({ ...accountKeys(randomScalar() % 2n ** 250n, TOKEN), address: a });
let people: Record<'ada' | 'bola' | 'chidi', ReturnType<typeof keys>>;

interface Sent {
  event: IndexedEvent;
  amount: bigint;
  payload: ReturnType<typeof buildTransfer>['payload'];
}

let groupKey: ReturnType<typeof pointFromBytes>;
const sent: Sent[] = [];

function transfer(from: keyof typeof people, to: keyof typeof people, amount: bigint, at: number): Sent {
  const sender = people[from];
  const wallet = { ...emptyWallet(), spend: { v: 10_000_000_000n, r: randomScalar() } };
  const built = buildTransfer(sender, wallet, amount, { pvk: people[to].PVK, auditorKey: groupKey }, groupKey);
  const event: IndexedEvent = {
    id: `${String(at).padStart(19, '0')}-0000000001`,
    ledger: at,
    at,
    txHash: Buffer.from(sha256(built.payload.r_e_point)).toString('hex'),
    kind: 'transfer',
    from: sender.address,
    to: people[to].address,
    R: Buffer.from(built.payload.r_e_point).toString('hex'),
  };
  const s = { event, amount, payload: built.payload };
  sent.push(s);
  return s;
}

function indexEverywhere() {
  for (const r of running.values()) {
    r.node.index.add(sent.map((s) => s.event));
    r.node.index.saveCursor({ ledger: 1, syncedAt: now() });
  }
}

/** What the authority's client does with a node's response. */
function openDisclosure(secret: Uint8Array, id: bigint, r: DisclosureResponse): DisclosurePlaintext {
  const bytes = box.open(secret, r.box as box.Sealed, disclosureAad(reg.id, id, r.seat));
  expect(Buffer.from(sha256(bytes)).toString('hex')).toBe(r.partialsHash);
  const onChain = reg.warrants.get(id)!.attestations.get(r.seat)!;
  expect(onChain).toBe(`${r.scopeHash}:${r.partialsHash}`);
  return JSON.parse(new TextDecoder().decode(bytes));
}

function amountsFrom(id: bigint, a: DisclosurePlaintext, b: DisclosurePlaintext): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const ea of a.events) {
    const eb = b.events.find((e) => e.id === ea.id)!;
    const R = pointFromBytes(Buffer.from(ea.R, 'hex'));
    const parts = [ea, eb].map((e, i) => {
      const seat = (i === 0 ? a : b).seat;
      const p = { seat, point: pointFromBytes(Buffer.from(e.P, 'hex')), c: BigInt(e.c), z: BigInt(e.z) };
      const K = pointFromBytes(reg.seats.get(seat)!.keyShare!);
      expect(verifyPartial(p, K, R, proofContext(reg.id, id, e.id))).toBe(true);
      // The proof is bound to its warrant: it does not verify for another.
      expect(verifyPartial(p, K, R, proofContext(reg.id, id + 100n, e.id))).toBe(false);
      return p;
    });
    const S = combinePartials(parts);
    const s = sent.find((x) => x.event.id === ea.id)!;
    const big = (b: Uint8Array) => bytesToBigint(b);
    const opened = openTransfer(S, {
      sigma: big(s.payload.sigma),
      cTransfer: pointFromBytes(s.payload.c_transfer),
      cSpendNew: pointFromBytes(s.payload.c_spend_new),
      vTildeAudR: big(s.payload.v_tilde_aud_r),
      rTildeAudR: big(s.payload.r_tilde_aud_r),
      vTildeAudS: big(s.payload.v_tilde_aud_s),
      bTildeAudS: big(s.payload.b_tilde_aud_s),
      rTildeAudS: big(s.payload.r_tilde_aud_s),
    });
    out.set(ea.id, opened.amount);
  }
  return out;
}

beforeAll(async () => {
  await initCrypto();
  people = { ada: keys(ada), bola: keys(bola), chidi: keys(chidi) };
  for (const seat of [1, 2, 3] as Seat[]) {
    const key = Keypair.random();
    reg.seat(seat, key.publicKey());
    await start(seat, key);
  }
  reg.requesters.set(requester, { country: 'NG', active: true });
  reg.countries.set(ada, 'NG');
  reg.countries.set(bola, 'NG');
});

afterAll(async () => {
  for (const r of [...running.values(), ...retired]) await r.app.close();
});

describe('custodian nodes', () => {
  it('answers a browser opening the node address', async () => {
    const res = await fetch(urls[1], { headers: { accept: 'text/html' } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('This node is running');
  });

  it('generate the auditor key together, without any of them holding it', async () => {
    await tickUntil(async () => {
      for (const r of running.values()) await r.node.promote();
      return reg.phaseNow === Phase.Active && [...running.values()].every((r) => r.store.load().share);
    });
    expect(reg.epochNow).toBe(1);
    const k = Object.fromEntries([...running].map(([s, r]) => [s, BigInt(r.store.load().share!.value)]));
    const pair = (a: Seat, b: Seat) => (lagrangeAtZero(a, [a, b]) * k[a] + lagrangeAtZero(b, [a, b]) * k[b]) % GRUMPKIN_ORDER;
    groupKey = pointFromBytes(reg.groupKey!);
    for (const [a, b] of [[1, 2], [1, 3], [2, 3]] as [Seat, Seat][]) {
      expect(mul(H, pair(a, b)).equals(groupKey)).toBe(true);
    }
    // Dealings are wiped once the key is in force.
    for (const r of running.values()) expect(r.store.load().dealings).toEqual({});
  });

  it('rejects a dealing that is not signed by the dealer seat', async () => {
    reg.startResharing();
    const round = (await currentRound(reg))!;
    const impostor = Keypair.random();
    const m = makeDealingMessage(reg.id, round, 2, 1, ['00'.repeat(64), '00'.repeat(64)], 5n, impostor);
    expect(() => openDealingMessage(reg.id, round, m, 1, running.get(1)!.node.key)).toThrow(/not signed by seat 2/);
    reg.phaseNow = Phase.Active;
  });

  it('files a warrant, refuses disclosure until it is approved, then opens the period amounts', async () => {
    const t = now();
    const out = transfer('ada', 'bola', 2_500_000_000n, t - 50 * DAY);
    const incoming = transfer('bola', 'ada', 40_000_000n, t - 45 * DAY);
    transfer('ada', 'bola', 11_000_000n, t - 70 * DAY); // before the window
    indexEverywhere();

    const delivery = box.x25519Keypair();
    reg.file({
      id: 8n, requester, subject: { named: ada }, from: t - 60 * DAY, to: t - 35 * DAY, embargoUntil: 0,
      deliveryKey: delivery.publicKey,
    });
    expect(reg.warrants.get(8n)!.status).toBe(WarrantStatus.Pending);

    const refused = await post(1, 8n);
    expect(refused.status).toBe(403);
    expect(refused.body.refusal?.code).toBe(21);
    expect(reg.warrants.get(8n)!.status).toBe(WarrantStatus.Pending);
    expect(reg.refusals.some((x) => x.warrant === 8n && x.code === 21)).toBe(true);

    reg.setStatus(8n, WarrantStatus.Approved);
    const one = await post(1, 8n);
    expect(one.status).toBe(200);
    expect(reg.warrants.get(8n)!.status).toBe(WarrantStatus.Approved);
    const two = await post(2, 8n);
    expect(two.status).toBe(200);
    expect(reg.warrants.get(8n)!.status).toBe(WarrantStatus.Disclosed);

    const amounts = amountsFrom(
      8n,
      openDisclosure(delivery.secretKey, 8n, one.body),
      openDisclosure(delivery.secretKey, 8n, two.body),
    );
    expect(amounts.get(out.event.id)).toBe(2_500_000_000n);
    expect(amounts.get(incoming.event.id)).toBe(40_000_000n);
    expect(amounts.size).toBe(2);
  });

  it('discloses exactly the subject’s transfers in the warrant period, openable only with two nodes', async () => {
    const t = now();
    const out = transfer('ada', 'bola', 1_250_000_000n, t - 20 * DAY);
    const incoming = transfer('bola', 'ada', 75_000_000n, t - 10 * DAY);
    transfer('ada', 'bola', 9_000_000n, t - 40 * DAY); // before the window
    transfer('bola', 'chidi', 3_000_000n, t - 15 * DAY); // not the subject
    indexEverywhere();

    const delivery = box.x25519Keypair();
    reg.file({
      id: 1n, requester, subject: { named: ada }, from: t - 30 * DAY, to: t - DAY, embargoUntil: 0,
      deliveryKey: delivery.publicKey, status: WarrantStatus.Approved,
    });

    const one = await post(1, 1n);
    expect(one.status).toBe(200);
    expect(reg.warrants.get(1n)!.status).toBe(WarrantStatus.Approved);
    const again = await post(1, 1n);
    expect(again.body.partialsHash).toBe(one.body.partialsHash);
    const two = await post(2, 1n);
    expect(two.status).toBe(200);
    expect(two.body.scopeHash).toBe(one.body.scopeHash);
    expect(reg.warrants.get(1n)!.status).toBe(WarrantStatus.Disclosed);

    const a = openDisclosure(delivery.secretKey, 1n, one.body);
    const b = openDisclosure(delivery.secretKey, 1n, two.body);
    expect(a.events.map((e) => e.id).sort()).toEqual([out.event.id, incoming.event.id].sort());
    const amounts = amountsFrom(1n, a, b);
    expect(amounts.get(out.event.id)).toBe(1_250_000_000n);
    expect(amounts.get(incoming.event.id)).toBe(75_000_000n);

    // Someone else holding the boxes learns nothing.
    expect(() => box.open(box.x25519Keypair().secretKey, one.body.box as box.Sealed, disclosureAad(reg.id, 1n, 1))).toThrow();
    // The third node has nothing left to add.
    expect((await post(3, 1n)).status).toBe(409);
  });

  it('refuses on the record, once per warrant and reason', async () => {
    const t = now();
    reg.file({ id: 2n, requester, subject: { named: ada }, from: t - 30 * DAY, to: t - DAY, embargoUntil: 0, deliveryKey: box.x25519Keypair().publicKey });
    const r = await post(1, 2n);
    expect(r.status).toBe(403);
    expect(r.body.refusal?.code).toBe(21);
    await post(1, 2n);
    expect(reg.refusals.filter((x) => x.warrant === 2n)).toHaveLength(1);

    reg.file({
      id: 3n, requester, subject: { named: ada }, from: t - DAY, to: t + DAY, embargoUntil: 0,
      deliveryKey: box.x25519Keypair().publicKey, status: WarrantStatus.Approved,
    });
    const open = await post(1, 3n);
    expect(open.status).toBe(409);
    expect(open.body.error).toMatch(/still open/);
  });

  it('checks a sealed subject against its commitment and unseals it when the embargo ends', async () => {
    const t = now();
    const salt = randomBytes(32);
    const delivery = box.x25519Keypair();
    reg.file({
      id: 4n, requester, subject: { sealed: sha256(subjectPreimage(ada, salt)) }, from: t - 30 * DAY, to: t - DAY,
      embargoUntil: t + 2, deliveryKey: delivery.publicKey, status: WarrantStatus.Approved,
    });
    expect((await post(1, 4n)).status).toBe(400);
    const wrong = await post(1, 4n, { subject: bola, salt: salt.toString('hex') });
    expect(wrong.status).toBe(403);
    expect(wrong.body.refusal?.code).toBe(20);

    const ok = await post(1, 4n, { subject: ada, salt: salt.toString('hex') });
    expect(ok.status).toBe(200);
    expect(openDisclosure(delivery.secretKey, 4n, ok.body).subject).toBe(ada);

    await running.get(1)!.node.tick();
    expect(reg.warrants.get(4n)!.revealed).toBeUndefined();
    await new Promise((r) => setTimeout(r, 2100));
    await running.get(1)!.node.tick();
    expect(reg.warrants.get(4n)!.revealed).toBe(ada);
  });

  it('discloses about a sealed subject that was never verified, but not one verified elsewhere', async () => {
    const t = now();
    const stranger = Keypair.random().publicKey();
    const kofi = Keypair.random().publicKey();
    reg.countries.set(kofi, 'GH');
    for (const [id, who] of [[6n, stranger], [7n, kofi]] as const) {
      const salt = randomBytes(32);
      reg.file({
        id, requester, subject: { sealed: sha256(subjectPreimage(who, salt)) }, from: t - 30 * DAY, to: t - DAY,
        embargoUntil: t + 3600, deliveryKey: box.x25519Keypair().publicKey, status: WarrantStatus.Approved,
      });
      const r = await post(1, id, { subject: who, salt: salt.toString('hex') });
      if (who === stranger) expect(r.status).toBe(200);
      else {
        expect(r.status).toBe(403);
        expect(r.body.refusal?.code).toBe(20);
      }
    }
  });

  it('hands a replaced seat a fresh share of the same key', async () => {
    const before = Buffer.from(reg.groupKey!).toString('hex');
    const old = running.get(3)!;
    retired.push(old);
    running.delete(3);
    const key = Keypair.random();
    reg.replace(3, key.publicKey());
    // Only the two remaining holders deal.
    expect((await currentRound(reg))!.dealers).toEqual([1, 2]);
    const fresh = await start(3, key);
    fresh.node.index.add(sent.map((s) => s.event));
    fresh.node.index.saveCursor({ ledger: 1, syncedAt: now() });

    await tickUntil(async () => {
      for (const r of running.values()) await r.node.promote();
      return reg.phaseNow === Phase.Active && [...running.values()].every((r) => r.store.load().share?.epoch === 2);
    });
    expect(Buffer.from(reg.groupKey!).toString('hex')).toBe(before);

    const t = now();
    const delivery = box.x25519Keypair();
    reg.file({
      id: 5n, requester, subject: { named: ada }, from: t - 30 * DAY, to: t - DAY, embargoUntil: 0,
      deliveryKey: delivery.publicKey, status: WarrantStatus.Approved,
    });
    const a = await post(3, 5n);
    const b = await post(2, 5n);
    expect([a.status, b.status]).toEqual([200, 200]);
    const amounts = amountsFrom(5n, openDisclosure(delivery.secretKey, 5n, a.body), openDisclosure(delivery.secretKey, 5n, b.body));
    expect([...amounts.values()].sort()).toEqual([1_250_000_000n, 75_000_000n].sort());
    expect(pointToBytes(groupKey)).toEqual(reg.groupKey);
  });
});
