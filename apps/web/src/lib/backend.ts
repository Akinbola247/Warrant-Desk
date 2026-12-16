import { useSyncExternalStore } from 'react';
import { accountId, addDays, daysBetween, isoDay, sha256Hex, txHash, uid } from './format';
import { seedState, profileIdFor } from './seed';
import { countryName } from './countries';
import {
  ContractError,
  type Account,
  type Custodian,
  type JurisdictionProfile,
  type KycTier,
  type LogEntry,
  type PayrollRun,
  type Requester,
  type RequesterKind,
  type ReviewCase,
  type State,
  type StatementRecord,
  type Transfer,
  type Warrant,
} from './types';

// Demo backend. It runs in the browser and keeps state in localStorage so every
// role (holder, business, authority, custodian, operator, public) sees the same
// world. Each rule below is a rule the Soroban contracts or custodian nodes
// enforce on Stellar; the error names match the contract errors.

const KEY = 'warrant-desk:state';

/** Contract error numbers, shown as Error(Contract, #n) Name like the chain does. */
export const ERROR_CODES: Record<string, number> = {
  RequesterNotAccredited: 1,
  OutOfJurisdiction: 2,
  SubjectNotFound: 3,
  SubjectNotBound: 4,
  WarrantTooBroad: 5,
  EmbargoNotAllowed: 6,
  InvalidWindow: 7,
  MissingLegalBasis: 8,
  WarrantClosed: 9,
  NotVerified: 10,
  RecipientNotVerified: 11,
  DenyListed: 12,
  InsufficientBalance: 13,
  TierLimitExceeded: 14,
  AlreadyVoted: 15,
  NotCustodian: 16,
  OutOfScope: 17,
  WarrantExpired: 18,
  NotDisclosed: 19,
  NodesOffline: 20,
};

export function errorLabel(code: string): string {
  return `Error(Contract, #${ERROR_CODES[code] ?? 0}) ${code}`;
}

// ---------------------------------------------------------------- store

function load(): State {
  const fresh = seedState();
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as State;
      if (parsed.version === fresh.version) return parsed;
    }
  } catch {
    /* fall through to seed */
  }
  return fresh;
}

let state: State = load();
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function commit(next: State) {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage full or disabled: keep in memory */
  }
  emit();
}

function update<T>(fn: (draft: State) => T): T {
  const draft = structuredClone(state);
  const out = fn(draft);
  commit(draft);
  return out;
}

if (typeof window !== 'undefined') {
  // Keep tabs in step: open the custodian in one tab and the holder in another.
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) {
      state = load();
      emit();
    }
  });
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useStore(): State {
  return useSyncExternalStore(subscribe, () => state);
}

export function getState(): State {
  return state;
}

export function resetDemo() {
  commit(seedState());
  void syncSeedStatements();
}

/**
 * The seed ships placeholder statement hashes. Replace them with the real hash of
 * each seeded disclosure so "Verify a statement" works on seeded warrants too.
 * Only seeded warrants are touched; live disclosures keep the hash they were given.
 */
const SEED_WARRANTS = new Set(seedState().warrants.map((w) => w.id));
async function syncSeedStatements() {
  const fixes: { id: number; hash?: string; records?: number; docHash?: string }[] = [];
  for (const w of state.warrants) {
    if (!SEED_WARRANTS.has(w.id)) continue;
    const fix: (typeof fixes)[number] = { id: w.id };
    if (w.docText) {
      const dh = await sha256Hex(w.docText);
      if (dh !== w.docHash) fix.docHash = dh;
    }
    if (w.disclosure) {
      const recs = recordsFor(state, w.subject, w.from, w.to);
      const hash = await statementHash(recs);
      if (hash !== w.disclosure.statementHash) Object.assign(fix, { hash, records: recs.length });
    }
    if (fix.hash || fix.docHash) fixes.push(fix);
  }
  if (fixes.length === 0) return;
  update((d) => {
    for (const f of fixes) {
      const w = d.warrants.find((x) => x.id === f.id);
      if (!w) continue;
      if (f.docHash) w.docHash = f.docHash;
      if (f.hash && w.disclosure) {
        w.disclosure.statementHash = f.hash;
        w.disclosure.records = f.records!;
      }
    }
  });
}
void syncSeedStatements();

export function now(): string {
  return new Date().toISOString();
}

// ---------------------------------------------------------------- selectors

export function accountOf(s: State, id: string): Account | undefined {
  return s.accounts.find((a) => a.id === id);
}

export function nameOf(s: State, id: string): string {
  return accountOf(s, id)?.name ?? 'Unknown account';
}

export function requesterOf(s: State, id: string): Requester | undefined {
  return s.requesters.find((r) => r.id === id);
}

export function custodianOf(s: State, id: string): Custodian | undefined {
  return s.custodians.find((c) => c.id === id);
}

export function warrantOf(s: State, id: number): Warrant | undefined {
  return s.warrants.find((w) => w.id === id);
}

export function profileFor(s: State, country: string): JurisdictionProfile {
  const id = profileIdFor(country, s.profiles);
  return s.profiles.find((p) => p.id === id)!;
}

export function activeCustodians(s: State): Custodian[] {
  return s.custodians.filter((c) => c.status === 'active');
}

export const THRESHOLD = 2;

export function isDenied(s: State, id: string): boolean {
  return s.deny.some((d) => d.account === id);
}

export function sortedLog(entries: LogEntry[]): LogEntry[] {
  return [...entries].sort((a, b) => b.at.localeCompare(a.at));
}

/** A warrant is embargoed while its embargo date is in the future. */
export function isEmbargoed(w: Warrant | undefined, at: string = now()): boolean {
  return !!w?.embargoUntil && w.embargoUntil > at;
}

/** The public transparency log. Embargoed warrants keep the subject hidden. */
export function publicLog(s: State): LogEntry[] {
  return sortedLog(s.log.filter((e) => e.visibility === 'public'));
}

export function subjectHidden(s: State, e: LogEntry): boolean {
  if (e.warrantId == null) return false;
  return isEmbargoed(warrantOf(s, e.warrantId));
}

/** Everything that touched one holder's records: the "who looked at my money" feed. */
export function accessFeed(s: State, holderId: string): LogEntry[] {
  const t = now();
  return sortedLog(
    s.log.filter((e) => {
      const w = e.warrantId != null ? warrantOf(s, e.warrantId) : undefined;
      const mine = e.subject === holderId || w?.subject === holderId;
      if (!mine) return false;
      if (e.visibleFrom && e.visibleFrom > t) return false;
      if (w && isEmbargoed(w, t)) return false;
      return true;
    }),
  );
}

export function transfersOf(s: State, id: string): Transfer[] {
  return s.transfers
    .filter((t) => t.from === id || t.to === id)
    .sort((a, b) => b.at.localeCompare(a.at));
}

export function outgoingThisMonth(s: State, id: string): number {
  const month = now().slice(0, 7);
  return s.transfers
    .filter((t) => t.from === id && t.status === 'settled' && isTransfer(t) && t.at.startsWith(month))
    .reduce((sum, t) => sum + t.amount, 0);
}

export function isTransfer(t: Transfer): boolean {
  return (t.kind ?? 'transfer') === 'transfer';
}

/** Rebuild a confidential balance from its full event history (what Recover does). */
export function balanceFromEvents(events: Transfer[], id: string): number {
  let b = 0;
  for (const t of events) {
    if (t.status !== 'settled') continue;
    if (t.kind === 'wrap' && t.to === id) b += t.amount;
    else if (t.kind === 'unwrap' && t.from === id) b -= t.amount;
    else if (isTransfer(t)) {
      if (t.to === id) b += t.amount;
      if (t.from === id) b -= t.amount;
    }
  }
  return Math.round(b * 100) / 100;
}

export function monthlyLimit(s: State, a: Account): number | null {
  const p = profileFor(s, a.country);
  return a.tier === 'basic' ? p.kycLimits.basicMonthlyUsd : p.kycLimits.fullMonthlyUsd;
}

/** Records a holder's account would disclose for a date range (inclusive). */
export function recordsFor(s: State, id: string, from: string, to: string): StatementRecord[] {
  return s.transfers
    .filter(
      (t) =>
        t.status === 'settled' &&
        isTransfer(t) &&
        (t.from === id || t.to === id) &&
        t.at.slice(0, 10) >= from &&
        t.at.slice(0, 10) <= to,
    )
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((t) => ({
      tx: t.tx,
      at: t.at,
      direction: t.to === id ? 'in' : 'out',
      counterparty: t.to === id ? t.from : t.to,
      amount: t.amount,
      memo: t.memo,
    }));
}

export function statementHash(records: StatementRecord[]): Promise<string> {
  return sha256Hex(JSON.stringify(records));
}

export function warrantExpired(w: Warrant, at: string = now()): boolean {
  return w.status === 'disclosed' && !!w.expiresAt && w.expiresAt < at;
}

export function warrantLabel(w: Warrant): string {
  if (warrantExpired(w)) return 'Disclosed · access expired';
  return { pending: 'Waiting for custodians', disclosed: 'Disclosed', rejected: 'Rejected', expired: 'Expired' }[w.status];
}

// ---------------------------------------------------------------- log

function log(d: State, e: Omit<LogEntry, 'id'>) {
  d.log.push({ id: uid('log'), ...e });
}

// ---------------------------------------------------------------- sanctions screening (demo list)

const WATCHLIST = ['Kenji Watanabe', 'Viktor Orlov', 'Bluewater Trading', 'Marco Silva Ferreira'];

function tokens(name: string): string[] {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Demo screening: a possible match when every token of a listed name appears. */
export function screen(name: string): { result: 'clear' | 'possible_match'; hit?: string } {
  const mine = new Set(tokens(name));
  for (const listed of WATCHLIST) {
    const t = tokens(listed);
    if (t.length > 0 && t.every((x) => mine.has(x))) return { result: 'possible_match', hit: listed };
  }
  return { result: 'clear' };
}

// ---------------------------------------------------------------- onboarding

export interface KycInput {
  name: string;
  email: string;
  country: string;
  dob: string;
  document: 'passport' | 'national_id' | 'drivers_licence' | 'residence_permit';
  documentNumber: string;
  liveness: boolean;
  address?: string;
}

const DOC_LABEL: Record<KycInput['document'], string> = {
  passport: 'Passport',
  national_id: 'National ID card',
  drivers_licence: "Driver's licence",
  residence_permit: 'Residence permit',
};

/** Holder sign-up. Clean cases are approved by rules; screening hits go to a human. */
export function submitKyc(input: KycInput): { account: Account; review: ReviewCase } {
  return update((d) => {
    const at = now();
    const sc = screen(input.name);
    const tier: KycTier = input.address ? 'full' : 'basic';
    const docOk = input.documentNumber.trim().length >= 5;
    const clean = docOk && input.liveness && sc.result === 'clear';
    const status = clean ? 'approved' : 'pending_review';
    const account: Account = {
      id: accountId(),
      kind: 'person',
      name: input.name.trim(),
      country: input.country,
      jurisdictionId: profileIdFor(input.country, d.profiles),
      review: status,
      tier,
      auditorBound: clean,
      balance: 0,
      publicBalance: 0,
      createdAt: at,
      email: input.email,
    };
    const review: ReviewCase = {
      id: uid('kyc'),
      kind: 'kyc',
      accountId: account.id,
      name: account.name,
      country: input.country,
      submittedAt: at,
      status,
      tier,
      checks: {
        document: docOk ? 'pass' : 'fail',
        liveness: input.liveness ? 'pass' : 'fail',
        sanctions: sc.result,
        address: input.address ? 'pass' : 'missing',
      },
      decidedBy: clean ? 'rules' : undefined,
      decidedAt: clean ? at : undefined,
      note:
        sc.result === 'possible_match'
          ? `Name matches the listed person "${sc.hit}". A reviewer must compare date of birth and document.`
          : !docOk
            ? 'Document number could not be read.'
            : !input.liveness
              ? 'Liveness check not completed.'
              : undefined,
      details: [
        { label: 'Document', value: `${DOC_LABEL[input.document]} · ${countryName(input.country)}` },
        { label: 'Date of birth', value: input.dob },
        ...(input.address ? [{ label: 'Address', value: input.address }] : []),
        { label: 'Email', value: input.email },
      ],
    };
    d.accounts.push(account);
    d.reviews.push(review);
    d.session.holderId = account.id;
    return { account, review };
  });
}

export interface KybInput {
  name: string;
  country: string;
  registrationNumber: string;
  activity: string;
  email: string;
  directors: string[];
  owners: { name: string; share: number; idUploaded: boolean }[];
  startingUsdc: number;
}

/** Business sign-up. Every KYB case gets a human review. */
export function submitKyb(input: KybInput): { account: Account; review: ReviewCase } {
  return update((d) => {
    const at = now();
    const names = [input.name, ...input.directors, ...input.owners.map((o) => o.name)];
    const hit = names.map(screen).find((r) => r.result === 'possible_match');
    const uboOk = input.owners.length > 0 && input.owners.every((o) => o.idUploaded);
    const account: Account = {
      id: accountId(),
      kind: 'business',
      name: input.name.trim(),
      country: input.country,
      jurisdictionId: profileIdFor(input.country, d.profiles),
      review: 'pending_review',
      tier: 'full',
      auditorBound: false,
      balance: 0,
      publicBalance: input.startingUsdc,
      createdAt: at,
      email: input.email,
    };
    const review: ReviewCase = {
      id: uid('kyb'),
      kind: 'kyb',
      accountId: account.id,
      name: account.name,
      country: input.country,
      submittedAt: at,
      status: 'pending_review',
      tier: 'full',
      checks: { document: input.registrationNumber.trim() ? 'pass' : 'fail', sanctions: hit ? 'possible_match' : 'clear', ubo: uboOk ? 'pass' : 'missing' },
      note: hit
        ? `Screening: "${hit.hit}" is on the demo watch list.`
        : uboOk
          ? 'All checks passed. Business accounts always get a human review.'
          : 'At least one beneficial owner has not uploaded an ID.',
      details: [
        { label: 'Registration no.', value: input.registrationNumber },
        { label: 'Activity', value: input.activity },
        { label: 'Directors', value: input.directors.join(', ') || '—' },
        {
          label: 'Beneficial owners',
          value: input.owners.map((o) => `${o.name} (${o.share}%${o.idUploaded ? '' : ', ID missing'})`).join(', ') || '—',
        },
        { label: 'Email', value: input.email },
      ],
    };
    d.accounts.push(account);
    d.reviews.push(review);
    d.session.businessId = account.id;
    return { account, review };
  });
}

/** Operator reviewer decides a KYC/KYB case. Approval binds the account to the auditor key. */
export function decideReview(reviewId: string, decision: 'approved' | 'rejected', note: string) {
  update((d) => {
    const r = d.reviews.find((x) => x.id === reviewId);
    if (!r || r.status !== 'pending_review') return;
    r.status = decision;
    r.decidedBy = 'Harbor Compliance';
    r.decidedAt = now();
    if (note.trim()) r.note = note.trim();
    const a = d.accounts.find((x) => x.id === r.accountId);
    if (a) {
      a.review = decision;
      a.auditorBound = decision === 'approved';
    }
  });
}

/** Upgrade a basic holder to full KYC by adding proof of address. */
export function upgradeTier(accountId: string, address: string) {
  update((d) => {
    const a = d.accounts.find((x) => x.id === accountId);
    if (!a) return;
    a.tier = 'full';
    const r = d.reviews.find((x) => x.accountId === accountId);
    if (r) {
      r.tier = 'full';
      r.checks.address = 'pass';
      r.details.push({ label: 'Address', value: address });
    }
  });
}

// ---------------------------------------------------------------- payments

function fail(d: State, from: string, to: string, amount: number, memo: string | undefined, code: string): never {
  const tx = txHash();
  d.transfers.push({ id: uid('t'), tx, from, to, amount, memo, at: now(), status: 'failed', error: code });
  throw new ContractError(code, errorLabel(code), tx);
}

function sendIn(d: State, from: string, to: string, amount: number, memo?: string): Transfer {
  const a = d.accounts.find((x) => x.id === from);
  const b = d.accounts.find((x) => x.id === to);
  if (!(amount > 0)) throw new ContractError('InvalidAmount', 'Enter an amount above zero.');
  if (!a || a.review !== 'approved' || !a.auditorBound) throw new ContractError('NotVerified', errorLabel('NotVerified'));
  if (d.deny.some((x) => x.account === from || x.account === to)) fail(d, from, to, amount, memo, 'DenyListed');
  if (!b || b.review !== 'approved' || !b.auditorBound) fail(d, from, to, amount, memo, 'RecipientNotVerified');
  if (a.balance < amount) fail(d, from, to, amount, memo, 'InsufficientBalance');
  const p = d.profiles.find((x) => x.id === profileIdFor(a.country, d.profiles))!;
  const limit = a.tier === 'basic' ? p.kycLimits.basicMonthlyUsd : p.kycLimits.fullMonthlyUsd;
  if (limit != null) {
    const month = now().slice(0, 7);
    const used = d.transfers
      .filter((t) => t.from === from && t.status === 'settled' && isTransfer(t) && t.at.startsWith(month))
      .reduce((sum, t) => sum + t.amount, 0);
    if (used + amount > limit) fail(d, from, to, amount, memo, 'TierLimitExceeded');
  }
  a.balance = Math.round((a.balance - amount) * 100) / 100;
  b.balance = Math.round((b.balance + amount) * 100) / 100;
  const t: Transfer = { id: uid('t'), tx: txHash(), from, to, amount, memo, at: now(), status: 'settled', kind: 'transfer' };
  d.transfers.push(t);
  return t;
}

/** Confidential transfer. The amount is encrypted on-chain; only parties and the auditor key can read it. */
export function send(from: string, to: string, amount: number, memo?: string): Transfer {
  // Failed attempts are still recorded (the chain keeps failed transactions), so
  // commit the draft before re-throwing.
  const draft = structuredClone(state);
  try {
    const t = sendIn(draft, from, to, amount, memo);
    commit(draft);
    return t;
  } catch (e) {
    commit(draft);
    throw e;
  }
}

/** Public USDC → confidential USDC. The wrap amount is visible on-chain; later transfers are not. */
export function wrap(accountId: string, amount: number): Transfer {
  return update((d) => {
    const a = d.accounts.find((x) => x.id === accountId);
    if (!a || a.review !== 'approved') throw new ContractError('NotVerified', errorLabel('NotVerified'));
    if (amount <= 0 || amount > a.publicBalance) throw new ContractError('InsufficientBalance', errorLabel('InsufficientBalance'));
    a.publicBalance -= amount;
    a.balance += amount;
    const t: Transfer = { id: uid('t'), tx: txHash(), from: accountId, to: accountId, amount, at: now(), status: 'settled', kind: 'wrap', memo: 'Wrap USDC → confidential USDC' };
    d.transfers.push(t);
    return t;
  });
}

/** A payroll batch: one confidential transfer per line. Lines fail on their own. */
export function runPayroll(businessId: string, label: string, lines: { to: string; amount: number }[]): PayrollRun {
  const draft = structuredClone(state);
  const run: PayrollRun = { id: uid('run'), businessId, at: now(), label, lines: [] };
  for (const l of lines) {
    try {
      const t = sendIn(draft, businessId, l.to, l.amount, label);
      run.lines.push({ to: l.to, amount: l.amount, status: 'settled', tx: t.tx });
    } catch (e) {
      const err = e as ContractError;
      run.lines.push({ to: l.to, amount: l.amount, status: 'failed', tx: err.tx ?? '', error: err.code });
    }
  }
  draft.payrollRuns.push(run);
  commit(draft);
  return run;
}

// ---------------------------------------------------------------- warrants

export interface WarrantInput {
  subject: string;
  from: string;
  to: string;
  basis: string;
  reference: string;
  document: string;
  embargoDays: number;
}

/** File a warrant. The registry contract checks every rule; a refusal is recorded publicly. */
export async function fileWarrant(requesterId: string, input: WarrantInput): Promise<Warrant> {
  const docHash = input.document.trim() ? await sha256Hex(input.document.trim()) : '';
  const s = state;
  const r = requesterOf(s, requesterId);
  const subject = accountOf(s, input.subject.trim());
  const days = input.from && input.to ? daysBetween(input.from, input.to) : 0;

  const refuse = (code: string, detail: string): never => {
    const tx = txHash();
    update((d) => {
      log(d, {
        at: now(),
        kind: 'contract_rejected',
        visibility: 'public',
        actor: r?.name ?? requesterId,
        title: `Rejected by contract: ${code}`,
        detail: `${detail} No warrant was created.`,
        tx,
        subject: subject?.id,
        requesterId,
      });
    });
    throw new ContractError(code, `${errorLabel(code)}: ${detail}`, tx);
  };

  if (!r || r.status !== 'accredited') throw new ContractError('RequesterNotAccredited', errorLabel('RequesterNotAccredited'));
  if (!subject) throw new ContractError('SubjectNotFound', `${errorLabel('SubjectNotFound')}: no account with that address.`);
  if (!input.from || !input.to || input.to < input.from) throw new ContractError('InvalidWindow', `${errorLabel('InvalidWindow')}: the end date is before the start date.`);

  const p = profileFor(s, subject.country);
  const rule = p.rules[r.kind];
  if (subject.country !== r.country)
    refuse('OutOfJurisdiction', `${r.name} can only file for accounts resident in ${countryName(r.country)}; this account is resident in ${countryName(subject.country)}.`);
  if (!subject.auditorBound) refuse('SubjectNotBound', 'This account is not bound to the auditor key, so no one can decrypt it.');
  if (rule.maxWindowDays != null && days > rule.maxWindowDays)
    refuse('WarrantTooBroad', `${days} days requested; the ${r.kind} limit under the ${p.name} is ${rule.maxWindowDays} days.`);
  if (input.embargoDays > rule.maxEmbargoDays)
    refuse(
      'EmbargoNotAllowed',
      rule.maxEmbargoDays === 0
        ? `${r.kind === 'tax' ? 'Tax' : 'This'} requests cannot be embargoed under the ${p.name}.`
        : `${input.embargoDays}-day embargo requested; the limit is ${rule.maxEmbargoDays} days.`,
    );
  if (!docHash) refuse('MissingLegalBasis', 'Attach the legal-basis document (audit notice, order or request letter).');

  return update((d) => {
    const at = now();
    const w: Warrant = {
      id: d.nextWarrantId++,
      requesterId,
      subject: subject.id,
      from: input.from,
      to: input.to,
      basis: input.basis,
      reference: input.reference.trim(),
      docHash,
      docText: input.document.trim(),
      embargoUntil: input.embargoDays > 0 ? addDays(at, input.embargoDays) : undefined,
      filedAt: at,
      filedTx: txHash(),
      status: 'pending',
      approvals: [],
      rejections: [],
    };
    d.warrants.push(w);
    log(d, {
      at,
      kind: 'warrant_filed',
      visibility: 'public',
      actor: r.name,
      title: `Warrant #${w.id} filed${w.embargoUntil ? ' · embargoed' : ''}`,
      detail: `${days}-day window · ${input.basis}${w.embargoUntil ? ` · subject hidden until ${isoDay(new Date(w.embargoUntil))}` : ''}.`,
      tx: w.filedTx,
      warrantId: w.id,
      subject: w.subject,
      requesterId,
    });
    return w;
  });
}

/** A custodian approves or rejects. At 2 of 3 approvals the nodes decrypt and deliver. */
export async function voteWarrant(custodianId: string, warrantId: number, vote: 'approve' | 'reject', note: string): Promise<Warrant> {
  const s = state;
  const w = warrantOf(s, warrantId);
  const c = custodianOf(s, custodianId);
  if (!c || c.status !== 'active') throw new ContractError('NotCustodian', errorLabel('NotCustodian'));
  if (!w || w.status !== 'pending') throw new ContractError('WarrantClosed', errorLabel('WarrantClosed'));
  if ([...w.approvals, ...w.rejections].some((a) => a.custodianId === custodianId))
    throw new ContractError('AlreadyVoted', errorLabel('AlreadyVoted'));

  const willDisclose = vote === 'approve' && w.approvals.length + 1 >= THRESHOLD;
  if (willDisclose && s.custodians.filter((x) => x.status === 'active' && x.nodeOnline).length < THRESHOLD)
    throw new ContractError(
      'NodesOffline',
      `${errorLabel('NodesOffline')}: fewer than 2 custodian nodes are online, so this approval could not release records. Bring a node online and approve again.`,
    );
  const records = willDisclose ? recordsFor(s, w.subject, w.from, w.to) : [];
  const hash = willDisclose ? await statementHash(records) : '';

  return update((d) => {
    const dw = d.warrants.find((x) => x.id === warrantId)!;
    const at = now();
    const tx = txHash();
    const entry = { custodianId, at, tx, note: note.trim() || undefined };
    if (vote === 'approve') {
      dw.approvals.push(entry);
      log(d, {
        at,
        kind: 'warrant_approved',
        visibility: 'public',
        actor: c.name,
        title: `Warrant #${dw.id} approved · ${dw.approvals.length} of 3`,
        detail: note.trim() || 'Approved.',
        tx,
        warrantId: dw.id,
      });
      if (willDisclose) {
        const dAt = new Date(Date.parse(at) + 60_000).toISOString();
        const rules = profileFor(d, accountOf(d, dw.subject)!.country).rules[requesterOf(d, dw.requesterId)!.kind];
        dw.status = 'disclosed';
        dw.expiresAt = addDays(dAt, rules.expiryDays);
        dw.disclosure = { at: dAt, tx: txHash(), statementHash: hash, records: records.length };
        log(d, {
          at: dAt,
          kind: 'disclosure',
          visibility: 'public',
          actor: 'Custodian nodes',
          title: `Warrant #${dw.id} disclosed · ${records.length} record${records.length === 1 ? '' : 's'}`,
          detail: 'Two nodes combined their key shares for this account and date range only. Statement hash recorded. Account holder notified.',
          tx: dw.disclosure.tx,
          warrantId: dw.id,
          subject: dw.subject,
          visibleFrom: dw.embargoUntil,
        });
      }
    } else {
      dw.rejections.push(entry);
      const closed = dw.rejections.length >= THRESHOLD;
      if (closed) dw.status = 'rejected';
      log(d, {
        at,
        kind: 'warrant_rejected',
        visibility: 'public',
        actor: c.name,
        title: `Warrant #${dw.id} rejected${closed ? ' · 2 of 3' : ''}`,
        detail: (note.trim() || 'Rejected.') + (closed ? ' Closed: two custodians rejected it.' : ''),
        tx,
        warrantId: dw.id,
      });
    }
    return dw;
  });
}

/**
 * An authority asks the nodes for records under an approved warrant. Nodes only
 * decrypt inside the warrant's account and date range; anything else is refused
 * and the refusal goes on the public log.
 */
export function requestRecords(requesterId: string, warrantId: number, from: string, to: string): StatementRecord[] {
  const s = state;
  const w = warrantOf(s, warrantId);
  const r = requesterOf(s, requesterId);
  if (!w || !r || w.requesterId !== requesterId) throw new ContractError('NotDisclosed', errorLabel('NotDisclosed'));
  if (w.status !== 'disclosed') throw new ContractError('NotDisclosed', `${errorLabel('NotDisclosed')}: the warrant is not approved.`);
  if (from < w.from || to > w.to) {
    const tx = txHash();
    update((d) =>
      log(d, {
        at: now(),
        kind: 'request_refused',
        visibility: 'public',
        actor: 'Custodian nodes',
        title: `Refused: out-of-scope request under warrant #${w.id}`,
        detail: `Asked for ${from} – ${to}; warrant #${w.id} covers ${w.from} – ${w.to} only. All 3 nodes refused. 0 records.`,
        tx,
        warrantId: w.id,
        subject: w.subject,
      }),
    );
    throw new ContractError('OutOfScope', `${errorLabel('OutOfScope')}: warrant #${w.id} covers ${w.from} to ${w.to} only. All 3 nodes refused.`, tx);
  }
  if (warrantExpired(w)) throw new ContractError('WarrantExpired', errorLabel('WarrantExpired'));
  return recordsFor(s, w.subject, from, to);
}

/** Holder exports their own statement. No warrant, no custodians; only they see the entry. */
export async function selfExport(holderId: string, from: string, to: string): Promise<{ records: StatementRecord[]; hash: string }> {
  const records = recordsFor(state, holderId, from, to);
  const hash = await statementHash(records);
  update((d) =>
    log(d, {
      at: now(),
      kind: 'self_export',
      visibility: 'subject',
      actor: nameOf(d, holderId),
      title: `You exported your statement · ${from} to ${to}`,
      detail: `Self-export · no warrant · ${records.length} records.`,
      subject: holderId,
    }),
  );
  return { records, hash };
}

// ---------------------------------------------------------------- requesters (authorities)

export interface ApplyInput {
  name: string;
  kind: RequesterKind;
  country: string;
  mandate: string;
  contactEmail: string;
  officers: { name: string; title: string }[];
}

export function applyAccreditation(input: ApplyInput): Requester {
  return update((d) => {
    const r: Requester = {
      id: uid('r'),
      ...input,
      status: 'applied',
      approvals: [],
      rejections: [],
      appliedAt: now(),
    };
    d.requesters.push(r);
    d.session.requesterId = r.id;
    return r;
  });
}

const KIND_SCOPE: Record<RequesterKind, string> = {
  tax: 'Tax requests only',
  regulator: 'AML / fraud only',
  court: 'Court orders',
};

export function scopeSummary(s: State, r: Requester): string {
  const rule = profileFor(s, r.country).rules[r.kind];
  return [
    KIND_SCOPE[r.kind],
    rule.maxWindowDays == null ? 'window set by each order' : `up to ${rule.maxWindowDays} days`,
    rule.maxEmbargoDays === 0 ? 'no embargo' : `embargo up to ${rule.maxEmbargoDays} days`,
    `accounts resident in ${countryName(r.country)}`,
  ].join(' · ');
}

/** The operator checks the applicant is a real authority and proposes it to the council. */
export function proposeRequester(requesterId: string) {
  update((d) => {
    const r = d.requesters.find((x) => x.id === requesterId);
    if (!r || r.status !== 'applied') return;
    r.status = 'proposed';
    log(d, {
      at: now(),
      kind: 'requester_proposed',
      visibility: 'public',
      actor: d.operator.name,
      title: `Proposed: ${r.name}`,
      detail: `${scopeSummary(d, r)}. Needs 2 of 3 custodians.`,
      tx: txHash(),
      requesterId: r.id,
    });
  });
}

export function declineApplication(requesterId: string) {
  update((d) => {
    const r = d.requesters.find((x) => x.id === requesterId);
    if (r && r.status === 'applied') r.status = 'rejected';
  });
}

export function voteRequester(custodianId: string, requesterId: string, vote: 'approve' | 'reject') {
  update((d) => {
    const r = d.requesters.find((x) => x.id === requesterId);
    const c = d.custodians.find((x) => x.id === custodianId);
    if (!r || !c || r.status !== 'proposed') return;
    if (r.approvals.includes(custodianId) || r.rejections.includes(custodianId)) return;
    (vote === 'approve' ? r.approvals : r.rejections).push(custodianId);
    const tx = txHash();
    const n = vote === 'approve' ? r.approvals.length : r.rejections.length;
    log(d, {
      at: now(),
      kind: 'requester_vote',
      visibility: 'public',
      actor: c.name,
      title: `Vote: ${vote} ${r.name}`,
      detail: `${n} of 3.`,
      tx,
      requesterId: r.id,
    });
    if (r.approvals.length >= THRESHOLD) {
      r.status = 'accredited';
      r.accreditedAt = now();
      r.tx = txHash();
      log(d, {
        at: r.accreditedAt,
        kind: 'requester_accredited',
        visibility: 'public',
        actor: 'Custodian council',
        title: `Accredited: ${r.name}`,
        detail: `${scopeSummary(d, r)}.`,
        tx: r.tx,
        requesterId: r.id,
      });
    } else if (r.rejections.length >= THRESHOLD) {
      r.status = 'rejected';
    }
  });
}

// ---------------------------------------------------------------- custodians

export const ROTATION_TIMELOCK_DAYS = 7;

/** Operator nominates a custodian (e.g. to replace one). The candidate must accept, then 2 of 3 approve. */
export function nominateCustodian(input: { name: string; description: string; country: string; independent: boolean; replaces: string }) {
  const independentAfter =
    state.custodians.filter((c) => c.status === 'active' && c.id !== input.replaces && c.independent).length + (input.independent ? 1 : 0);
  if (independentAfter < THRESHOLD)
    throw new ContractError('TooFewIndependent', 'Error(Contract, #21) TooFewIndependent: at least 2 of 3 custodians must be independent of the operator.');
  update((d) => {
    const replaced = d.custodians.find((c) => c.id === input.replaces);
    const c: Custodian = {
      id: uid('c'),
      name: input.name,
      description: input.description,
      independent: input.independent,
      country: input.country,
      share: replaced?.share ?? 0,
      status: 'candidate',
      nodeOnline: false,
      joinedAt: now(),
      accepted: false,
      approvals: [],
      replaces: input.replaces,
    };
    d.custodians.push(c);
    log(d, {
      at: now(),
      kind: 'custodian_candidate',
      visibility: 'public',
      actor: d.operator.name,
      title: `Custodian nominated: ${c.name}`,
      detail: `Would replace ${replaced?.name ?? 'a custodian'} (share #${c.share}). Needs the candidate's acceptance, 2 of 3 custodians and a ${ROTATION_TIMELOCK_DAYS}-day timelock.`,
      tx: txHash(),
    });
  });
}

export function acceptNomination(candidateId: string) {
  update((d) => {
    const c = d.custodians.find((x) => x.id === candidateId);
    if (c && c.status === 'candidate') {
      c.accepted = true;
      c.nodeOnline = true;
    }
  });
}

export function voteCustodian(custodianId: string, candidateId: string) {
  update((d) => {
    const c = d.custodians.find((x) => x.id === candidateId);
    const voter = d.custodians.find((x) => x.id === custodianId);
    if (!c || !voter || c.status !== 'candidate' || !c.accepted) return;
    c.approvals ??= [];
    if (c.approvals.includes(custodianId)) return;
    c.approvals.push(custodianId);
    if (c.approvals.length >= THRESHOLD && !c.activatesAt) c.activatesAt = addDays(now(), ROTATION_TIMELOCK_DAYS);
    log(d, {
      at: now(),
      kind: 'custodian_candidate',
      visibility: 'public',
      actor: voter.name,
      title: `Vote: approve custodian ${c.name}`,
      detail: c.activatesAt
        ? `${c.approvals.length} of 3. Shares are re-dealt on ${isoDay(new Date(c.activatesAt))} after the timelock.`
        : `${c.approvals.length} of 3.`,
      tx: txHash(),
    });
  });
}

// ---------------------------------------------------------------- operator

export function addDeny(account: string, reason: string) {
  update((d) => {
    if (d.deny.some((x) => x.account === account)) return;
    const name = d.accounts.find((a) => a.id === account)?.name ?? 'Unknown account';
    d.deny.push({ account, name, reason, addedAt: now() });
    log(d, {
      at: now(),
      kind: 'deny_added',
      visibility: 'public',
      actor: d.operator.name,
      title: `Deny list: ${account.slice(0, 4)}…${account.slice(-4)} added`,
      detail: `${reason}. Transfers to or from it now fail on-chain.`,
      tx: txHash(),
    });
  });
}

export function setNodeOnline(custodianId: string, online: boolean) {
  update((d) => {
    const c = d.custodians.find((x) => x.id === custodianId);
    if (c) c.nodeOnline = online;
  });
}

export function setSession(patch: Partial<State['session']>) {
  update((d) => {
    Object.assign(d.session, patch);
  });
}
