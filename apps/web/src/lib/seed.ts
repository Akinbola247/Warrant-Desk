import { EU_EEA } from './countries';
import type { Account, JurisdictionProfile, LogEntry, ReviewCase, State, Transfer } from './types';

// Demo data. Every person, business and authority here is fictional.

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function demoAccount(tag: string, tail: string): string {
  let seed = 0;
  for (const ch of tag + tail) seed = (Math.imul(seed, 31) + ch.charCodeAt(0)) >>> 0;
  let body = '';
  while (body.length < 55 - tag.length - tail.length) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    body += B32[(seed >>> 16) % 32];
  }
  return 'G' + tag + body + tail;
}
function demoTx(n: number): string {
  let s = Math.imul(n, 2654435761 | 0) >>> 0;
  let out = '';
  while (out.length < 64) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out += s.toString(16).padStart(8, '0');
  }
  return out.slice(0, 64);
}

export const IDS = {
  ada: demoAccount('ADA', 'TXR27QX4'),
  ngozi: demoAccount('NGO', 'KJ4MUM'),
  tunde: demoAccount('TUN', 'V8B2L'),
  lucia: demoAccount('LUC', 'P3AR9'),
  minh: demoAccount('MIN', 'H7VN2'),
  sara: demoAccount('SAR', 'A5SE1'),
  jonas: demoAccount('JON', 'W6DE4'),
  fenwick: demoAccount('FEN', 'W2P7'),
  landlord: demoAccount('ADW', 'L22RT'),
  studio: demoAccount('STU', 'D7MPA'),
  bluewater: demoAccount('BLU', 'Q66N'),
  kenji: demoAccount('KEN', 'J9JP3'),
  atlas: demoAccount('ATL', 'F4AE8'),
};

const profiles: JurisdictionProfile[] = [
  {
    id: 'baseline',
    name: 'Global baseline',
    countries: 'all-others',
    rules: {
      tax: { maxWindowDays: 366, maxEmbargoDays: 0, expiryDays: 30 },
      regulator: { maxWindowDays: 90, maxEmbargoDays: 60, expiryDays: 30 },
      court: { maxWindowDays: null, maxEmbargoDays: 180, expiryDays: 60 },
    },
    kycLimits: { basicMonthlyUsd: 1000, fullMonthlyUsd: null },
  },
  {
    id: 'eu',
    name: 'EU / EEA template',
    countries: EU_EEA,
    rules: {
      tax: { maxWindowDays: 366, maxEmbargoDays: 0, expiryDays: 30 },
      regulator: { maxWindowDays: 90, maxEmbargoDays: 30, expiryDays: 30 },
      court: { maxWindowDays: null, maxEmbargoDays: 90, expiryDays: 60 },
    },
    kycLimits: { basicMonthlyUsd: 1000, fullMonthlyUsd: null },
  },
  {
    id: 'us',
    name: 'United States template',
    countries: ['US'],
    rules: {
      tax: { maxWindowDays: 366, maxEmbargoDays: 0, expiryDays: 30 },
      regulator: { maxWindowDays: 180, maxEmbargoDays: 90, expiryDays: 30 },
      court: { maxWindowDays: null, maxEmbargoDays: 180, expiryDays: 60 },
    },
    kycLimits: { basicMonthlyUsd: 1000, fullMonthlyUsd: null },
  },
  {
    id: 'ng',
    name: 'Nigeria template',
    countries: ['NG'],
    rules: {
      tax: { maxWindowDays: 366, maxEmbargoDays: 0, expiryDays: 30 },
      regulator: { maxWindowDays: 90, maxEmbargoDays: 60, expiryDays: 30 },
      court: { maxWindowDays: null, maxEmbargoDays: 180, expiryDays: 60 },
    },
    kycLimits: { basicMonthlyUsd: 1000, fullMonthlyUsd: null },
  },
];

export function profileIdFor(country: string, list: JurisdictionProfile[] = profiles): string {
  const hit = list.find((p) => p.countries !== 'all-others' && p.countries.includes(country));
  return hit ? hit.id : 'baseline';
}

function person(id: string, name: string, country: string, balance: number, createdAt: string, tier: 'basic' | 'full' = 'full'): Account {
  return { id, kind: 'person', name, country, jurisdictionId: profileIdFor(country), review: 'approved', tier, auditorBound: true, balance, publicBalance: 0, createdAt };
}
function business(id: string, name: string, country: string, balance: number, publicBalance: number, createdAt: string): Account {
  return { id, kind: 'business', name, country, jurisdictionId: profileIdFor(country), review: 'approved', tier: 'full', auditorBound: true, balance, publicBalance, createdAt };
}

const accounts: Account[] = [
  person(IDS.ada, 'Ada Okafor', 'NG', 2340, '2026-01-06T09:12:00Z'),
  person(IDS.ngozi, 'Ngozi Okafor', 'NG', 610, '2026-01-07T17:40:00Z', 'basic'),
  person(IDS.tunde, 'Tunde Bello', 'NG', 4120, '2026-01-08T10:03:00Z'),
  person(IDS.lucia, 'Lucía Fernández', 'AR', 5280, '2025-11-20T13:22:00Z'),
  person(IDS.minh, 'Minh Tran', 'VN', 1975, '2026-02-02T04:51:00Z'),
  person(IDS.sara, 'Sara Lindqvist', 'SE', 8830, '2025-12-01T08:15:00Z'),
  person(IDS.jonas, 'Jonas Weber', 'DE', 3410, '2025-12-03T11:30:00Z'),
  business(IDS.fenwick, 'Fenwick Systems Ltd', 'GB', 0, 48200, '2025-11-02T10:00:00Z'),
  business(IDS.landlord, 'Adewale Properties Ltd', 'NG', 6200, 0, '2026-01-10T12:00:00Z'),
  business(IDS.studio, 'Studio Nord GmbH', 'DE', 2900, 0, '2026-01-15T12:00:00Z'),
  {
    id: IDS.bluewater, kind: 'business', name: 'Bluewater Trading', country: 'ZZ', jurisdictionId: 'baseline',
    review: 'rejected', tier: 'basic', auditorBound: false, balance: 0, publicBalance: 0, createdAt: '2026-05-28T09:00:00Z',
  },
];

let txn = 1;
function t(from: string, to: string, amount: number, at: string, memo?: string): Transfer {
  const n = txn++;
  return { id: `t${n}`, tx: demoTx(n), from, to, amount, at, memo, status: 'settled' };
}

const transfers: Transfer[] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) =>
    t(IDS.fenwick, IDS.lucia, 3100, `2025-${String(m).padStart(2, '0')}-27T09:00:00Z`, 'Salary'),
  ),
  t(IDS.fenwick, IDS.ada, 3000, '2026-02-27T09:00:00Z', 'Salary February'),
  t(IDS.ada, IDS.ngozi, 200, '2026-03-03T18:20:00Z', 'School fees for Chidi'),
  t(IDS.ada, IDS.landlord, 850, '2026-03-14T08:05:00Z', 'March rent'),
  t(IDS.studio, IDS.ada, 420, '2026-03-21T15:44:00Z', 'Website build'),
  t(IDS.fenwick, IDS.ada, 3000, '2026-03-28T09:00:00Z', 'Salary March'),
  t(IDS.fenwick, IDS.ada, 3000, '2026-04-28T09:00:00Z', 'Salary April'),
  t(IDS.ada, IDS.landlord, 850, '2026-04-14T08:02:00Z', 'April rent'),
  t(IDS.fenwick, IDS.sara, 4200, '2026-09-28T09:00:00Z', 'Contract fee'),
  t(IDS.fenwick, IDS.ada, 3000, '2026-11-27T09:00:00Z', 'Salary November'),
  t(IDS.ada, IDS.ngozi, 200, '2026-12-03T19:10:00Z', 'For Mum'),
];

const reviews: ReviewCase[] = [
  ...accounts
    .filter((a) => a.kind === 'person')
    .map<ReviewCase>((a) => ({
      id: `kyc_${a.name.split(' ')[0].toLowerCase()}`,
      kind: 'kyc', accountId: a.id, name: a.name, country: a.country, submittedAt: a.createdAt, status: 'approved', tier: a.tier,
      checks: { document: 'pass', liveness: 'pass', sanctions: 'clear', address: a.tier === 'full' ? 'pass' : 'missing' },
      decidedBy: 'rules', decidedAt: a.createdAt,
      details: [{ label: 'Document', value: 'Passport' }],
    })),
  {
    id: 'kyb_fenwick', kind: 'kyb', accountId: IDS.fenwick, name: 'Fenwick Systems Ltd', country: 'GB', submittedAt: '2025-10-28T10:00:00Z',
    status: 'approved', tier: 'full', checks: { document: 'pass', sanctions: 'clear', ubo: 'pass' },
    decidedBy: 'Harbor Compliance', decidedAt: '2025-11-02T10:00:00Z',
    details: [
      { label: 'Registration no.', value: '12873340' },
      { label: 'Beneficial owners', value: '2 (each over 25%)' },
      { label: 'Activity', value: 'Software services · payroll in 9 countries' },
    ],
  },
  {
    id: 'kyc_kenji', kind: 'kyc', accountId: IDS.kenji, name: 'Kenji Watanabe', country: 'JP', submittedAt: '2026-12-10T06:41:00Z',
    status: 'pending_review', tier: 'full', checks: { document: 'pass', liveness: 'pass', sanctions: 'possible_match', address: 'pass' },
    note: 'Name is a 91% match to a listed person. Date of birth differs.',
    details: [
      { label: 'Document', value: 'Passport · Japan' },
      { label: 'Date of birth', value: '1990-04-17' },
      { label: 'Screening hit', value: '"Kenji Watanabe", born 1961' },
    ],
  },
  {
    id: 'kyb_atlas', kind: 'kyb', accountId: IDS.atlas, name: 'Atlas Freight FZE', country: 'AE', submittedAt: '2026-12-09T13:10:00Z',
    status: 'pending_review', tier: 'full', checks: { document: 'pass', sanctions: 'clear', ubo: 'missing' },
    note: 'One beneficial owner (30%) has not uploaded an ID.',
    details: [
      { label: 'Registration no.', value: 'FZE-48812' },
      { label: 'Beneficial owners', value: '3 declared · 2 verified' },
      { label: 'Activity', value: 'Freight forwarding · pays drivers in 4 countries' },
    ],
  },
];

const L = (e: Omit<LogEntry, 'id'>, i: number): LogEntry => ({ id: `log${i}`, ...e });

const log: LogEntry[] = [
  { at: '2026-01-04T12:00:00Z', kind: 'custodian_candidate', visibility: 'public', actor: 'Harbor', title: 'Custodian council formed · 2 of 3', detail: 'Key ceremony completed. Shares dealt to Harbor Compliance, Adeyemi & Co. and Ombudsman Partners. Dealer key destroyed.', tx: demoTx(901) },
  { at: '2026-01-09T10:00:00Z', kind: 'requester_accredited', visibility: 'public', actor: 'Custodian council', title: 'Accredited: Tax authority · Nigeria (demo)', detail: 'Tax requests only · up to 366 days · no embargo.', tx: demoTx(902), requesterId: 'r_ng_tax' },
  { at: '2026-01-12T10:00:00Z', kind: 'requester_accredited', visibility: 'public', actor: 'Custodian council', title: 'Accredited: Tax authority · Argentina (demo)', detail: 'Tax requests only · up to 366 days · no embargo.', tx: demoTx(903), requesterId: 'r_ar_tax' },
  { at: '2026-01-20T10:00:00Z', kind: 'requester_accredited', visibility: 'public', actor: 'Custodian council', title: 'Accredited: Tax authority · Germany (demo)', detail: 'Tax requests only · up to 366 days · no embargo.', tx: demoTx(904), requesterId: 'r_de_tax' },
  { at: '2026-02-02T11:00:00Z', kind: 'self_export', visibility: 'subject', actor: 'Ada Okafor', title: 'You exported your 2025 statement', detail: 'Self-export · no warrant · shared with your accountant.', subject: IDS.ada },
  { at: '2026-03-02T10:00:00Z', kind: 'requester_accredited', visibility: 'public', actor: 'Custodian council', title: 'Accredited: Financial supervisor · Sweden (demo)', detail: 'AML / fraud only · up to 90 days · embargo up to 30 days.', tx: demoTx(905), requesterId: 'r_se_fsa' },
  { at: '2026-06-01T09:00:00Z', kind: 'deny_added', visibility: 'public', actor: 'Harbor', title: 'Deny list: GBLU…Q66N added', detail: 'Sanctions list match. Transfers to or from it now fail on-chain.', tx: demoTx(906) },
  { at: '2026-06-01T14:00:00Z', kind: 'warrant_filed', visibility: 'public', actor: 'Tax authority · Germany (demo)', title: 'Warrant #2 filed', detail: '1 Jan – 31 Dec 2025 · tax basis.', tx: demoTx(907), warrantId: 2, subject: IDS.jonas, requesterId: 'r_de_tax' },
  { at: '2026-06-02T09:30:00Z', kind: 'warrant_rejected', visibility: 'public', actor: 'Adeyemi & Co.', title: 'Warrant #2 rejected', detail: 'No legal-basis document attached.', tx: demoTx(908), warrantId: 2 },
  { at: '2026-06-02T16:10:00Z', kind: 'warrant_rejected', visibility: 'public', actor: 'Ombudsman Partners', title: 'Warrant #2 rejected · 2 of 3', detail: 'Closed: two custodians rejected it.', tx: demoTx(909), warrantId: 2 },
  { at: '2026-06-10T08:00:00Z', kind: 'warrant_filed', visibility: 'public', actor: 'Tax authority · Nigeria (demo)', title: 'Warrant #3 filed', detail: '1 – 31 Mar 2026 · tax audit notice TA/2026/0412.', tx: demoTx(910), warrantId: 3, subject: IDS.ada, requesterId: 'r_ng_tax' },
  { at: '2026-06-11T10:20:00Z', kind: 'warrant_approved', visibility: 'public', actor: 'Harbor Compliance', title: 'Warrant #3 approved · 1 of 3', detail: 'Audit notice checked.', tx: demoTx(911), warrantId: 3 },
  { at: '2026-06-12T09:05:00Z', kind: 'warrant_approved', visibility: 'public', actor: 'Adeyemi & Co.', title: 'Warrant #3 approved · 2 of 3', detail: 'Valid audit notice; scope limited to March as requested.', tx: demoTx(912), warrantId: 3 },
  { at: '2026-06-12T09:06:00Z', kind: 'disclosure', visibility: 'public', actor: 'Custodian nodes', title: 'Warrant #3 disclosed · 4 records', detail: 'Statement hash recorded. Account holder notified.', tx: demoTx(913), warrantId: 3, subject: IDS.ada },
  { at: '2026-06-15T11:00:00Z', kind: 'warrant_filed', visibility: 'public', actor: 'Tax authority · Argentina (demo)', title: 'Warrant #4 filed', detail: '1 Jan – 31 Dec 2025 · tax basis.', tx: demoTx(914), warrantId: 4, subject: IDS.lucia, requesterId: 'r_ar_tax' },
  { at: '2026-06-16T12:00:00Z', kind: 'contract_rejected', visibility: 'public', actor: 'Tax authority · Nigeria (demo)', title: 'Rejected by contract: WarrantTooBroad', detail: '549 days requested; the tax limit for Nigeria is 366 days. No warrant was created.', tx: demoTx(915), subject: IDS.tunde, requesterId: 'r_ng_tax' },
  { at: '2026-06-16T15:00:00Z', kind: 'warrant_approved', visibility: 'public', actor: 'Harbor Compliance', title: 'Warrant #4 approved · 1 of 3', detail: 'Audit reference checked.', tx: demoTx(916), warrantId: 4 },
  { at: '2026-06-19T10:40:00Z', kind: 'request_refused', visibility: 'public', actor: 'Custodian nodes', title: 'Refused: April request under warrant #3', detail: 'Warrant #3 covers 1 – 31 Mar 2026 only. All 3 nodes refused. 0 records.', tx: demoTx(917), warrantId: 3, subject: IDS.ada },
  { at: '2026-12-05T09:00:00Z', kind: 'warrant_filed', visibility: 'public', actor: 'Financial supervisor · Sweden (demo)', title: 'Warrant #5 filed · embargoed', detail: '60-day window · AML investigation · subject hidden until 4 Jan 2027.', tx: demoTx(918), warrantId: 5, subject: IDS.sara, requesterId: 'r_se_fsa' },
  { at: '2026-12-01T09:00:00Z', kind: 'requester_proposed', visibility: 'public', actor: 'Harbor', title: 'Proposed: Financial intelligence unit · Nigeria (demo)', detail: 'AML / fraud · up to 90 days · embargo up to 60 days. Needs 2 of 3 custodians.', tx: demoTx(919), requesterId: 'r_ng_fiu' },
  { at: '2026-12-02T14:00:00Z', kind: 'requester_vote', visibility: 'public', actor: 'Harbor Compliance', title: 'Vote: approve Financial intelligence unit · Nigeria', detail: '1 of 3.', tx: demoTx(920), requesterId: 'r_ng_fiu' },
].map((e, i) => L(e as Omit<LogEntry, 'id'>, i));

/**
 * Make every seeded balance equal what its event history adds up to, so that
 * rebuilding a wallet from the event archive gives the same number. Missing
 * money arrives as a deposit (on-ramp, then wrap); extra money left as a cash-out
 * (unwrap, then off-ramp at a local anchor).
 */
function reconcile(accs: Account[], txs: Transfer[]): Transfer[] {
  const out = [...txs];
  let n = 500;
  for (const a of accs) {
    let net = 0;
    for (const t of txs) {
      if (t.status !== 'settled') continue;
      if (t.to === a.id) net += t.amount;
      if (t.from === a.id) net -= t.amount;
    }
    const delta = Math.round((a.balance - net) * 100) / 100;
    if (delta > 0) {
      out.push({ id: `t${n}`, tx: demoTx(n++), from: a.id, to: a.id, amount: delta, at: a.createdAt, memo: a.kind === 'business' ? 'Wrap USDC → confidential USDC' : 'Deposit via local on-ramp', status: 'settled', kind: 'wrap' });
    } else if (delta < 0) {
      out.push({ id: `t${n}`, tx: demoTx(n++), from: a.id, to: a.id, amount: -delta, at: '2026-12-01T10:00:00Z', memo: 'Cash out to bank via local anchor', status: 'settled', kind: 'unwrap' });
    }
  }
  return out;
}

export function seedState(): State {
  return {
    version: 4,
    operator: { name: 'Harbor', tagline: 'Licensed operator of confidential USDC · demo' },
    profiles: structuredClone(profiles),
    accounts: structuredClone(accounts),
    transfers: reconcile(accounts, structuredClone(transfers)),
    reviews: structuredClone(reviews),
    custodians: [
      { id: 'c1', name: 'Harbor Compliance', description: "The operator's own compliance team", independent: false, country: 'GB', share: 1, status: 'active', nodeOnline: true, joinedAt: '2026-01-04T12:00:00Z' },
      { id: 'c2', name: 'Adeyemi & Co.', description: 'Independent law firm', independent: true, country: 'NG', share: 2, status: 'active', nodeOnline: true, joinedAt: '2026-01-04T12:00:00Z' },
      { id: 'c3', name: 'Ombudsman Partners', description: 'Independent consumer-rights advocate', independent: true, country: 'CH', share: 3, status: 'active', nodeOnline: true, joinedAt: '2026-01-04T12:00:00Z' },
    ],
    requesters: [
      { id: 'r_ng_tax', name: 'Tax authority · Nigeria (demo)', kind: 'tax', country: 'NG', mandate: 'Tax administration and audits', contactEmail: 'audits@tax-ng.example', officers: [{ name: 'B. Adebayo', title: 'Audit lead' }, { name: 'K. Nwosu', title: 'Investigator' }], status: 'accredited', approvals: ['c1', 'c2'], rejections: [], appliedAt: '2026-01-05T10:00:00Z', accreditedAt: '2026-01-09T10:00:00Z', tx: demoTx(902) },
      { id: 'r_ar_tax', name: 'Tax authority · Argentina (demo)', kind: 'tax', country: 'AR', mandate: 'Tax administration and audits', contactEmail: 'auditoria@tax-ar.example', officers: [{ name: 'M. Ruiz', title: 'Auditor' }], status: 'accredited', approvals: ['c1', 'c3'], rejections: [], appliedAt: '2026-01-07T10:00:00Z', accreditedAt: '2026-01-12T10:00:00Z', tx: demoTx(903) },
      { id: 'r_de_tax', name: 'Tax authority · Germany (demo)', kind: 'tax', country: 'DE', mandate: 'Tax administration and audits', contactEmail: 'pruefung@tax-de.example', officers: [{ name: 'L. Hoffmann', title: 'Auditor' }], status: 'accredited', approvals: ['c2', 'c3'], rejections: [], appliedAt: '2026-01-14T10:00:00Z', accreditedAt: '2026-01-20T10:00:00Z', tx: demoTx(904) },
      { id: 'r_se_fsa', name: 'Financial supervisor · Sweden (demo)', kind: 'regulator', country: 'SE', mandate: 'Anti-money-laundering supervision', contactEmail: 'aml@fsa-se.example', officers: [{ name: 'E. Berg', title: 'AML investigator' }], status: 'accredited', approvals: ['c1', 'c3'], rejections: [], appliedAt: '2026-02-20T10:00:00Z', accreditedAt: '2026-03-02T10:00:00Z', tx: demoTx(905) },
      { id: 'r_ng_fiu', name: 'Financial intelligence unit · Nigeria (demo)', kind: 'regulator', country: 'NG', mandate: 'Anti-money-laundering and counter-terrorist financing', contactEmail: 'requests@fiu-ng.example', officers: [{ name: 'S. Danjuma', title: 'Analyst' }, { name: 'R. Eze', title: 'Analyst' }], status: 'proposed', approvals: ['c1'], rejections: [], appliedAt: '2026-11-28T10:00:00Z' },
      { id: 'r_us_court', name: 'District court · United States (demo)', kind: 'court', country: 'US', mandate: 'Court orders in civil and criminal matters', contactEmail: 'clerk@court-us.example', officers: [{ name: 'J. Miller', title: 'Clerk of court' }], status: 'applied', approvals: [], rejections: [], appliedAt: '2026-12-08T15:00:00Z' },
    ],
    warrants: [
      { id: 2, requesterId: 'r_de_tax', subject: IDS.jonas, from: '2025-01-01', to: '2025-12-31', basis: 'Tax audit notice', reference: 'DE-ST-2026-118', docHash: '', filedAt: '2026-06-01T14:00:00Z', filedTx: demoTx(907), status: 'rejected', approvals: [], rejections: [{ custodianId: 'c2', at: '2026-06-02T09:30:00Z', tx: demoTx(908), note: 'No legal-basis document attached.' }, { custodianId: 'c3', at: '2026-06-02T16:10:00Z', tx: demoTx(909), note: 'Agree: no document.' }] },
      { id: 3, requesterId: 'r_ng_tax', subject: IDS.ada, from: '2026-03-01', to: '2026-03-31', basis: 'Tax audit notice', reference: 'TA/2026/0412', docText: 'NOTICE OF TAX AUDIT\nReference: TA/2026/0412\nTaxpayer: holder of the account named in this warrant\nPeriod under audit: 1 March 2026 to 31 March 2026\nGrounds: freelance income in March 2026 not declared.', docHash: '5d1c8e0b7a4f2c9e1d6b3a8f0e5c7d2b4a9f1e3c6d8b0a2e4f7c9d1b3a5e08af', filedAt: '2026-06-10T08:00:00Z', filedTx: demoTx(910), status: 'disclosed', approvals: [{ custodianId: 'c1', at: '2026-06-11T10:20:00Z', tx: demoTx(911), note: 'Audit notice checked.' }, { custodianId: 'c2', at: '2026-06-12T09:05:00Z', tx: demoTx(912), note: 'Valid audit notice; scope limited to March as requested.' }], rejections: [], expiresAt: '2026-07-12T09:05:00Z', disclosure: { at: '2026-06-12T09:06:00Z', tx: demoTx(913), statementHash: '7b21f0c4d9e8a3b6c1f5e2d7a0b9c4e8f3a6d1b5c0e9f4a7d2b8c3e6f1a9e9c0', records: 4 } },
      { id: 4, requesterId: 'r_ar_tax', subject: IDS.lucia, from: '2025-01-01', to: '2025-12-31', basis: 'Tax audit notice', reference: 'AR-FIS-2026-0077', docText: 'NOTIFICACIÓN DE FISCALIZACIÓN\nReferencia: AR-FIS-2026-0077\nContribuyente: titular de la cuenta indicada\nPeríodo: 1 de enero a 31 de diciembre de 2025\nMotivo: ingresos del exterior no declarados en la DDJJ 2025.', docHash: '9a3e5c1b7d0f2e4a6c8b1d3f5e7a9c0b2d4f6e8a1c3b5d7f9e0a2c4b6d8f1e3a', filedAt: '2026-06-15T11:00:00Z', filedTx: demoTx(914), status: 'pending', approvals: [{ custodianId: 'c1', at: '2026-06-16T15:00:00Z', tx: demoTx(916), note: 'Audit reference checked.' }], rejections: [] },
      { id: 5, requesterId: 'r_se_fsa', subject: IDS.sara, from: '2026-09-01', to: '2026-10-30', basis: 'AML investigation', reference: 'SE-AML-2026-031', docText: 'REQUEST FOR INFORMATION · AML\nCase: SE-AML-2026-031\nPeriod: 1 September 2026 to 30 October 2026\nGrounds: incoming payments structured below reporting thresholds.\nConfidentiality: tipping-off rules apply; notice to the customer delayed 30 days.', docHash: '2c4e6a8b0d1f3e5c7a9b2d4f6e8c0a1b3d5f7e9c2a4b6d8f0e1c3a5b7d9f2e4c', embargoUntil: '2027-01-04T09:00:00Z', filedAt: '2026-12-05T09:00:00Z', filedTx: demoTx(918), status: 'pending', approvals: [], rejections: [] },
    ],
    log,
    payrollRuns: [],
    deny: [
      { account: IDS.bluewater, name: 'Bluewater Trading', reason: 'Sanctions list match', addedAt: '2026-06-01T09:00:00Z' },
    ],
    session: { holderId: IDS.ada, businessId: IDS.fenwick, requesterId: 'r_ng_tax', custodianId: 'c2' },
    nextWarrantId: 6,
  };
}
