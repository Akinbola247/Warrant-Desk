import { Keypair } from '@stellar/stellar-sdk';
import type { ChainEvent } from '@warrant-desk/chain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Auth } from './auth.js';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import type { Mail, Mailer } from './mailer.js';
import { Notifier } from './notifier.js';
import { buildServer } from './server.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const db = connect(url);
const ORIGIN = 'https://app.warrantdesk.test';
const cfg = loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: ORIGIN });
const { registry: REG, policy: POLICY, token: TOKEN } = cfg.chain.contracts;
const sent: Mail[] = [];
const mailer: Mailer = { configured: true, send: async (m) => void sent.push(m) };
let app: Awaited<ReturnType<typeof buildServer>>;

interface Person { id: string; email: string; cookie: string }
let n = 0;
async function person(name: string): Promise<Person> {
  const email = `b${++n}@example.org`;
  const id = (await db.query('insert into users (email, name) values ($1, $2) returning id', [email, name])).rows[0].id as string;
  const { token } = await new Auth(db, cfg, mailer).createSession(id, {});
  return { id, email, cookie: `wd_session=${token}` };
}
async function org(kind: string, name: string, people: [Person, string][], address = Keypair.random().publicKey()) {
  const id = (await db.query(`insert into organizations (kind, legal_name, country, authority_kind) values ($1, $2, 'NG', $3) returning id`, [kind, name, kind === 'authority' ? 'tax_authority' : null])).rows[0].id as string;
  await db.query(`insert into accounts (address, org_id, status) values ($1, $2, 'deployed')`, [address, id]);
  for (const [p, role] of people) await db.query('insert into memberships (user_id, org_id, role) values ($1, $2, $3)', [p.id, id, role]);
  return { id, account: address };
}
let events = 0;
async function event(contract: string, name: string, topics: unknown[], data: object) {
  events++;
  const id = `${String(events).padStart(19, '0')}-0000000001`;
  await db.query(
    `insert into events (id, contract_id, ledger, closed_at, tx_hash, name, topics_xdr, value_xdr, data) values ($1,$2,$3,now(),$4,$5,'{}','',$6)`,
    [id, contract, 1000 + events, `tx${events}`, name, JSON.stringify({ topics, data })],
  );
  return { id, tx: `tx${events}` };
}
const file = (id: number, requester: string, subject: [string, string]) =>
  event(REG, 'warrant_filed', [String(id), subject], { requester, kind: 0, from: '1700000000', to: '1702000000', embargo_until: subject[0] === 'Sealed' ? '1800000000' : '0', doc_hash: 'ab'.repeat(32), reference: `R/${id}`, delivery_key: 'cd'.repeat(32) });
const call = (p: Person | null, method: 'GET' | 'POST', path: string, payload?: object) =>
  app.inject({ method, url: path, payload, headers: p ? { cookie: p.cookie } : {} });

let officer: Person, owner: Person, viewer: Person, staff: Person, staffViewer: Person, other: Person, holder: Person;
let authority: { id: string; account: string }, rival: { id: string; account: string }, operatorOrg: { id: string };
const suspect = Keypair.random().publicKey();
const hidden = Keypair.random().publicKey();

beforeAll(async () => {
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
  app = await buildServer({ db, cfg, mailer });
  [officer, owner, viewer, staff, staffViewer, other, holder] = await Promise.all(['Officer', 'Owner', 'Viewer', 'Staff', 'Staff viewer', 'Other', 'Holder'].map(person));
  authority = await org('authority', 'Revenue Office', [[officer, 'officer'], [owner, 'owner'], [viewer, 'member']]);
  rival = await org('authority', 'Other Court', [[other, 'owner']]);
  operatorOrg = await org('operator', 'Warrant Desk', [[staff, 'admin'], [staffViewer, 'member']]);
  await org('business', 'Suspect Ltd', [[holder, 'owner']], suspect);
  await file(1, authority.account, ['Named', suspect]);
  await file(2, authority.account, ['Sealed', 'ff'.repeat(32)]);
  await file(3, authority.account, ['Named', hidden]);
  await event(REG, 'warrant_withdrawn', ['3'], {});
  await file(4, authority.account, ['Named', suspect]);
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe('asking Warrant Desk to block an account', () => {
  const ask = (p: Person | null, id: number, body: object = { reason: 'Proceeds of a reported fraud' }) => call(p, 'POST', `/warrants/${id}/block-request`, body);

  it('lets someone acting for the filing authority ask once per warrant, and tells the operator', async () => {
    expect((await ask(null, 1)).statusCode).toBe(401);
    for (const p of [viewer, other, staff, holder]) expect((await ask(p, 1)).statusCode).toBe(403);
    expect((await ask(officer, 99)).statusCode).toBe(404);
    expect((await ask(officer, 1, { reason: 'x' })).statusCode).toBe(400);

    sent.length = 0;
    const r = await ask(officer, 1, { reason: 'Proceeds of a reported fraud', note: 'Victim report 2026/118 attached to the order.' });
    expect(r.statusCode).toBe(200);
    expect(sent.map((m) => [m.to, m.subject])).toEqual([[staff.email, 'Revenue Office asks you to block an account']]);
    expect(sent[0].text).toContain(suspect);
    expect(sent[0].text).toContain(`/operator/${operatorOrg.id}/enforcement?tab=requests`);
    expect(sent[0].text).not.toContain('Victim report'); // the note stays in the app
    expect((await ask(owner, 1)).json().error).toMatch(/already waiting/);

    const mine = (await call(owner, 'GET', '/warrants/1/block-requests')).json().requests;
    expect(mine).toMatchObject([{ account: suspect, reason: 'Proceeds of a reported fraud', requestedBy: 'Officer', outcome: null }]);
    for (const p of [viewer, other]) expect((await call(p, 'GET', '/warrants/1/block-requests')).statusCode).toBe(404);
  });

  it('refuses when the account is hidden on the public record, or the warrant no longer stands', async () => {
    expect((await ask(officer, 2)).json().error).toMatch(/hides this account/);
    expect((await ask(officer, 3)).json().error).toMatch(/was withdrawn/);
  });

  it('shows the operator every request, and lets only staff decline with an answer the authority receives', async () => {
    expect((await call(staffViewer, 'GET', '/operator/block-requests')).statusCode).toBe(403);
    const [req] = (await call(staff, 'GET', '/operator/block-requests')).json().requests;
    expect(req).toMatchObject({ warrantId: 1, authority: 'Revenue Office', note: 'Victim report 2026/118 attached to the order.' });

    expect((await call(staffViewer, 'POST', `/operator/block-requests/${req.id}`, { decision: 'decline', answer: 'Not enough' })).statusCode).toBe(403);
    expect((await call(staff, 'POST', `/operator/block-requests/${req.id}`, { decision: 'decline', answer: '' })).statusCode).toBe(400);
    sent.length = 0;
    expect((await call(staff, 'POST', `/operator/block-requests/${req.id}`, { decision: 'decline', answer: 'Send the court order that names this account.' })).json()).toEqual({ outcome: 'declined' });
    expect(sent.map((m) => m.to).sort()).toEqual([officer.email, owner.email].sort());
    expect(sent[0].subject).toBe('Warrant Desk did not block the account in warrant #1');
    expect(sent[0].text).toContain('Send the court order that names this account.');
    expect((await call(staff, 'POST', `/operator/block-requests/${req.id}`, { decision: 'decline', answer: 'Again' })).statusCode).toBe(409);
    expect((await call(owner, 'GET', '/warrants/1/block-requests')).json().requests[0]).toMatchObject({ outcome: 'declined', decidedBy: 'Staff' });
  });

  it('lets the authority withdraw a request nobody has decided', async () => {
    const { id } = (await ask(officer, 1)).json();
    expect((await call(other, 'POST', `/block-requests/${id}/withdraw`)).statusCode).toBe(404);
    expect((await call(owner, 'POST', `/block-requests/${id}/withdraw`)).json()).toEqual({ withdrawn: true });
    expect((await call(owner, 'POST', `/block-requests/${id}/withdraw`)).statusCode).toBe(409);
  });

  it('answers every open request about an account once it is blocked', async () => {
    const a = (await ask(officer, 1)).json().id;
    const b = (await ask(officer, 4)).json().id;
    // The desk's transaction is on-chain; here the archive already holds it.
    const { tx } = await event(POLICY, 'account_denied', [suspect], { reason: 'Warrant #1 (Revenue Office): proceeds of a reported fraud' });
    sent.length = 0;
    expect((await call(staff, 'POST', `/operator/block-requests/${a}`, { decision: 'block', reason: 'Warrant #1 (Revenue Office): proceeds of a reported fraud' })).json()).toEqual({ outcome: 'blocked', tx, already: true });
    const decided = (await call(owner, 'GET', '/warrants/4/block-requests')).json().requests.find((r: { id: string }) => r.id === b);
    expect(decided).toMatchObject({ outcome: 'blocked', tx });
    expect(sent.map((m) => m.subject).sort()).toEqual(['The account in warrant #1 is blocked', 'The account in warrant #1 is blocked', 'The account in warrant #4 is blocked', 'The account in warrant #4 is blocked']);
    expect((await ask(officer, 4)).json().error).toMatch(/already blocked/);
  });

  it('tells the account holder when their account is blocked and unblocked, with the public reason', async () => {
    sent.length = 0;
    const at = new Date().toISOString();
    const e = async (name: string, reason: string): Promise<ChainEvent> => ({ id: (await event(POLICY, name, [suspect], { reason })).id, ledger: 1, closedAt: at, txHash: 't', contractId: POLICY, name, topics: [suspect], data: { reason }, raw: { topics: [], value: '' } });
    await new Notifier(db, mailer, REG, TOKEN, ORIGIN, POLICY).onEvents([await e('account_denied', 'Proceeds of fraud'), await e('account_undenied', 'Funds returned')]);
    expect(sent.map((m) => [m.to, m.subject])).toEqual([[holder.email, 'Your Warrant Desk account is blocked'], [holder.email, 'Your Warrant Desk account can be used again']]);
    expect(sent[0].text).toContain('The reason on the public record: Proceeds of fraud');
  });
});
