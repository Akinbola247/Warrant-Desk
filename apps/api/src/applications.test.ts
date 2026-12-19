/**
 * Joining Warrant Desk: a business set up by its owner, and an authority or a
 * custodian that applies, sends papers, is corrected, approved or declined.
 */
import { Keypair } from '@stellar/stellar-sdk';
import { files, sealingKeypair } from '@warrant-desk/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { domainOf, emailMatchesSite } from './applications.js';
import { Auth } from './auth.js';
import { loadConfig } from './config.js';
import { connect, migrate } from './db.js';
import type { Mail, Mailer } from './mailer.js';
import { buildServer } from './server.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://wd@127.0.0.1:54329/warrant_desk_test';
const db = connect(url);
const cfg = { ...loadConfig({ DATABASE_URL: url, PUBLIC_ORIGIN: 'https://app.warrantdesk.test' }), documentsMaxBytes: 30_000_000 };
const sent: Mail[] = [];
const mailer: Mailer = { configured: true, send: async (m) => void sent.push(m) };
let app: Awaited<ReturnType<typeof buildServer>>;

interface Person { id: string; cookie: string; credentialId: string; root: Uint8Array; email: string }
let n = 0;

async function person(name: string, opts: { verified?: boolean } = {}): Promise<Person> {
  const i = ++n;
  const email = `a${i}@example.org`;
  const id = (await db.query('insert into users (email, name) values ($1, $2) returning id', [email, name])).rows[0].id as string;
  const credentialId = `passkey-of-applicant-${String(i).padStart(4, '0')}`;
  const root = new Uint8Array(32).fill(100 + i);
  await db.query(`insert into passkeys (credential_id, user_id, public_key, device_type, backed_up) values ($1, $2, '\\x01', 'singleDevice', false)`, [credentialId, id]);
  const { token } = await new Auth(db, cfg, mailer).createSession(id, {});
  const p = { id, cookie: `wd_session=${token}`, credentialId, root, email };
  expect((await call(p, 'PUT', `/me/passkeys/${credentialId}/sealing-key`, { publicKey: b64(sealingKeypair(root).publicKey) })).statusCode).toBe(200);
  if (opts.verified) await verify(p);
  return p;
}
const verify = (p: Person) =>
  db.query(`insert into verifications (user_id, external_user_id, provider, level_name, status, tier, country, reviewed_at) values ($1, $2, 'self', 'person', 'approved', 'full', 'NG', now())`, [p.id, `user-${p.id}`]);

async function org(kind: string, name: string, people: [Person, string][]) {
  const id = (await db.query(`insert into organizations (kind, legal_name, country, status) values ($1, $2, 'NG', 'active') returning id`, [kind, name])).rows[0].id as string;
  await db.query(`insert into accounts (address, org_id, status) values ($1, $2, 'deployed')`, [Keypair.random().publicKey(), id]);
  for (const [p, role] of people) await db.query('insert into memberships (user_id, org_id, role) values ($1, $2, $3)', [p.id, id, role]);
  return id;
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const call = (p: Person | null, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: object) =>
  app.inject({ method, url: path, payload, headers: p ? { cookie: p.cookie } : {} });

/** What the browser does to attach a paper: asks who it is for, encrypts, shares the key with each. */
async function paper(p: Person, kind: string, orgId: string, text: string) {
  const f = files.encryptFile(new TextEncoder().encode(text), { name: `${text}.pdf`, type: 'application/pdf' });
  const r = await call(p, 'GET', `/documents/recipients?kind=${kind}&orgId=${orgId}`);
  if (r.statusCode !== 200) return r;
  const keys = (r.json().keys as { credentialId: string; publicKey: string }[]).map((k) => ({ credentialId: k.credentialId, sealed: files.shareFileKey(f.key, f.fingerprint, unb64(k.publicKey), k.credentialId) }));
  return call(p, 'POST', '/documents', { kind, orgId, fingerprint: f.fingerprint, size: text.length, info: b64(f.info), content: b64(f.content), keys });
}

const authorityBody = {
  kind: 'authority',
  legalName: 'Delta Basin Revenue Service',
  country: 'NG',
  authorityKind: 'tax_authority',
  website: 'https://dbrs.gov.ng',
  position: 'Director of Investigations',
  workEmail: 'a.okafor@dbrs.gov.ng',
};

let staff: Person, staff2: Person, applicant: Person, unverified: Person, stranger: Person, custodian: Person;

beforeAll(async () => {
  await db.query('drop schema public cascade; create schema public;');
  await migrate(db);
  app = await buildServer({ db, cfg, mailer });
  [staff, staff2, applicant, unverified, stranger, custodian] = await Promise.all([
    person('Kemi Staff', { verified: true }),
    person('Second Staff', { verified: true }),
    person('Adaeze Okafor', { verified: true }),
    person('Not Verified'),
    person('Stranger', { verified: true }),
    person('Custodian Officer', { verified: true }),
  ]);
  await org('operator', 'Warrant Desk', [[staff, 'admin'], [staff2, 'owner']]);
  await org('custodian', 'Seated Custodian', [[custodian, 'owner']]);
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe('a business', () => {
  it('is set up by anyone signed in, who owns it straight away', async () => {
    expect((await call(null, 'POST', '/orgs', { legalName: 'Brightwater Logistics Ltd', country: 'NG' })).statusCode).toBe(401);
    const r = await call(unverified, 'POST', '/orgs', { legalName: 'Brightwater Logistics Ltd', country: 'NG' });
    expect(r.statusCode).toBe(200);
    const me = (await call(unverified, 'GET', '/me')).json();
    expect(me.organizations).toEqual([expect.objectContaining({ id: r.json().id, kind: 'business', legal_name: 'Brightwater Logistics Ltd', role: 'owner', status: 'onboarding' })]);
    const listed = (await call(staff, 'GET', '/operator/organizations')).json().organizations;
    expect(listed.some((o: { id: string }) => o.id === r.json().id)).toBe(true);
  });

  it('does not wait for anyone to be verified', async () => {
    for (const x of ['Two Ltd', 'Three Ltd', 'Four Ltd']) expect((await call(unverified, 'POST', '/orgs', { legalName: x, country: 'NG' })).statusCode).toBe(200);
    const mine = (await call(unverified, 'GET', '/me')).json().organizations;
    expect(mine.filter((o: { role: string }) => o.role === 'owner')).toHaveLength(4);
  });
});

describe('an application', () => {
  let id: string;
  let orgId: string;

  it('does not need the applicant to be verified', async () => {
    const r = await call(unverified, 'POST', '/applications', authorityBody);
    expect(r.statusCode).toBe(200);
    expect((await call(unverified, 'POST', `/applications/${r.json().id}/withdraw`)).statusCode).toBe(200);
  });

  it('starts as a draft that only its applicant sees, held by an organization nobody is in', async () => {
    const r = await call(applicant, 'POST', '/applications', authorityBody);
    expect(r.statusCode).toBe(200);
    ({ id, orgId } = r.json());
    expect((await db.query('select status from organizations where id = $1', [orgId])).rows[0].status).toBe('applied');
    expect((await call(applicant, 'GET', '/me')).json().organizations).toEqual([]);
    expect((await call(staff, 'GET', '/operator/applications')).json().applications).toEqual([]);
    expect((await call(staff, 'GET', '/operator/organizations')).json().organizations.some((o: { id: string }) => o.id === orgId)).toBe(false);
    expect((await call(stranger, 'GET', `/applications/${id}`)).statusCode).toBe(404);
    expect((await call(staff, 'GET', `/operator/applications/${id}`)).statusCode).toBe(404);
    // The operator cannot invite people into it either.
    expect((await call(staff, 'POST', '/operator/invitations', { email: 'x@example.org', orgId, role: 'owner' })).statusCode).toBe(409);
  });

  it('cannot be sent without a paper, and only its applicant attaches papers', async () => {
    expect((await call(applicant, 'POST', `/applications/${id}/send`)).statusCode).toBe(400);
    expect((await paper(stranger, 'authority', orgId, 'stranger paper')).statusCode).toBe(403);
    expect((await paper(custodian, 'authority', orgId, 'custodian paper')).statusCode).toBe(403);
    const ok = await paper(applicant, 'authority', orgId, 'Establishment Law');
    expect(ok.statusCode).toBe(200);
    // Sealed to the applicant and to Warrant Desk's staff, nobody else.
    const keys = (await db.query('select credential_id from document_keys where document_id = $1 order by 1', [ok.json().id])).rows.map((x) => x.credential_id);
    expect(keys.sort()).toEqual([applicant.credentialId, staff.credentialId, staff2.credentialId].sort());
    const mine = (await call(applicant, 'GET', `/documents?kind=authority&orgId=${orgId}`)).json().documents;
    expect(mine).toHaveLength(1);
    expect((await call(custodian, 'GET', `/documents?kind=authority&orgId=${orgId}`)).json().documents).toEqual([]);
    expect((await call(stranger, 'GET', `/documents?kind=authority&orgId=${orgId}`)).json().documents).toEqual([]);
  });

  it('reaches staff once sent, and then stays as it is', async () => {
    sent.length = 0;
    expect((await call(applicant, 'POST', `/applications/${id}/send`)).statusCode).toBe(200);
    expect(sent.map((m) => m.to).sort()).toEqual([staff.email, staff2.email].sort());
    expect(sent[0].subject).toBe('New application: Delta Basin Revenue Service');
    expect((await call(applicant, 'POST', `/applications/${id}/send`)).statusCode).toBe(409);
    expect((await call(applicant, 'PUT', `/applications/${id}`, { ...authorityBody, legalName: 'Changed' })).statusCode).toBe(409);
    expect((await paper(applicant, 'authority', orgId, 'late paper')).statusCode).toBe(409);
    const [d] = (await call(applicant, 'GET', `/documents?kind=authority&orgId=${orgId}`)).json().documents;
    expect(d.removable).toBe(false);
    expect((await call(applicant, 'DELETE', `/documents/${d.id}`)).statusCode).toBe(409);

    const list = (await call(staff, 'GET', '/operator/applications')).json();
    expect(list.counts.sent).toBe(1);
    expect(list.applications[0]).toMatchObject({ id, status: 'sent', kind: 'authority', papers: 1, applicant: { name: 'Adaeze Okafor' }, openedAt: null });
    expect((await call(stranger, 'GET', '/operator/applications')).statusCode).toBe(403);
    // Staff can open the papers.
    expect((await call(staff, 'GET', `/documents?kind=authority&orgId=${orgId}`)).json().documents[0].boxes).toHaveLength(1);
  });

  it('shows staff who applied, and records who looked', async () => {
    const r = (await call(staff, 'GET', `/operator/applications/${id}`)).json().application;
    expect(r.applicant).toMatchObject({ name: 'Adaeze Okafor', identity: { status: 'approved', country: 'NG' }, organizations: [], emailMatchesSite: true });
    expect(r.sameCountryAuthorities).toBe(0);
    await call(staff, 'GET', `/operator/applications/${id}`);
    const events = (await call(staff2, 'GET', `/operator/applications/${id}`)).json().application.events;
    expect(events.map((e: { action: string; by: string }) => `${e.action} ${e.by}`)).toEqual(['created Adaeze Okafor', 'sent Adaeze Okafor', 'opened Kemi Staff', 'opened Second Staff']);
    // The applicant sees Warrant Desk, not staff names.
    const theirs = (await call(applicant, 'GET', `/applications/${id}`)).json().application.events;
    expect(theirs.filter((e: { action: string }) => e.action === 'opened').map((e: { by: string }) => e.by)).toEqual(['Warrant Desk', 'Warrant Desk']);
  });

  it('can be sent back for one correction, corrected and sent again', async () => {
    expect((await call(staff, 'POST', `/operator/applications/${id}/decision`, { outcome: 'correct' })).statusCode).toBe(400);
    sent.length = 0;
    expect((await call(staff, 'POST', `/operator/applications/${id}/decision`, { outcome: 'correct', message: 'The letter of authority is not signed.' })).statusCode).toBe(200);
    expect(sent).toEqual([expect.objectContaining({ to: applicant.email, subject: 'Delta Basin Revenue Service: one correction needed' })]);
    expect(sent[0].text).toContain('The letter of authority is not signed.');
    const a = (await call(applicant, 'GET', `/applications/${id}`)).json().application;
    expect(a).toMatchObject({ status: 'correction', message: 'The letter of authority is not signed.' });
    expect((await call(staff2, 'POST', `/operator/applications/${id}/decision`, { outcome: 'approve' })).statusCode).toBe(409);

    expect((await paper(applicant, 'authority', orgId, 'Signed letter')).statusCode).toBe(200);
    expect((await call(applicant, 'PUT', `/applications/${id}`, { ...authorityBody, position: 'Head of Investigations' })).statusCode).toBe(200);
    expect((await call(applicant, 'PUT', `/applications/${id}`, { ...authorityBody, kind: 'custodian', authorityKind: undefined, independent: false })).statusCode).toBe(400);
    sent.length = 0;
    expect((await call(applicant, 'POST', `/applications/${id}/send`)).statusCode).toBe(200);
    expect(sent[0].subject).toBe('Corrected application: Delta Basin Revenue Service');
  });

  it('when approved, belongs to the applicant, with its papers', async () => {
    sent.length = 0;
    const r = await call(staff2, 'POST', `/operator/applications/${id}/decision`, { outcome: 'approve', message: 'Welcome.' });
    expect(r.statusCode).toBe(200);
    expect(r.json().orgId).toBe(orgId);
    expect(sent).toEqual([expect.objectContaining({ to: applicant.email, subject: 'Delta Basin Revenue Service was approved' })]);
    expect((await call(applicant, 'GET', '/me')).json().organizations).toEqual([
      expect.objectContaining({ id: orgId, kind: 'authority', legal_name: 'Delta Basin Revenue Service', authority_kind: 'tax_authority', role: 'owner', status: 'onboarding' }),
    ]);
    expect((await call(staff, 'GET', '/operator/organizations')).json().organizations.some((o: { id: string }) => o.id === orgId)).toBe(true);
    const papers = (await call(applicant, 'GET', `/documents?kind=authority&orgId=${orgId}`)).json().documents;
    expect(papers).toHaveLength(2);
    // As its owner now, they may add papers the usual way.
    expect((await paper(applicant, 'authority', orgId, 'Organisation chart')).statusCode).toBe(200);
    expect((await call(staff, 'POST', `/operator/applications/${id}/decision`, { outcome: 'decline', message: 'x' })).statusCode).toBe(409);
    expect((await call(applicant, 'POST', `/applications/${id}/withdraw`)).statusCode).toBe(409);
    const audit = (await db.query(`select action from audit_log where target = $1 order by id`, [id])).rows.map((x) => x.action);
    expect(audit).toEqual(['application.created', 'application.sent', 'application.returned', 'application.resent', 'application.approved']);
  });
});

describe('a custodian application', () => {
  const body = { kind: 'custodian', legalName: 'Harbourline Trust Company Ltd', country: 'NG', registrationNumber: 'RC 1842207', website: 'https://harbourline.ng', position: 'Managing Director' };

  it('says whether it is independent, and keeps its papers from other custodians', async () => {
    expect((await call(stranger, 'POST', '/applications', body)).statusCode).toBe(400);
    expect((await call(stranger, 'POST', '/applications', { ...body, independent: true })).statusCode).toBe(400);
    const r = await call(stranger, 'POST', '/applications', { ...body, independent: true, independenceNote: 'No shared owners, directors or staff.' });
    expect(r.statusCode).toBe(200);
    const { id, orgId } = r.json();
    expect((await paper(stranger, 'authority', orgId, 'wrong kind')).statusCode).toBe(400);
    expect((await paper(stranger, 'custodian', orgId, 'Certificate of incorporation')).statusCode).toBe(200);
    expect((await call(custodian, 'GET', `/documents?kind=custodian&orgId=${orgId}`)).json().documents).toEqual([]);
    expect((await call(staff, 'GET', `/documents?kind=custodian&orgId=${orgId}`)).json().documents).toHaveLength(1);
    expect((await call(stranger, 'POST', `/applications/${id}/send`)).statusCode).toBe(200);
    // An applied custodian is not offered one of the nodes, nor counted among the custodians.
    expect((await db.query(`select count(*)::int as n from organizations where kind = 'custodian' and status <> 'applied'`)).rows[0].n).toBe(1);
  });

  it('when declined, is deleted with its papers, and the applicant is told why', async () => {
    const [a] = (await call(staff, 'GET', '/operator/applications')).json().applications.filter((x: { kind: string }) => x.kind === 'custodian');
    expect((await call(staff, 'POST', `/operator/applications/${a.id}/decision`, { outcome: 'decline' })).statusCode).toBe(400);
    sent.length = 0;
    expect((await call(staff, 'POST', `/operator/applications/${a.id}/decision`, { outcome: 'decline', message: 'We need a licensed trust company.' })).statusCode).toBe(200);
    expect(sent[0]).toMatchObject({ to: stranger.email, subject: 'Harbourline Trust Company Ltd was not approved' });
    expect((await db.query('select 1 from organizations where id = $1', [a.orgId])).rowCount).toBe(0);
    expect((await db.query(`select 1 from documents where kind = 'custodian'`)).rowCount).toBe(0);
    expect((await call(stranger, 'GET', `/applications/${a.id}`)).json().application).toMatchObject({ status: 'declined', message: 'We need a licensed trust company.', orgId: null });
  });
});

describe('staff and drafts', () => {
  it('lets nobody decide their own application, and keeps withdrawn drafts from staff', async () => {
    const own = (await call(staff, 'POST', '/applications', { ...authorityBody, legalName: 'Staff Office', workEmail: undefined })).json();
    expect((await paper(staff, 'authority', own.orgId, 'staff paper')).statusCode).toBe(200);
    expect((await call(staff, 'POST', `/applications/${own.id}/send`)).statusCode).toBe(200);
    expect((await call(staff, 'POST', `/operator/applications/${own.id}/decision`, { outcome: 'approve' })).statusCode).toBe(403);
    expect((await call(staff, 'POST', `/applications/${own.id}/withdraw`)).statusCode).toBe(200);
    expect((await db.query('select 1 from organizations where id = $1', [own.orgId])).rowCount).toBe(0);

    const draft = (await call(staff2, 'POST', '/applications', { ...authorityBody, legalName: 'Draft Office' })).json();
    expect((await call(staff2, 'POST', `/applications/${draft.id}/withdraw`)).statusCode).toBe(200);
    const names = (await call(staff, 'GET', '/operator/applications')).json().applications.map((a: { legalName: string }) => a.legalName);
    expect(names).toContain('Staff Office');
    expect(names).not.toContain('Draft Office');
  });

  it('stops at three open applications a person', async () => {
    for (const x of ['One', 'Two', 'Three']) expect((await call(custodian, 'POST', '/applications', { ...authorityBody, legalName: `${x} Office` })).statusCode).toBe(200);
    expect((await call(custodian, 'POST', '/applications', { ...authorityBody, legalName: 'Four Office' })).statusCode).toBe(409);
  });
});

describe('matching a work email to the website', () => {
  it('compares domains, allowing subdomains either way', () => {
    expect(domainOf('https://www.nfco.se/about')).toBe('nfco.se');
    expect(domainOf('m@NFCO.se')).toBe('nfco.se');
    expect(emailMatchesSite('m.lindqvist@nfco.se', 'https://nfco.se')).toBe(true);
    expect(emailMatchesSite('m@mail.nfco.se', 'https://www.nfco.se')).toBe(true);
    expect(emailMatchesSite('m@gmail.com', 'https://nfco.se')).toBe(false);
    expect(emailMatchesSite(undefined, 'https://nfco.se')).toBe(false);
  });
});
