// Domain model for Warrant Desk.
// The demo backend (backend.ts) enforces these rules in the browser; the Stellar
// backend will enforce the same rules in Soroban contracts and custodian nodes.

export type CountryCode = string; // ISO 3166-1 alpha-2

export type RequesterKind = 'tax' | 'regulator' | 'court';

export interface RequesterRule {
  /** Longest date range one warrant may cover. null = whatever the court order states. */
  maxWindowDays: number | null;
  /** Longest embargo allowed. 0 = embargo not allowed. */
  maxEmbargoDays: number;
  /** Days a warrant stays usable after approval. */
  expiryDays: number;
}

/** Operator-configured rules for one jurisdiction. Templates, not legal advice. */
export interface JurisdictionProfile {
  id: string;
  name: string;
  /** Countries this profile covers. The baseline profile covers every other country. */
  countries: CountryCode[] | 'all-others';
  rules: Record<RequesterKind, RequesterRule>;
  kycLimits: { basicMonthlyUsd: number; fullMonthlyUsd: number | null };
}

export type KycTier = 'basic' | 'full';
export type ReviewStatus = 'pending_review' | 'approved' | 'rejected';

export interface KycChecks {
  document: 'pass' | 'fail';
  liveness?: 'pass' | 'fail';
  sanctions: 'clear' | 'possible_match';
  address?: 'pass' | 'missing';
  ubo?: 'pass' | 'missing';
}

/** One identity review: KYC for a person, KYB for a business. */
export interface ReviewCase {
  id: string;
  kind: 'kyc' | 'kyb';
  accountId: string;
  name: string;
  country: CountryCode;
  submittedAt: string;
  status: ReviewStatus;
  tier: KycTier;
  checks: KycChecks;
  /** Who decided: 'rules' for automatic approval of clean cases, or a reviewer name. */
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
  details: { label: string; value: string }[];
}

export interface Account {
  id: string; // Stellar G… address (demo)
  kind: 'person' | 'business';
  name: string;
  country: CountryCode;
  jurisdictionId: string;
  review: ReviewStatus;
  tier: KycTier;
  /** Bound to the operator's threshold auditor key, so warrants apply to it. */
  auditorBound: boolean;
  /** Confidential USDC balance (encrypted on-chain; plaintext only for its owner). */
  balance: number;
  /** Public USDC held before wrapping into confidential USDC. */
  publicBalance: number;
  createdAt: string;
  email?: string;
}

export interface Transfer {
  id: string;
  tx: string;
  from: string;
  to: string;
  amount: number;
  memo?: string;
  at: string;
  status: 'settled' | 'failed';
  error?: string;
  /**
   * transfer: confidential, amount encrypted.
   * wrap: public USDC → confidential USDC (amount visible on-chain).
   * unwrap: confidential → public USDC, e.g. to cash out at a local anchor (amount visible).
   */
  kind?: 'transfer' | 'wrap' | 'unwrap';
}

export interface PayrollLine {
  to: string;
  amount: number;
  status: 'settled' | 'failed';
  tx: string;
  error?: string;
}

export interface PayrollRun {
  id: string;
  businessId: string;
  at: string;
  label: string;
  lines: PayrollLine[];
}

export type RequesterStatus = 'applied' | 'proposed' | 'accredited' | 'rejected';

export interface Requester {
  id: string;
  name: string;
  kind: RequesterKind;
  /** An authority may only file warrants for accounts resident in this country. */
  country: CountryCode;
  mandate: string;
  contactEmail: string;
  officers: { name: string; title: string }[];
  status: RequesterStatus;
  approvals: string[]; // custodian ids
  rejections: string[];
  appliedAt: string;
  accreditedAt?: string;
  tx?: string;
}

export interface Custodian {
  id: string;
  name: string;
  description: string;
  independent: boolean;
  country: CountryCode;
  share: number;
  status: 'active' | 'candidate';
  nodeOnline: boolean;
  joinedAt: string;
  /** Rotation: candidate accepted with its own passkey. */
  accepted?: boolean;
  /** Rotation: council approvals (custodian ids). */
  approvals?: string[];
  /** Rotation: share is re-dealt after the timelock ends. */
  activatesAt?: string;
  replaces?: string;
}

/** One row of a disclosed statement. */
export interface StatementRecord {
  tx: string;
  at: string;
  direction: 'in' | 'out';
  counterparty: string;
  amount: number;
  memo?: string;
}

export interface Approval {
  custodianId: string;
  at: string;
  tx: string;
  note?: string;
}

export type WarrantStatus = 'pending' | 'disclosed' | 'rejected' | 'expired';

export interface Disclosure {
  at: string;
  tx: string;
  statementHash: string;
  records: number;
}

export interface Warrant {
  id: number;
  requesterId: string;
  subject: string;
  from: string; // ISO date, inclusive
  to: string; // ISO date, inclusive
  basis: string;
  reference: string;
  docHash: string;
  /** The legal-basis document. Sent to custodians off-chain; only docHash is on-chain. */
  docText?: string;
  embargoUntil?: string;
  filedAt: string;
  filedTx: string;
  status: WarrantStatus;
  approvals: Approval[];
  rejections: Approval[];
  expiresAt?: string;
  disclosure?: Disclosure;
}

export type LogKind =
  | 'warrant_filed'
  | 'warrant_approved'
  | 'warrant_rejected'
  | 'disclosure'
  | 'request_refused'
  | 'contract_rejected'
  | 'requester_applied'
  | 'requester_proposed'
  | 'requester_vote'
  | 'requester_accredited'
  | 'custodian_candidate'
  | 'deny_added'
  | 'self_export';

/** Everything that happens around access. Public entries form the transparency log. */
export interface LogEntry {
  id: string;
  at: string;
  kind: LogKind;
  /** public: on the transparency log. subject: only the account holder sees it. */
  visibility: 'public' | 'subject';
  actor: string;
  title: string;
  detail: string;
  tx?: string;
  warrantId?: number;
  subject?: string;
  requesterId?: string;
  /** Holder notices for embargoed warrants stay hidden until this time. */
  visibleFrom?: string;
}

export interface DenyEntry {
  account: string;
  name: string;
  reason: string;
  addedAt: string;
}

export interface Session {
  holderId: string;
  businessId: string;
  requesterId: string;
  custodianId: string;
}

export interface State {
  version: number;
  operator: { name: string; tagline: string };
  profiles: JurisdictionProfile[];
  accounts: Account[];
  transfers: Transfer[];
  reviews: ReviewCase[];
  requesters: Requester[];
  custodians: Custodian[];
  warrants: Warrant[];
  log: LogEntry[];
  deny: DenyEntry[];
  payrollRuns: PayrollRun[];
  session: Session;
  nextWarrantId: number;
}

/** Contract-style errors so the UI shows exactly what the chain would return. */
export class ContractError extends Error {
  constructor(
    public code: string,
    message: string,
    public tx?: string,
  ) {
    super(message);
  }
}
