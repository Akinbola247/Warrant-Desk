use soroban_sdk::{contracterror, contracttype, Address, BytesN, Map, String, Symbol, Vec};

/// Seats on the custodian council. The auditor key is split 2-of-3.
pub const SEATS: u32 = 3;
pub const THRESHOLD: u32 = 2;

// ------------------------------------------------------------ custodians

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Phase {
    /// Seats are being filled and the key generated. No warrants yet.
    Forming = 0,
    /// The auditor key is live and warrants can be filed.
    Active = 1,
    /// Custodians are refreshing their key shares (same auditor key). Warrants
    /// keep working on the current shares meanwhile.
    Resharing = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Custodian {
    /// The custodian's own account. Signs votes.
    pub account: Address,
    /// The custodian's node. Posts key shares, attestations and refusals.
    pub node: Address,
    pub name: String,
    /// True when the custodian is independent of the operator.
    pub independent: bool,
    /// The custodian has accepted the seat with its own account.
    pub accepted: bool,
    /// Public key share `k_i·H` on Grumpkin, `be(x) || be(y)`.
    pub key_share: Option<BytesN<64>>,
}

// ------------------------------------------------------------ scope profiles

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RequesterKind {
    TaxAuthority = 0,
    FinancialRegulator = 1,
    Court = 2,
    LawEnforcement = 3,
}

/// What one kind of authority may ask for in countries using a profile.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Rule {
    /// Longest date range a single warrant may cover.
    pub max_window_days: u32,
    /// Longest the holder notice may be delayed. 0 = never sealed.
    pub max_embargo_days: u32,
    /// Days an approved warrant stays usable.
    pub expiry_days: u32,
}

// ------------------------------------------------------------ requesters

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum RequesterStatus {
    Active = 0,
    Suspended = 1,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RequesterApplication {
    pub name: String,
    pub kind: RequesterKind,
    /// ISO 3166-1 alpha-2 of the authority's jurisdiction.
    pub country: String,
    /// SHA-256 of the accreditation dossier held by the operator.
    pub dossier_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Requester {
    pub name: String,
    pub kind: RequesterKind,
    pub country: Symbol,
    pub dossier_hash: BytesN<32>,
    pub status: RequesterStatus,
    pub accredited_at: u64,
}

// ------------------------------------------------------------ governance

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Nomination {
    pub seat: u32,
    pub account: Address,
    pub node: Address,
    pub name: String,
    pub independent: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Action {
    /// Create or replace a scope profile. A kind left out may not file
    /// warrants in countries using the profile.
    SetProfile(Symbol, Map<RequesterKind, Rule>),
    /// Use a profile for a country (ISO alpha-2).
    AssignCountry(String, Symbol),
    AccreditRequester(Address, RequesterApplication),
    /// Replace the custodian in a seat. The nominee must accept.
    ReplaceCustodian(Nomination),
    /// Refresh every key share without changing the auditor key.
    RefreshShares,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum ProposalStatus {
    Open = 0,
    /// Approved; executable once the timelock has passed.
    Queued = 1,
    Executed = 2,
    Rejected = 3,
    Cancelled = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proposal {
    pub action: Action,
    pub proposer: Address,
    pub created_at: u64,
    pub approvals: Vec<u32>,
    pub rejections: Vec<u32>,
    /// Only meaningful for `ReplaceCustodian`.
    pub nominee_accepted: bool,
    pub executable_at: u64,
    pub status: ProposalStatus,
}

/// Timelocks, in seconds, between approval and execution.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Delays {
    pub scope_change: u64,
    pub accreditation: u64,
    pub custodian_change: u64,
}

// ------------------------------------------------------------ warrants

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Subject {
    /// The account is public from filing; the holder is notified at once.
    Named(Address),
    /// Only `sha256(xdr(ScVal::Address(subject)) || salt)` is public until
    /// the subject is revealed, at the latest when the embargo ends.
    Sealed(BytesN<32>),
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum WarrantStatus {
    /// Waiting for custodian review.
    Pending = 0,
    Approved = 1,
    Rejected = 2,
    Disclosed = 3,
    Withdrawn = 4,
    /// Approved but not disclosed before its expiry. Reported by views only.
    Expired = 5,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Attestation {
    /// SHA-256 of the canonical list of ledger events the disclosure covers.
    pub scope_hash: BytesN<32>,
    /// SHA-256 of the partial decryptions and proofs this node delivered.
    pub partials_hash: BytesN<32>,
    pub event_count: u32,
    pub at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Warrant {
    pub requester: Address,
    pub kind: RequesterKind,
    pub subject: Subject,
    /// Inclusive start and exclusive end of the covered period, unix seconds.
    pub from: u64,
    pub to: u64,
    /// 0 when not embargoed.
    pub embargo_until: u64,
    /// SHA-256 of the legal instrument (court order, notice, ...).
    pub doc_hash: BytesN<32>,
    /// The authority's own case reference.
    pub reference: String,
    /// X25519 public key, fresh per warrant, that custodian nodes encrypt
    /// their partial decryptions to. Only the filing authority can read them.
    pub delivery_key: BytesN<32>,
    pub filed_at: u64,
    pub expiry_days: u32,
    pub status: WarrantStatus,
    pub approvals: Vec<u32>,
    pub rejections: Vec<u32>,
    pub approved_at: u64,
    pub expires_at: u64,
    pub disclosed_at: u64,
    pub attestations: Map<u32, Attestation>,
    /// Set when a sealed subject is revealed.
    pub revealed: Option<Address>,
    /// Set when a revealed subject turned out to be outside the requester's
    /// jurisdiction.
    pub violation: bool,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum RefusalCode {
    // Refused by the registry at filing.
    RequesterNotAccredited = 1,
    RequesterSuspended = 2,
    /// No longer returned: an account never verified may be named by any
    /// accredited authority. Kept so that past refusals still decode.
    SubjectNotVerified = 3,
    OutsideJurisdiction = 4,
    KindNotPermitted = 5,
    WindowInvalid = 6,
    WindowTooLong = 7,
    EmbargoTooLong = 8,
    EmbargoNeedsSealedSubject = 9,
    SealedSubjectNeedsEmbargo = 10,
    NoDocument = 11,
    NetworkNotActive = 12,
    // Refused by a custodian node.
    RequestOutsideScope = 20,
    WarrantNotApproved = 21,
    WarrantExpired = 22,
    RequesterNotAuthenticated = 23,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Refusal {
    pub requester: Address,
    pub code: RefusalCode,
    /// The warrant concerned, when the refusal was by a node.
    pub warrant: Option<u64>,
    /// The refusing seat, when the refusal was by a node.
    pub seat: Option<u32>,
    pub note: String,
    pub at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Filing {
    Filed(u64),
    Refused(u64),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Policy,
    AuditorId,
    Delays,
    Phase,
    Epoch,
    GroupKey,
    Seat(u32),
    PendingShare(u32),
    Profile(Symbol),
    CountryProfile(Symbol),
    Requester(Address),
    Proposal(u64),
    ProposalCount,
    Warrant(u64),
    WarrantCount,
    Refusal(u64),
    RefusalCount,
    /// The registry this one continues, if it was carried over (see `carry_over`).
    Predecessor,
    /// When the council was carried over: authorities accredited later in the
    /// predecessor are not carried.
    CarriedAt,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RegistryError {
    InvalidSeat = 300,
    WrongPhase = 301,
    SeatNotAccepted = 302,
    InvalidPoint = 303,
    SharesInconsistent = 304,
    NotEnoughIndependent = 305,
    KeyFromCustodiansOnly = 306,
    NotCustodian = 307,
    NotProposer = 308,
    ProposalNotFound = 309,
    ProposalClosed = 310,
    AlreadyVoted = 311,
    TimelockActive = 312,
    InvalidCountry = 313,
    InvalidRule = 314,
    ProfileNotFound = 315,
    RequesterExists = 316,
    RequesterNotFound = 317,
    AccountAlreadySeated = 318,
    NotNominee = 319,
    WarrantNotFound = 320,
    WarrantClosed = 321,
    WarrantExpired = 322,
    NotSealed = 323,
    AlreadyRevealed = 324,
    CommitmentMismatch = 325,
    NotRequester = 326,
    WrongAction = 327,
    SharesChangeKey = 328,
    /// This registry already has custodians, or the registry to carry over is
    /// not active.
    CannotCarryOver = 329,
    /// The predecessor's shares do not make the predecessor's key.
    PredecessorKeyMismatch = 330,
    /// The registry was not carried over from another.
    NoPredecessor = 331,
}
