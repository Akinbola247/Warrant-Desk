import { createHash, randomUUID } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import { files, sealingKeypair } from '@warrant-desk/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Auth } from './auth.js';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import { Documents } from './documents.js';
import type { Mail, Mailer } from './mailer.js';
import { buildServer } from './server.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const db = connect(url);
const cfg = { ...loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: 'https://app.warrantdesk.test' }), documentsMaxBytes: 30_000_000 };
const REG = cfg.chain.contracts.registry;
const sent: Mail[] = [];
const mailer: Mailer = { configured: true, send: async (m) => void sent.push(m) };
let app: Awaited<ReturnType<typeof buildServer>>;

interface Person { id: string; cookie: string; credentialId: string; root: Uint8Array }
let n = 0;

async function person(name: string, opts: { ready?: boolean } = {}): Promise<Person> {
  const i = ++n;
  const id = (await db.query('insert into users (email, name) values ($1, $2) returning id', [`p${i}@example.org`, name])).rows[0].id as string;
  const credentialId = `passkey-of-person-${String(i).padStart(4, '0')}`;
  const root = new Uint8Array(32).fill(i);
  await db.query(`insert into passkeys (credential_id, user_id, public_key, device_type, backed_up) values ($1, $2, '\\x01', 'singleDevice', false)`, [credentialId, id]);
  const { token } = await new Auth(db, cfg, mailer).createSession(id, {});
  const p = { id, cookie: `wd_session=${token}`, credentialId, root };
  if (opts.ready !== false) await getReady(p);
  return p;
}
const getReady = async (p: Person) =>
  expect((await call(p, 'PUT', `/me/passkeys/${p.credentialId}/sealing-key`, { publicKey: b64(sealingKeypair(p.root).publicKey) })).statusCode).toBe(200);

async function org(kind: string, name: string, people: [Person, string][]) {
  const id = (await db.query(`insert into organizations (kind, legal_name, country, authority_kind) values ($1, $2, 'NG', $3) returning id`, [kind, name, kind === 'authority' ? 'tax_authority' : null])).rows[0].id as string;
  const account = Keypair.random().publicKey();
  await db.query(`insert into accounts (address, org_id, status) values ($1, $2, 'deployed')`, [account, id]);
  for (const [p, role] of people) await db.query('insert into memberships (user_id, org_id, role) values ($1, $2, $3)', [p.id, id, role]);
  return { id, account };
}

let events = 0;
async function event(name: string, topics: unknown[], data: object, at = new Date().toISOString()) {
  events++;
  await db.query(
    `insert into events (id, contract_id, ledger, closed_at, tx_hash, name, topics_xdr, value_xdr, data) values ($1,$2,$3,$4,$5,$6,'{}','',$7)`,
    [`${String(events).padStart(19, '0')}-0000000001`, REG, 1000 + events, at, `tx${events}`, name, JSON.stringify({ topics, data })],
  );
}
const file = (id: number, account: string, hash: string, at?: string) =>
  event('warrant_filed', [String(id), ['Sealed', 'ff'.repeat(32)]], { requester: account, kind: 0, from: '1700000000', to: '1702000000', embargo_until: '1800000000', doc_hash: hash, reference: `R/${id}`, delivery_key: 'cd'.repeat(32) }, at);

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const call = (p: Person | null, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: object) =>
  app.inject({ method, url: path, payload, headers: p ? { cookie: p.cookie } : {} });

/** What the browser does: asks who it is for, encrypts, and shares the key with each of them. */
async function add(p: Person, kind: string, orgId: string, text: string, extra: object = {}) {
  const f = files.encryptFile(new TextEncoder().encode(text), { name: `${text.slice(0, 40)}.pdf`, type: 'application/pdf' });
  const r = await call(p, 'GET', `/documents/recipients?kind=${kind}&orgId=${orgId}`);
  const keys = r.statusCode === 200 ? (r.json().keys as { credentialId: string; publicKey: string }[]).map((k) => ({ credentialId: k.credentialId, sealed: files.shareFileKey(f.key, f.fingerprint, unb64(k.publicKey), k.credentialId) })) : [{ credentialId: p.credentialId, sealed: { epk: 'x', nonce: 'x', ciphertext: 'x' } }];
  return { f, res: await call(p, 'POST', '/documents', { kind, orgId, fingerprint: f.fingerprint, size: text.length, info: b64(f.info), content: b64(f.content), keys, ...extra }) };
}

async function read(p: Person, d: { id: string; fingerprint: string; info: string; boxes: { credentialId: string; sealed: never }[] }) {
  const key = files.openFileKey(p.root, d.boxes[0].sealed, d.fingerprint, d.boxes[0].credentialId);
  const res = await call(p, 'GET', `/documents/${d.id}/content`);
  expect(res.statusCode).toBe(200);
  return { name: files.openFileInfo(key, d.fingerprint, unb64(d.info)).name, text: new TextDecoder().decode(files.openFile(key, d.fingerprint, new Uint8Array(res.rawPayload))) };
}

let officer: Person, colleague: Person, viewer: Person, c1: Person, c2: Person, late: Person, c1viewer: Person, staff: Person, staffViewer: Person, stranger: Person, owner: Person;
let authority: { id: string; account: string }, business: { id: string; account: string };

beforeAll(async () => {
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
  app = await buildServer({ db, cfg, mailer });
  [officer, colleague, viewer, c1, c2, c1viewer, staff, staffViewer, stranger, owner] = await Promise.all(['Officer', 'Colleague', 'Viewer', 'One', 'Two', 'One viewer', 'Staff', 'Staff viewer', 'Stranger', 'Owner'].map((x) => person(x)));
  late = await person('Three', { ready: false });
  authority = await org('authority', 'Revenue Office', [[officer, 'officer'], [colleague, 'owner'], [viewer, 'member']]);
  business = await org('business', 'Acme Ltd', [[owner, 'owner']]);
  await org('operator', 'Warrant Desk', [[staff, 'admin'], [staffViewer, 'member']]);
  const seats = [await org('custodian', 'First', [[c1, 'officer'], [c1viewer, 'member']]), await org('custodian', 'Second', [[c2, 'owner']]), await org('custodian', 'Third', [[late, 'owner']])];
  for (const [i, s] of seats.entries()) await event('custodian_seated', [String(i + 1)], { account: s.account, node: 'G', name: ['First', 'Second', 'Third'][i], independent: true });
  await org('custodian', 'Not seated', [[stranger, 'owner']]);
  await event('requester_accredited', [authority.account], { name: 'Revenue Office', kind: 0, country: 'NG' });
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const orders = (p: Person | null, hash: string) => call(p, 'GET', `/documents?kind=order&account=${authority.account}&fingerprint=${hash}`);

describe('the signed order', () => {
  it('reaches the seated custodians, and the server only ever holds it encrypted', async () => {
    const hash = files.fingerprintOf(new TextEncoder().encode('order one'));
    expect((await add(officer, 'order', authority.id, 'order one')).res.statusCode).toBe(409); // no such warrant yet
    await file(1, authority.account, hash);
    sent.length = 0;
    const { res } = await add(officer, 'order', authority.id, 'order one');
    expect(res.statusCode).toBe(200);
    expect(sent).toHaveLength(0); // the filing email has just gone out
    const row = (await db.query('select info, content from documents')).rows[0];
    expect(Buffer.concat([row.info, row.content]).toString('latin1')).not.toContain('order one');

    const [d] = (await orders(c1, hash)).json().documents;
    expect(await read(c1, d)).toEqual({ name: 'order one.pdf', text: 'order one' });
    expect(await read(officer, (await orders(officer, hash)).json().documents[0])).toMatchObject({ text: 'order one' });
    const [seen] = (await orders(officer, hash)).json().documents;
    expect(seen.readers).toMatchObject([{ name: 'First', seat: 1, people: 1, ready: 1, able: 1 }, { able: 1, openedAt: null }, { name: 'Third', people: 1, ready: 0, able: 0 }]);
    expect(seen.readers[0].openedAt).toBeTruthy();
    expect(seen.removable).toBe(false); // the warrant is waiting for a decision
    expect((await add(officer, 'order', authority.id, 'order one')).res.statusCode).toBe(409);
  });

  it('is closed to everyone else', async () => {
    const hash = files.fingerprintOf(new TextEncoder().encode('order one'));
    const id = (await orders(officer, hash)).json().documents[0].id;
    for (const p of [stranger, owner, staff, viewer, c1viewer]) {
      expect((await orders(p, hash)).json().documents).toEqual([]);
      expect((await call(p, 'GET', `/documents/${id}/content`)).statusCode).toBe(404);
      expect((await call(p, 'DELETE', `/documents/${id}`)).statusCode).toBe(404);
    }
    expect((await orders(null, hash)).statusCode).toBe(401);
    // A colleague at the authority sees that it was sent, but was not given the key.
    const [d] = (await orders(colleague, hash)).json().documents;
    expect(d.boxes).toEqual([]);
    expect(d.missing).toEqual([]);
    expect((await call(colleague, 'GET', `/documents/${id}/content`)).statusCode).toBe(403);
    expect((await add(viewer, 'order', authority.id, 'x')).res.statusCode).toBe(403);
    expect((await add(stranger, 'order', authority.id, 'x')).res.statusCode).toBe(403);
  });

  it('can be shared on with a custodian who set up a passkey later', async () => {
    const hash = files.fingerprintOf(new TextEncoder().encode('order one'));
    expect((await orders(late, hash)).json().documents[0].boxes).toEqual([]);
    await getReady(late);
    const [d] = (await orders(c2, hash)).json().documents;
    expect(d.missing.map((m: { credentialId: string }) => m.credentialId)).toEqual([late.credentialId]);
    const key = files.openFileKey(c2.root, d.boxes[0].sealed, hash, c2.credentialId);
    const box = (p: Person) => ({ keys: [{ credentialId: p.credentialId, sealed: files.shareFileKey(key, hash, sealingKeypair(p.root).publicKey, p.credentialId) }] });
    expect((await call(c2, 'POST', `/documents/${d.id}/keys`, box(stranger))).statusCode).toBe(400);
    expect((await call(late, 'POST', `/documents/${d.id}/keys`, box(late))).statusCode).toBe(403);
    expect((await call(c2, 'POST', `/documents/${d.id}/keys`, box(late))).json()).toEqual({ shared: 1 });
    expect(await read(late, (await orders(late, hash)).json().documents[0])).toMatchObject({ text: 'order one' });
  });

  it('stops opening for someone who leaves the custodian', async () => {
    const hash = files.fingerprintOf(new TextEncoder().encode('order one'));
    await db.query('update memberships set role = $2 where user_id = $1', [late.id, 'member']);
    expect((await orders(late, hash)).json().documents).toEqual([]);
    await db.query('update memberships set role = $2 where user_id = $1', [late.id, 'owner']);
  });

  it('emails custodians when it is added long after filing, and can be removed once decided', async () => {
    const hash = files.fingerprintOf(new TextEncoder().encode('order two'));
    await file(2, authority.account, hash, new Date(Date.now() - 3_600_000).toISOString());
    sent.length = 0;
    expect((await add(officer, 'order', authority.id, 'order two')).res.statusCode).toBe(200);
    expect(sent.map((m) => m.subject)).toContain('The signed order for warrant #2 was added');
    const id = (await orders(officer, hash)).json().documents[0].id;
    expect((await call(officer, 'DELETE', `/documents/${id}`)).statusCode).toBe(409);
    await event('warrant_withdrawn', ['2'], {});
    expect((await call(c1, 'DELETE', `/documents/${id}`)).statusCode).toBe(409);
    expect((await call(officer, 'DELETE', `/documents/${id}`)).statusCode).toBe(200);
    expect((await orders(c1, hash)).json().documents).toEqual([]);
  });

  it('refuses a file that is cut short, too large, or past the room there is', async () => {
    const hash = files.fingerprintOf(new TextEncoder().encode('order three'));
    await file(3, authority.account, hash);
    expect((await add(officer, 'order', authority.id, 'order three', { size: 5 })).res.statusCode).toBe(400);
    expect((await add(officer, 'order', authority.id, 'order three', { size: 11 * 1024 * 1024 })).res.statusCode).toBe(413);
    expect((await add(officer, 'order', authority.id, 'order three', { keys: [{ credentialId: c1.credentialId, sealed: { epk: 'a', nonce: 'b', ciphertext: 'c' } }] })).res.statusCode).toBe(400);
    const big = 'a'.repeat(10 * 1024 * 1024);
    for (const [i, status] of [200, 200, 507].entries()) {
      const text = `${i}${big.slice(1)}`;
      await file(10 + i, authority.account, files.fingerprintOf(new TextEncoder().encode(text)));
      expect((await add(officer, 'order', authority.id, text)).res.statusCode).toBe(status);
    }
    await db.query('delete from documents where size > 1000000');
  }, 60_000);
});

describe('asking the authority for its order', () => {
  const emailOf = async (p: Person) => (await db.query('select email from users where id = $1', [p.id])).rows[0].email as string;
  const ask = (p: Person | null, id: number) => call(p, 'POST', `/warrants/${id}/order-request`, {});
  const asked = (p: Person, id: number) => call(p, 'GET', `/warrants/${id}/order-requests`);
  // A fresh server: rate limits count by address, and every test request comes from the same one.
  beforeAll(async () => {
    await app.close();
    app = await buildServer({ db, cfg, mailer });
  });

  it('lets a custodian who cannot open it ask the officer who sent it, who shares it with the custodians alone', async () => {
    const hash = files.fingerprintOf(new TextEncoder().encode('order four'));
    await file(20, authority.account, hash);
    expect((await add(officer, 'order', authority.id, 'order four')).res.statusCode).toBe(200);
    const newcomer = await person('Newcomer');
    const first = (await db.query(`select id from organizations where legal_name = 'First'`)).rows[0].id;
    await db.query('insert into memberships (user_id, org_id, role) values ($1, $2, $3)', [newcomer.id, first, 'officer']);
    expect((await orders(newcomer, hash)).json().documents[0].boxes).toEqual([]);

    expect((await ask(null, 20)).statusCode).toBe(401);
    for (const p of [stranger, viewer, officer, staff, c1viewer]) expect((await ask(p, 20)).statusCode).toBe(403);
    expect((await ask(c1, 20)).json().error).toMatch(/already open/);
    sent.length = 0;
    const r = await ask(newcomer, 20);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ authority: 'Revenue Office', told: 1, again: false });
    // Only the officer who sent it can share it, so only they are asked.
    expect(sent.map((m) => [m.to, m.subject])).toEqual([[await emailOf(officer), 'First asks for the signed order of warrant #20']]);
    expect(sent[0].text).toContain('/warrants/20');
    expect((await ask(newcomer, 20)).json()).toMatchObject({ told: 0, again: true });
    expect(sent).toHaveLength(1);

    expect((await asked(officer, 20)).json().requests).toMatchObject([{ custodian: 'First', answeredAt: null }]);
    expect((await asked(colleague, 20)).json().requests).toHaveLength(1);
    expect((await asked(c2, 20)).json().requests).toEqual([]); // another custodian sees only its own
    expect((await asked(newcomer, 20)).json().requests).toMatchObject([{ custodian: 'First', by: 'Newcomer' }]);
    expect((await asked(stranger, 20)).statusCode).toBe(404);

    // The officer's browser seals the file's key to the custodians who are ready, and to nobody else.
    const [d] = (await orders(officer, hash)).json().documents;
    expect(d.missing.map((m: { credentialId: string }) => m.credentialId)).toEqual([newcomer.credentialId]);
    const key = files.openFileKey(officer.root, d.boxes[0].sealed, hash, officer.credentialId);
    const box = (p: Person) => ({ keys: [{ credentialId: p.credentialId, sealed: files.shareFileKey(key, hash, sealingKeypair(p.root).publicKey, p.credentialId) }] });
    for (const p of [colleague, staff, stranger]) expect((await call(officer, 'POST', `/documents/${d.id}/keys`, box(p))).statusCode).toBe(400);
    sent.length = 0;
    expect((await call(officer, 'POST', `/documents/${d.id}/keys`, box(newcomer))).json()).toEqual({ shared: 1 });
    expect(sent.map((m) => [m.to, m.subject])).toEqual([[await emailOf(newcomer), 'The signed order for warrant #20 was shared with you']]);
    expect(await read(newcomer, (await orders(newcomer, hash)).json().documents[0])).toMatchObject({ text: 'order four' });
    expect((await asked(officer, 20)).json().requests[0].answeredAt).toBeTruthy();
  });

  it('asks everyone acting for the authority when the order was never sent, and stops once the warrant is decided', async () => {
    const hash = files.fingerprintOf(new TextEncoder().encode('order five'));
    await file(21, authority.account, hash);
    sent.length = 0;
    expect((await ask(c1, 21)).json()).toMatchObject({ told: 2 });
    expect(sent.map((m) => m.to).sort()).toEqual([await emailOf(officer), await emailOf(colleague)].sort());
    expect(sent[0].text).toContain('It was not sent in Warrant Desk');
    sent.length = 0;
    expect((await add(colleague, 'order', authority.id, 'order five')).res.statusCode).toBe(200);
    expect(sent.map((m) => [m.to, m.subject])).toContainEqual([await emailOf(c1), 'The signed order for warrant #21 was shared with you']);

    await file(22, authority.account, files.fingerprintOf(new TextEncoder().encode('order six')));
    await event('warrant_withdrawn', ['22'], {});
    expect((await ask(c1, 22)).statusCode).toBe(409);
    expect((await ask(c1, 99)).statusCode).toBe(404);
  });

  it('waits until the custodian’s own passkey can receive the file, then asks by itself and the file is passed on', async () => {
    const unready = await person('Unready', { ready: false });
    const second = (await db.query(`select id from organizations where legal_name = 'Second'`)).rows[0].id;
    await db.query('insert into memberships (user_id, org_id, role) values ($1, $2, $3)', [unready.id, second, 'admin']);
    await file(23, authority.account, files.fingerprintOf(new TextEncoder().encode('order seven')));
    expect((await ask(unready, 23)).json().error).toMatch(/cannot receive documents yet/);

    const hash = files.fingerprintOf(new TextEncoder().encode('order eight'));
    await file(24, authority.account, hash);
    expect((await add(officer, 'order', authority.id, 'order eight')).res.statusCode).toBe(200);
    sent.length = 0;
    await getReady(unready);
    // Becoming ready asks the officer for every pending order sent before; an order never sent is not asked for.
    const subjects = sent.map((m) => m.subject);
    expect(subjects).toContain('Second needs the signed order of warrant #24');
    expect(subjects.join()).not.toContain('#23');
    expect((await asked(unready, 24)).json().requests).toMatchObject([{ custodian: 'Second', answeredAt: null }]);

    // Anyone who can open it finds it in what their browser passes on; nobody else does.
    const pending = async (p: Person) => (await call(p, 'GET', '/documents/to-share')).json().documents.filter((d: { fingerprint: string }) => d.fingerprint === hash);
    const [d] = await pending(c2);
    expect(d.missing.map((m: { credentialId: string }) => m.credentialId)).toContain(unready.credentialId);
    expect(await pending(officer)).toHaveLength(1);
    for (const p of [stranger, colleague, staff, unready]) expect(await pending(p)).toEqual([]);
    const key = files.openFileKey(c2.root, d.boxes[0].sealed, hash, c2.credentialId);
    const keys = d.missing.map((m: { credentialId: string; publicKey: string }) => ({ credentialId: m.credentialId, sealed: files.shareFileKey(key, hash, unb64(m.publicKey), m.credentialId) }));
    sent.length = 0;
    expect((await call(c2, 'POST', `/documents/${d.id}/keys`, { keys })).statusCode).toBe(200);
    expect(sent.map((m) => m.subject)).toContain('The signed order for warrant #24 was shared with you');
    expect(await read(unready, (await orders(unready, hash)).json().documents[0])).toMatchObject({ text: 'order eight' });
    expect(await pending(officer)).toEqual([]);
  });
});

describe('a business’s papers', () => {
  const list = (p: Person) => call(p, 'GET', `/documents?kind=business&orgId=${business.id}`);

  it('are for Warrant Desk’s staff only, and settle while they are being checked', async () => {
    expect((await add(staff, 'business', business.id, 'certificate')).res.statusCode).toBe(403);
    expect((await add(owner, 'business', business.id, 'certificate')).res.statusCode).toBe(200);
    expect(await read(staff, (await list(staff)).json().documents[0])).toEqual({ name: 'certificate.pdf', text: 'certificate' });
    for (const p of [c1, staffViewer, officer, stranger]) expect((await list(p)).json().documents).toEqual([]);
    const [d] = (await list(owner)).json().documents;
    expect(d).toMatchObject({ addedBy: 'you', removable: true });
    await db.query(`insert into verifications (org_id, external_user_id, provider, status) values ($1, $2, 'desk', 'pending')`, [business.id, `org-${business.id}`]);
    expect((await call(owner, 'DELETE', `/documents/${d.id}`)).statusCode).toBe(409);
    expect((await add(owner, 'business', business.id, 'another')).res.statusCode).toBe(409);
    await db.query(`update verifications set status = 'retry' where org_id = $1`, [business.id]);
    expect((await call(owner, 'DELETE', `/documents/${d.id}`)).statusCode).toBe(200);
  });
});

describe('an authority’s papers', () => {
  const list = (p: Person) => call(p, 'GET', `/documents?kind=authority&orgId=${authority.id}`);

  it('reach custodians once proposed, and match the hash they vote on', async () => {
    expect((await add(officer, 'authority', authority.id, 'founding act')).res.statusCode).toBe(403); // owners and admins
    expect((await add(colleague, 'authority', authority.id, 'founding act')).res.statusCode).toBe(200);
    expect((await add(staff, 'authority', authority.id, 'letter of request')).res.statusCode).toBe(200);
    const mine = (await list(staff)).json().documents;
    expect(mine).toHaveLength(2);
    expect((await list(c1)).json().documents).toEqual([]);
    expect((await call(c1, 'GET', `/documents/${mine[0].id}/content`)).statusCode).toBe(404);

    const o = { legal_name: 'Revenue Office', country: 'NG', authority_kind: 'tax_authority', address: authority.account };
    const { text, hash } = Documents.manifest(o, mine.map((d: { fingerprint: string }) => d.fingerprint));
    await db.query('insert into dossiers (hash, org_id, manifest) values ($1, $2, $3)', [hash.toString('hex'), authority.id, text]);
    expect((await add(staff, 'authority', authority.id, 'added afterwards')).res.statusCode).toBe(200);

    const got = (await call(c1, 'GET', `/dossiers/${hash.toString('hex')}`)).json();
    expect(createHash('sha256').update(got.manifest).digest('hex')).toBe(hash.toString('hex'));
    const papers = (await list(c1)).json().documents;
    expect(papers.map((d: { fingerprint: string }) => d.fingerprint).sort()).toEqual(JSON.parse(got.manifest).documents);
    expect((await read(c1, papers[0])).text).toBe('founding act');
    for (const p of [stranger, owner]) expect((await call(p, 'GET', `/dossiers/${hash.toString('hex')}`)).statusCode).toBe(404);
    expect((await call(colleague, 'DELETE', `/documents/${papers[0].id}`)).statusCode).toBe(409);
    expect((await call(c1, 'GET', `/documents/${randomUUID()}/content`)).statusCode).toBe(404);
  });
});
