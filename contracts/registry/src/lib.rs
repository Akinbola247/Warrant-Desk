//! # Warrant Desk registry
//!
//! The custodian council, the scope rules, accredited authorities and every
//! warrant, in one contract.
//!
//! ## The auditor key
//!
//! The confidential token encrypts every transfer amount to an auditor key.
//! This contract is the token's auditor registry, and it accepts only one key:
//! the one the three custodians generate together. Each custodian holds a
//! share `k_i` of the secret `k` on a degree-1 polynomial, and posts its public
//! share `K_i = k_i·H` (H is the generator every ECDH key in the token uses). Because the shares lie on a line, `K_i = K + i·A`, the
//! contract checks `K_3 − K_2 = K_2 − K_1` (with `A ≠ O`, so that no single
//! share is the whole key) and derives the auditor key itself as
//! `K = 2·K_1 − K_2`. Nobody, the operator included, can register any other
//! key. A share refresh after a custodian change must reproduce the same `K`.
//!
//! The secret `k` is never assembled. For one approved warrant, each node
//! returns `k_i·R` for the covered events only, with a proof of equality of
//! discrete logs against its posted `K_i`; any two combine to `k·R` for those
//! events and nothing else.
//!
//! ## Warrants
//!
//! An accredited authority files a warrant for one account and one date
//! range. The registry refuses, on-chain and in public, any warrant outside
//! the authority's jurisdiction or the scope rules of its country. Refusals are
//! returned, not thrown, so they stay in the log. Two of three custodians must
//! approve a warrant, and two nodes must attest the same disclosed scope
//! before it counts as disclosed.
//!
//! A sealed warrant hides its subject behind a commitment for the embargo the
//! rules allow. When the subject is revealed the registry checks the
//! jurisdiction again and records a violation publicly if it fails.
#![no_std]

mod events;
mod types;

#[cfg(test)]
mod test;

pub use types::*;

use events::*;
use soroban_sdk::{
    contract, contractclient, contractimpl, panic_with_error, symbol_short, xdr::ToXdr, Address, BytesN,
    Env, Map, String, Symbol, Vec,
};
use stellar_access::access_control::{self as access_control, AccessControl};
use stellar_confidential::auditor::{storage as auditor_storage, ConfidentialAuditor};
use stellar_contract_utils::crypto::grumpkin::Grumpkin;

/// Held by the operator's back office. May propose changes and suspend an
/// authority; may not vote.
pub const OPERATOR_ROLE: Symbol = symbol_short!("operator");
/// The profile used by every country without an assignment of its own.
pub const BASELINE: Symbol = symbol_short!("baseline");

const DAY: u64 = 86_400;
const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 120 * DAY_LEDGERS;

const MAX_WINDOW_DAYS: u32 = 3_660;
const MAX_EMBARGO_DAYS: u32 = 365;
const MAX_EXPIRY_DAYS: u32 = 365;

#[contractclient(name = "PolicyClient")]
pub trait PolicyView {
    fn country_of(e: Env, account: Address) -> Option<Symbol>;
}

/// What `carry_over` reads from the registry it continues.
#[contractclient(name = "PredecessorClient")]
pub trait PredecessorView {
    fn phase(e: Env) -> Phase;
    fn epoch(e: Env) -> u32;
    fn group_key(e: Env) -> Option<BytesN<64>>;
    fn auditor_id(e: Env) -> u32;
    fn delays(e: Env) -> Delays;
    fn custodian(e: Env, seat: u32) -> Option<Custodian>;
    fn profile(e: Env, name: Symbol) -> Option<Map<RequesterKind, Rule>>;
    fn requester(e: Env, account: Address) -> Option<Requester>;
}

// ------------------------------------------------------------ storage helpers

fn get<V: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(e: &Env, key: &DataKey) -> Option<V> {
    e.storage().persistent().get(key)
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(e: &Env, key: &DataKey, v: &V) {
    e.storage().persistent().set(key, v);
    e.storage().persistent().extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND);
}

fn next_id(e: &Env, key: &DataKey) -> u64 {
    let id: u64 = e.storage().instance().get(key).unwrap_or(0) + 1;
    e.storage().instance().set(key, &id);
    id
}

fn now(e: &Env) -> u64 {
    e.ledger().timestamp()
}

fn phase(e: &Env) -> Phase {
    e.storage().instance().get(&DataKey::Phase).unwrap()
}

fn require_phase(e: &Env, p: Phase) {
    if phase(e) != p {
        panic_with_error!(e, RegistryError::WrongPhase);
    }
}

fn parse_country(e: &Env, c: &String) -> Symbol {
    if c.len() != 2 {
        panic_with_error!(e, RegistryError::InvalidCountry);
    }
    let mut buf = [0u8; 2];
    c.copy_into_slice(&mut buf);
    if !buf.iter().all(|b| b.is_ascii_uppercase()) {
        panic_with_error!(e, RegistryError::InvalidCountry);
    }
    Symbol::new(e, core::str::from_utf8(&buf).unwrap())
}

// ------------------------------------------------------------ custodians

fn check_seat(e: &Env, seat: u32) {
    if seat == 0 || seat > SEATS {
        panic_with_error!(e, RegistryError::InvalidSeat);
    }
}

fn seat_of(e: &Env, seat: u32) -> Option<Custodian> {
    check_seat(e, seat);
    e.storage().instance().get(&DataKey::Seat(seat))
}

fn write_seat(e: &Env, seat: u32, c: &Custodian) {
    e.storage().instance().set(&DataKey::Seat(seat), c);
}

/// The accepted custodian in `seat`, authenticated by its own account.
fn custodian_auth(e: &Env, seat: u32) -> Custodian {
    let c = seat_of(e, seat).unwrap_or_else(|| panic_with_error!(e, RegistryError::NotCustodian));
    if !c.accepted {
        panic_with_error!(e, RegistryError::SeatNotAccepted);
    }
    c.account.require_auth();
    c
}

/// The accepted custodian in `seat`, authenticated by its node.
fn node_auth(e: &Env, seat: u32) -> Custodian {
    let c = seat_of(e, seat).unwrap_or_else(|| panic_with_error!(e, RegistryError::NotCustodian));
    if !c.accepted {
        panic_with_error!(e, RegistryError::SeatNotAccepted);
    }
    c.node.require_auth();
    c
}

fn seated_anywhere(e: &Env, account: &Address) -> Option<u32> {
    (1..=SEATS).find(|s| seat_of(e, *s).is_some_and(|c| c.account == *account || c.node == *account))
}

fn is_custodian_account(e: &Env, account: &Address) -> bool {
    (1..=SEATS).any(|s| seat_of(e, s).is_some_and(|c| c.accepted && c.account == *account))
}

fn require_valid_point(e: &Env, p: &BytesN<64>) {
    if !Grumpkin::is_canonical_point(p) || !Grumpkin::is_on_curve(e, p) || !Grumpkin::is_not_identity(p) {
        panic_with_error!(e, RegistryError::InvalidPoint);
    }
}

/// Checks that three public shares lie on one non-constant line and returns
/// its value at zero, the auditor key.
fn derive_group_key(e: &Env, s1: &BytesN<64>, s2: &BytesN<64>, s3: &BytesN<64>) -> BytesN<64> {
    let d1 = Grumpkin::sub(e, s2, s1);
    let d2 = Grumpkin::sub(e, s3, s2);
    if d1 != d2 || Grumpkin::is_identity(&d1) {
        panic_with_error!(e, RegistryError::SharesInconsistent);
    }
    let k = Grumpkin::sub(e, s1, &d1);
    if Grumpkin::is_identity(&k) {
        panic_with_error!(e, RegistryError::InvalidPoint);
    }
    k
}

// ------------------------------------------------------------ profiles

fn validate_rules(e: &Env, rules: &Map<RequesterKind, Rule>) {
    for (_, r) in rules.iter() {
        let ok = (1..=MAX_WINDOW_DAYS).contains(&r.max_window_days)
            && r.max_embargo_days <= MAX_EMBARGO_DAYS
            && (1..=MAX_EXPIRY_DAYS).contains(&r.expiry_days);
        if !ok {
            panic_with_error!(e, RegistryError::InvalidRule);
        }
    }
}

fn write_profile(e: &Env, name: &Symbol, rules: &Map<RequesterKind, Rule>) {
    validate_rules(e, rules);
    put(e, &DataKey::Profile(name.clone()), rules);
    ProfileSet { name: name.clone(), rules: rules.clone() }.publish(e);
}

fn profile_name_for(e: &Env, country: &Symbol) -> Symbol {
    get(e, &DataKey::CountryProfile(country.clone())).unwrap_or(BASELINE)
}

fn rules_for(e: &Env, country: &Symbol) -> Map<RequesterKind, Rule> {
    let name = profile_name_for(e, country);
    get(e, &DataKey::Profile(name)).unwrap_or_else(|| panic_with_error!(e, RegistryError::ProfileNotFound))
}

// ------------------------------------------------------------ proposals

fn load_proposal(e: &Env, id: u64) -> Proposal {
    get(e, &DataKey::Proposal(id)).unwrap_or_else(|| panic_with_error!(e, RegistryError::ProposalNotFound))
}

fn delay_for(e: &Env, action: &Action) -> u64 {
    let d: Delays = e.storage().instance().get(&DataKey::Delays).unwrap();
    match action {
        Action::SetProfile(..) | Action::AssignCountry(..) => d.scope_change,
        Action::AccreditRequester(..) => d.accreditation,
        Action::ReplaceCustodian(..) | Action::RefreshShares => d.custodian_change,
    }
}

fn check_action(e: &Env, action: &Action) {
    match action {
        Action::SetProfile(_, rules) => validate_rules(e, rules),
        Action::AssignCountry(country, _) => {
            parse_country(e, country);
        }
        Action::AccreditRequester(requester, app) => {
            parse_country(e, &app.country);
            if get::<Requester>(e, &DataKey::Requester(requester.clone()))
                .is_some_and(|r| r.status == RequesterStatus::Active)
            {
                panic_with_error!(e, RegistryError::RequesterExists);
            }
        }
        Action::ReplaceCustodian(n) => {
            check_seat(e, n.seat);
            require_phase(e, Phase::Active);
            if seated_anywhere(e, &n.account).is_some() || seated_anywhere(e, &n.node).is_some() {
                panic_with_error!(e, RegistryError::AccountAlreadySeated);
            }
        }
        Action::RefreshShares => require_phase(e, Phase::Active),
    }
}

fn queue_if_ready(e: &Env, id: u64, p: &mut Proposal) {
    if p.status != ProposalStatus::Open || p.approvals.len() < THRESHOLD {
        return;
    }
    if matches!(p.action, Action::ReplaceCustodian(_)) && !p.nominee_accepted {
        return;
    }
    p.status = ProposalStatus::Queued;
    p.executable_at = now(e) + delay_for(e, &p.action);
    ProposalQueued { id, executable_at: p.executable_at }.publish(e);
}

fn apply(e: &Env, action: &Action) {
    match action {
        Action::SetProfile(name, rules) => write_profile(e, name, rules),
        Action::AssignCountry(country, profile) => {
            let country = parse_country(e, country);
            if get::<Map<RequesterKind, Rule>>(e, &DataKey::Profile(profile.clone())).is_none() {
                panic_with_error!(e, RegistryError::ProfileNotFound);
            }
            put(e, &DataKey::CountryProfile(country.clone()), profile);
            CountryAssigned { country, profile: profile.clone() }.publish(e);
        }
        Action::AccreditRequester(requester, app) => {
            check_action(e, action);
            let r = Requester {
                name: app.name.clone(),
                kind: app.kind,
                country: parse_country(e, &app.country),
                dossier_hash: app.dossier_hash.clone(),
                status: RequesterStatus::Active,
                accredited_at: now(e),
            };
            put(e, &DataKey::Requester(requester.clone()), &r);
            RequesterAccredited { requester: requester.clone(), name: r.name, kind: r.kind, country: r.country }
                .publish(e);
        }
        Action::ReplaceCustodian(n) => {
            check_action(e, action);
            let c = Custodian {
                account: n.account.clone(),
                node: n.node.clone(),
                name: n.name.clone(),
                independent: n.independent,
                accepted: true,
                key_share: None,
            };
            write_seat(e, n.seat, &c);
            CustodianSeated {
                seat: n.seat,
                account: c.account,
                node: c.node,
                name: c.name,
                independent: c.independent,
            }
            .publish(e);
            start_resharing(e);
        }
        Action::RefreshShares => {
            require_phase(e, Phase::Active);
            start_resharing(e);
        }
    }
}

fn start_resharing(e: &Env) {
    for s in 1..=SEATS {
        e.storage().instance().remove(&DataKey::PendingShare(s));
    }
    e.storage().instance().set(&DataKey::Phase, &Phase::Resharing);
    let epoch: u32 = e.storage().instance().get(&DataKey::Epoch).unwrap();
    ResharingStarted { epoch: epoch + 1 }.publish(e);
}

// ------------------------------------------------------------ warrants

fn load_warrant(e: &Env, id: u64) -> Warrant {
    get(e, &DataKey::Warrant(id)).unwrap_or_else(|| panic_with_error!(e, RegistryError::WarrantNotFound))
}

fn is_expired(e: &Env, w: &Warrant) -> bool {
    w.status == WarrantStatus::Approved && now(e) >= w.expires_at
}

fn record_refusal(e: &Env, r: &Refusal) -> u64 {
    let id = next_id(e, &DataKey::RefusalCount);
    put(e, &DataKey::Refusal(id), r);
    id
}

#[contract]
pub struct WarrantRegistry;

#[contractimpl]
impl WarrantRegistry {
    /// `baseline` is the scope profile for every country without its own.
    pub fn __constructor(
        e: &Env,
        admin: Address,
        operator: Address,
        policy: Address,
        auditor_id: u32,
        delays: Delays,
        baseline: Map<RequesterKind, Rule>,
    ) {
        access_control::set_admin(e, &admin);
        access_control::grant_role_no_auth(e, &operator, &OPERATOR_ROLE, &admin);
        let i = e.storage().instance();
        i.set(&DataKey::Policy, &policy);
        i.set(&DataKey::AuditorId, &auditor_id);
        i.set(&DataKey::Delays, &delays);
        i.set(&DataKey::Phase, &Phase::Forming);
        i.set(&DataKey::Epoch, &0u32);
        write_profile(e, &BASELINE, &baseline);
    }

    // -------------------------------------------------------- formation

    /// Fills a seat while the council is forming, and the seat is live at once.
    /// Seating anyone discards key shares posted so far: the key must be
    /// generated by the final council.
    pub fn seat_custodian(e: &Env, seat: u32, account: Address, node: Address, name: String, independent: bool) {
        access_control::enforce_admin_auth(e);
        require_phase(e, Phase::Forming);
        check_seat(e, seat);
        for addr in [&account, &node] {
            if seated_anywhere(e, addr).is_some_and(|s| s != seat) {
                panic_with_error!(e, RegistryError::AccountAlreadySeated);
            }
        }
        let c = Custodian {
            account: account.clone(),
            node: node.clone(),
            name: name.clone(),
            independent,
            accepted: true,
            key_share: None,
        };
        write_seat(e, seat, &c);
        for s in 1..=SEATS {
            if let Some(mut other) = seat_of(e, s) {
                other.key_share = None;
                write_seat(e, s, &other);
            }
        }
        CustodianSeated { seat, account: account.clone(), node, name, independent }.publish(e);
        SeatAccepted { seat, account }.publish(e);
    }

    /// Continues the council of an earlier registry: the same three seats, the
    /// same key shares and so the same auditor key, the same timelocks and the
    /// same baseline scope rules. A new version of this contract cannot be
    /// installed over an old one, so a deployment moves to a new registry this
    /// way while the token keeps encrypting to the key it already uses.
    ///
    /// The admin chooses `predecessor`, but copies nothing by hand: every value
    /// is read from it, and the registry refuses unless the copied shares make
    /// exactly the predecessor's key. Only a registry with no custodians yet
    /// can be carried over, and only from one that is active.
    pub fn carry_over(e: &Env, predecessor: Address) {
        access_control::enforce_admin_auth(e);
        require_phase(e, Phase::Forming);
        let i = e.storage().instance();
        if i.has(&DataKey::Predecessor) || (1..=SEATS).any(|s| seat_of(e, s).is_some()) {
            panic_with_error!(e, RegistryError::CannotCarryOver);
        }
        let pred = PredecessorClient::new(e, &predecessor);
        let auditor_id: u32 = i.get(&DataKey::AuditorId).unwrap();
        if pred.phase() != Phase::Active || pred.auditor_id() != auditor_id {
            panic_with_error!(e, RegistryError::CannotCarryOver);
        }
        let epoch = pred.epoch();
        let mut shares = Vec::new(e);
        let mut independent = 0u32;
        let mut seats = Vec::new(e);
        for s in 1..=SEATS {
            let c = pred.custodian(&s).unwrap_or_else(|| panic_with_error!(e, RegistryError::CannotCarryOver));
            let share = match (&c.key_share, c.accepted) {
                (Some(k), true) => k.clone(),
                _ => panic_with_error!(e, RegistryError::CannotCarryOver),
            };
            require_valid_point(e, &share);
            independent += c.independent as u32;
            shares.push_back(share);
            seats.push_back(c);
        }
        if independent < THRESHOLD {
            panic_with_error!(e, RegistryError::NotEnoughIndependent);
        }
        let key = derive_group_key(e, &shares.get_unchecked(0), &shares.get_unchecked(1), &shares.get_unchecked(2));
        if pred.group_key() != Some(key.clone()) {
            panic_with_error!(e, RegistryError::PredecessorKeyMismatch);
        }

        i.set(&DataKey::Delays, &pred.delays());
        if let Some(rules) = pred.profile(&BASELINE) {
            write_profile(e, &BASELINE, &rules);
        }
        for (n, c) in seats.iter().enumerate() {
            let seat = n as u32 + 1;
            write_seat(e, seat, &c);
            SeatCarriedOver {
                seat,
                account: c.account,
                node: c.node,
                name: c.name,
                independent: c.independent,
                epoch,
                share: shares.get_unchecked(n as u32),
            }
            .publish(e);
        }
        auditor_storage::register_key(e, auditor_id, &key);
        i.set(&DataKey::GroupKey, &key);
        i.set(&DataKey::Epoch, &epoch);
        i.set(&DataKey::Phase, &Phase::Active);
        i.set(&DataKey::Predecessor, &predecessor);
        i.set(&DataKey::CarriedAt, &now(e));
        CouncilCarriedOver { predecessor, epoch, auditor_id, group_key: key }.publish(e);
    }

    /// Copies one authority's accreditation from the predecessor, as granted
    /// there. Anyone may call it: it copies, and decides nothing. Only an
    /// authority that was active when the council was carried over qualifies.
    pub fn carry_over_requester(e: &Env, requester: Address) {
        let i = e.storage().instance();
        let predecessor: Address =
            i.get(&DataKey::Predecessor).unwrap_or_else(|| panic_with_error!(e, RegistryError::NoPredecessor));
        let carried_at: u64 = i.get(&DataKey::CarriedAt).unwrap();
        let key = DataKey::Requester(requester.clone());
        if get::<Requester>(e, &key).is_some() {
            panic_with_error!(e, RegistryError::RequesterExists);
        }
        let r = PredecessorClient::new(e, &predecessor)
            .requester(&requester)
            .filter(|r| r.status == RequesterStatus::Active && r.accredited_at <= carried_at)
            .unwrap_or_else(|| panic_with_error!(e, RegistryError::RequesterNotFound));
        put(e, &key, &r);
        RequesterCarriedOver {
            requester,
            name: r.name,
            kind: r.kind,
            country: r.country,
            accredited_at: r.accredited_at,
            predecessor,
        }
        .publish(e);
    }

    /// The registry this one continues, if it was carried over.
    pub fn predecessor(e: &Env) -> Option<Address> {
        e.storage().instance().get(&DataKey::Predecessor)
    }

    /// The custodian takes the seat with its own account.
    pub fn accept_seat(e: &Env, seat: u32) {
        require_phase(e, Phase::Forming);
        let mut c = seat_of(e, seat).unwrap_or_else(|| panic_with_error!(e, RegistryError::NotCustodian));
        c.account.require_auth();
        c.accepted = true;
        write_seat(e, seat, &c);
        SeatAccepted { seat, account: c.account }.publish(e);
    }

    /// A node publishes its public key share after key generation. The share
    /// that completes the set activates the network (while forming) or
    /// finishes a refresh (while resharing).
    pub fn post_key_share(e: &Env, seat: u32, share: BytesN<64>) {
        let mut c = node_auth(e, seat);
        require_valid_point(e, &share);
        let epoch: u32 = e.storage().instance().get(&DataKey::Epoch).unwrap();
        match phase(e) {
            Phase::Forming => {
                c.key_share = Some(share.clone());
                write_seat(e, seat, &c);
                KeySharePosted { seat, epoch, share }.publish(e);
                Self::try_activate(e);
            }
            Phase::Resharing => {
                e.storage().instance().set(&DataKey::PendingShare(seat), &share);
                KeySharePosted { seat, epoch: epoch + 1, share }.publish(e);
                Self::try_finish_resharing(e, epoch);
            }
            Phase::Active => panic_with_error!(e, RegistryError::WrongPhase),
        }
    }

    fn try_activate(e: &Env) {
        let mut shares = Vec::new(e);
        let mut independent = 0u32;
        for s in 1..=SEATS {
            match seat_of(e, s) {
                Some(Custodian { accepted: true, key_share: Some(k), independent: ind, .. }) => {
                    shares.push_back(k);
                    independent += ind as u32;
                }
                _ => return,
            }
        }
        if independent < THRESHOLD {
            panic_with_error!(e, RegistryError::NotEnoughIndependent);
        }
        let key = derive_group_key(e, &shares.get_unchecked(0), &shares.get_unchecked(1), &shares.get_unchecked(2));
        let auditor_id: u32 = e.storage().instance().get(&DataKey::AuditorId).unwrap();
        auditor_storage::register_key(e, auditor_id, &key);
        let i = e.storage().instance();
        i.set(&DataKey::GroupKey, &key);
        i.set(&DataKey::Phase, &Phase::Active);
        i.set(&DataKey::Epoch, &1u32);
        NetworkActivated { auditor_id, group_key: key }.publish(e);
    }

    fn try_finish_resharing(e: &Env, epoch: u32) {
        let mut shares = Vec::new(e);
        for s in 1..=SEATS {
            match e.storage().instance().get::<_, BytesN<64>>(&DataKey::PendingShare(s)) {
                Some(k) => shares.push_back(k),
                None => return,
            }
        }
        let key = derive_group_key(e, &shares.get_unchecked(0), &shares.get_unchecked(1), &shares.get_unchecked(2));
        let current: BytesN<64> = e.storage().instance().get(&DataKey::GroupKey).unwrap();
        if key != current {
            panic_with_error!(e, RegistryError::SharesChangeKey);
        }
        for s in 1..=SEATS {
            let mut c = seat_of(e, s).unwrap();
            c.key_share = Some(shares.get_unchecked(s - 1));
            write_seat(e, s, &c);
            e.storage().instance().remove(&DataKey::PendingShare(s));
        }
        let i = e.storage().instance();
        i.set(&DataKey::Epoch, &(epoch + 1));
        i.set(&DataKey::Phase, &Phase::Active);
        SharesRefreshed { epoch: epoch + 1 }.publish(e);
    }

    // -------------------------------------------------------- governance

    /// The operator or a custodian proposes a change. Two custodians must
    /// approve it, and it takes effect after its timelock.
    pub fn propose(e: &Env, proposer: Address, action: Action) -> u64 {
        proposer.require_auth();
        if phase(e) == Phase::Forming {
            panic_with_error!(e, RegistryError::WrongPhase);
        }
        let allowed = access_control::has_role(e, &proposer, &OPERATOR_ROLE).is_some()
            || is_custodian_account(e, &proposer);
        if !allowed {
            panic_with_error!(e, RegistryError::NotProposer);
        }
        check_action(e, &action);
        let id = next_id(e, &DataKey::ProposalCount);
        let p = Proposal {
            action: action.clone(),
            proposer: proposer.clone(),
            created_at: now(e),
            approvals: Vec::new(e),
            rejections: Vec::new(e),
            nominee_accepted: false,
            executable_at: 0,
            status: ProposalStatus::Open,
        };
        put(e, &DataKey::Proposal(id), &p);
        ProposalCreated { id, proposer, action }.publish(e);
        id
    }

    pub fn vote(e: &Env, id: u64, seat: u32, approve: bool, note: String) {
        custodian_auth(e, seat);
        let mut p = load_proposal(e, id);
        if p.status != ProposalStatus::Open {
            panic_with_error!(e, RegistryError::ProposalClosed);
        }
        if p.approvals.contains(seat) || p.rejections.contains(seat) {
            panic_with_error!(e, RegistryError::AlreadyVoted);
        }
        if approve {
            p.approvals.push_back(seat);
        } else {
            p.rejections.push_back(seat);
        }
        ProposalVoted { id, seat, approve, note }.publish(e);
        if p.rejections.len() >= THRESHOLD {
            p.status = ProposalStatus::Rejected;
            ProposalRejected { id }.publish(e);
        } else {
            queue_if_ready(e, id, &mut p);
        }
        put(e, &DataKey::Proposal(id), &p);
    }

    /// The nominee of a custodian replacement accepts with its own account.
    pub fn accept_nomination(e: &Env, id: u64) {
        let mut p = load_proposal(e, id);
        let Action::ReplaceCustodian(n) = &p.action else {
            panic_with_error!(e, RegistryError::WrongAction);
        };
        if p.status != ProposalStatus::Open {
            panic_with_error!(e, RegistryError::ProposalClosed);
        }
        n.account.require_auth();
        let account = n.account.clone();
        p.nominee_accepted = true;
        NominationAccepted { id, account }.publish(e);
        queue_if_ready(e, id, &mut p);
        put(e, &DataKey::Proposal(id), &p);
    }

    /// Anyone may execute a queued proposal once its timelock has passed.
    pub fn execute(e: &Env, id: u64) {
        let mut p = load_proposal(e, id);
        if p.status != ProposalStatus::Queued {
            panic_with_error!(e, RegistryError::ProposalClosed);
        }
        if now(e) < p.executable_at {
            panic_with_error!(e, RegistryError::TimelockActive);
        }
        apply(e, &p.action);
        p.status = ProposalStatus::Executed;
        put(e, &DataKey::Proposal(id), &p);
        ProposalExecuted { id }.publish(e);
    }

    pub fn cancel(e: &Env, id: u64) {
        let mut p = load_proposal(e, id);
        p.proposer.require_auth();
        if !matches!(p.status, ProposalStatus::Open | ProposalStatus::Queued) {
            panic_with_error!(e, RegistryError::ProposalClosed);
        }
        p.status = ProposalStatus::Cancelled;
        put(e, &DataKey::Proposal(id), &p);
        ProposalCancelled { id }.publish(e);
    }

    /// The operator or any one custodian suspends an authority at once.
    /// Reinstating it takes a new accreditation.
    pub fn suspend_requester(e: &Env, requester: Address, by: Address, reason: String) {
        by.require_auth();
        let allowed =
            access_control::has_role(e, &by, &OPERATOR_ROLE).is_some() || is_custodian_account(e, &by);
        if !allowed {
            panic_with_error!(e, RegistryError::NotProposer);
        }
        let key = DataKey::Requester(requester.clone());
        let mut r: Requester =
            get(e, &key).unwrap_or_else(|| panic_with_error!(e, RegistryError::RequesterNotFound));
        r.status = RequesterStatus::Suspended;
        put(e, &key, &r);
        RequesterSuspended { requester, by, reason }.publish(e);
    }

    // -------------------------------------------------------- warrants

    /// Files a warrant, or records why it is refused. A refusal is a normal
    /// return, so that it stays on the public log.
    ///
    /// `from`/`to` bound the covered period in unix seconds (`to` exclusive,
    /// not in the future). A `Sealed` subject needs `embargo_days > 0`; a
    /// `Named` subject must have none. `delivery_key` is the authority's
    /// X25519 key for this warrant's disclosure.
    pub fn file_warrant(
        e: &Env,
        requester: Address,
        subject: Subject,
        from: u64,
        to: u64,
        embargo_days: u32,
        doc_hash: BytesN<32>,
        reference: String,
        delivery_key: BytesN<32>,
    ) -> Filing {
        requester.require_auth();
        match Self::check_filing(e, &requester, &subject, from, to, embargo_days, &doc_hash) {
            Err(code) => {
                let id = record_refusal(
                    e,
                    &Refusal {
                        requester: requester.clone(),
                        code,
                        warrant: None,
                        seat: None,
                        note: reference,
                        at: now(e),
                    },
                );
                WarrantRefused { refusal_id: id, requester, code, subject, from, to }.publish(e);
                Filing::Refused(id)
            }
            Ok((r, rule)) => {
                let id = next_id(e, &DataKey::WarrantCount);
                let embargo_until = if embargo_days > 0 { now(e) + embargo_days as u64 * DAY } else { 0 };
                let w = Warrant {
                    requester: requester.clone(),
                    kind: r.kind,
                    subject: subject.clone(),
                    from,
                    to,
                    embargo_until,
                    doc_hash: doc_hash.clone(),
                    reference: reference.clone(),
                    delivery_key: delivery_key.clone(),
                    filed_at: now(e),
                    expiry_days: rule.expiry_days,
                    status: WarrantStatus::Pending,
                    approvals: Vec::new(e),
                    rejections: Vec::new(e),
                    approved_at: 0,
                    expires_at: 0,
                    disclosed_at: 0,
                    attestations: Map::new(e),
                    revealed: None,
                    violation: false,
                };
                put(e, &DataKey::Warrant(id), &w);
                WarrantFiled { id, subject, requester, kind: r.kind, from, to, embargo_until, doc_hash, reference, delivery_key }
                    .publish(e);
                Filing::Filed(id)
            }
        }
    }

    fn check_filing(
        e: &Env,
        requester: &Address,
        subject: &Subject,
        from: u64,
        to: u64,
        embargo_days: u32,
        doc_hash: &BytesN<32>,
    ) -> Result<(Requester, Rule), RefusalCode> {
        if phase(e) == Phase::Forming {
            return Err(RefusalCode::NetworkNotActive);
        }
        let r: Requester =
            get(e, &DataKey::Requester(requester.clone())).ok_or(RefusalCode::RequesterNotAccredited)?;
        if r.status != RequesterStatus::Active {
            return Err(RefusalCode::RequesterSuspended);
        }
        if doc_hash.to_array() == [0u8; 32] {
            return Err(RefusalCode::NoDocument);
        }
        if from >= to || to > now(e) {
            return Err(RefusalCode::WindowInvalid);
        }
        let rule = rules_for(e, &r.country).get(r.kind).ok_or(RefusalCode::KindNotPermitted)?;
        if to - from > rule.max_window_days as u64 * DAY {
            return Err(RefusalCode::WindowTooLong);
        }
        match subject {
            Subject::Named(account) => {
                if embargo_days > 0 {
                    return Err(RefusalCode::EmbargoNeedsSealedSubject);
                }
                // A verified account belongs to its country's authorities. An
                // account never verified has no country on record, so any
                // accredited authority may file; two custodians still decide.
                if let Some(country) = Self::policy(e).country_of(account) {
                    if country != r.country {
                        return Err(RefusalCode::OutsideJurisdiction);
                    }
                }
            }
            Subject::Sealed(_) => {
                if embargo_days == 0 {
                    return Err(RefusalCode::SealedSubjectNeedsEmbargo);
                }
                if embargo_days > rule.max_embargo_days {
                    return Err(RefusalCode::EmbargoTooLong);
                }
            }
        }
        Ok((r, rule))
    }

    /// A custodian's review. Two approvals start the warrant's expiry clock;
    /// two rejections close it.
    pub fn vote_warrant(e: &Env, id: u64, seat: u32, approve: bool, note: String) {
        custodian_auth(e, seat);
        let mut w = load_warrant(e, id);
        if w.status != WarrantStatus::Pending {
            panic_with_error!(e, RegistryError::WarrantClosed);
        }
        if w.approvals.contains(seat) || w.rejections.contains(seat) {
            panic_with_error!(e, RegistryError::AlreadyVoted);
        }
        if approve {
            w.approvals.push_back(seat);
        } else {
            w.rejections.push_back(seat);
        }
        WarrantVoted { id, seat, approve, note }.publish(e);
        if w.approvals.len() >= THRESHOLD {
            w.status = WarrantStatus::Approved;
            w.approved_at = now(e);
            w.expires_at = now(e) + w.expiry_days as u64 * DAY;
            WarrantApproved { id, expires_at: w.expires_at }.publish(e);
        } else if w.rejections.len() >= THRESHOLD {
            w.status = WarrantStatus::Rejected;
            WarrantRejected { id }.publish(e);
        }
        put(e, &DataKey::Warrant(id), &w);
    }

    pub fn withdraw_warrant(e: &Env, id: u64) {
        let mut w = load_warrant(e, id);
        w.requester.require_auth();
        if !matches!(w.status, WarrantStatus::Pending | WarrantStatus::Approved) || is_expired(e, &w) {
            panic_with_error!(e, RegistryError::WarrantClosed);
        }
        w.status = WarrantStatus::Withdrawn;
        put(e, &DataKey::Warrant(id), &w);
        WarrantWithdrawn { id }.publish(e);
    }

    /// A node records what it disclosed for an approved warrant. When two
    /// nodes attest the same scope, the warrant is disclosed.
    pub fn attest_disclosure(
        e: &Env,
        id: u64,
        seat: u32,
        scope_hash: BytesN<32>,
        partials_hash: BytesN<32>,
        event_count: u32,
    ) {
        let c = node_auth(e, seat);
        if c.key_share.is_none() {
            panic_with_error!(e, RegistryError::SeatNotAccepted);
        }
        let mut w = load_warrant(e, id);
        if w.status != WarrantStatus::Approved {
            panic_with_error!(e, RegistryError::WarrantClosed);
        }
        if is_expired(e, &w) {
            panic_with_error!(e, RegistryError::WarrantExpired);
        }
        let r: Requester = get(e, &DataKey::Requester(w.requester.clone())).unwrap();
        if r.status != RequesterStatus::Active {
            panic_with_error!(e, RegistryError::WarrantClosed);
        }
        if w.attestations.contains_key(seat) {
            panic_with_error!(e, RegistryError::AlreadyVoted);
        }
        let matched = w.attestations.values().iter().any(|a| a.scope_hash == scope_hash);
        w.attestations.set(
            seat,
            Attestation { scope_hash: scope_hash.clone(), partials_hash: partials_hash.clone(), event_count, at: now(e) },
        );
        DisclosureAttested { id, seat, scope_hash: scope_hash.clone(), partials_hash, event_count }.publish(e);
        if matched {
            w.status = WarrantStatus::Disclosed;
            w.disclosed_at = now(e);
            WarrantDisclosed { id, scope_hash, event_count }.publish(e);
        }
        put(e, &DataKey::Warrant(id), &w);
    }

    /// Reveals the subject of a sealed warrant. Anyone holding the opening may
    /// call it; it is due when the embargo ends. The jurisdiction is checked
    /// here, and a mismatch is recorded against the warrant in public. An
    /// account that was never verified has no country and cannot mismatch.
    pub fn reveal_subject(e: &Env, id: u64, subject: Address, salt: BytesN<32>) {
        let mut w = load_warrant(e, id);
        let Subject::Sealed(commitment) = &w.subject else {
            panic_with_error!(e, RegistryError::NotSealed);
        };
        if w.revealed.is_some() {
            panic_with_error!(e, RegistryError::AlreadyRevealed);
        }
        let mut preimage = subject.clone().to_xdr(e);
        preimage.append(&salt.clone().into());
        let digest: BytesN<32> = e.crypto().sha256(&preimage).into();
        if digest != *commitment {
            panic_with_error!(e, RegistryError::CommitmentMismatch);
        }
        let r: Requester = get(e, &DataKey::Requester(w.requester.clone())).unwrap();
        let subject_country = Self::policy(e).country_of(&subject);
        // Unverified accounts have no country, so they are outside nobody's
        // jurisdiction, as at filing.
        if subject_country.as_ref().is_some_and(|c| *c != r.country) {
            w.violation = true;
            JurisdictionViolation { id, subject: subject.clone(), requester_country: r.country, subject_country }
                .publish(e);
        }
        w.revealed = Some(subject.clone());
        put(e, &DataKey::Warrant(id), &w);
        SubjectRevealed { id, subject }.publish(e);
    }

    /// A node records a request it refused, e.g. one outside the warrant's
    /// scope.
    pub fn log_refusal(e: &Env, seat: u32, warrant: u64, code: RefusalCode, note: String) -> u64 {
        node_auth(e, seat);
        let w = load_warrant(e, warrant);
        let id = record_refusal(
            e,
            &Refusal {
                requester: w.requester.clone(),
                code,
                warrant: Some(warrant),
                seat: Some(seat),
                note: note.clone(),
                at: now(e),
            },
        );
        NodeRefusal { refusal_id: id, requester: w.requester, seat, warrant, code, note }.publish(e);
        id
    }

    // -------------------------------------------------------- views

    pub fn phase(e: &Env) -> Phase {
        phase(e)
    }

    pub fn epoch(e: &Env) -> u32 {
        e.storage().instance().get(&DataKey::Epoch).unwrap()
    }

    pub fn group_key(e: &Env) -> Option<BytesN<64>> {
        e.storage().instance().get(&DataKey::GroupKey)
    }

    pub fn auditor_id(e: &Env) -> u32 {
        e.storage().instance().get(&DataKey::AuditorId).unwrap()
    }

    pub fn delays(e: &Env) -> Delays {
        e.storage().instance().get(&DataKey::Delays).unwrap()
    }

    pub fn custodian(e: &Env, seat: u32) -> Option<Custodian> {
        seat_of(e, seat)
    }

    pub fn pending_share(e: &Env, seat: u32) -> Option<BytesN<64>> {
        check_seat(e, seat);
        e.storage().instance().get(&DataKey::PendingShare(seat))
    }

    pub fn profile(e: &Env, name: Symbol) -> Option<Map<RequesterKind, Rule>> {
        get(e, &DataKey::Profile(name))
    }

    pub fn profile_for(e: &Env, country: String) -> Symbol {
        profile_name_for(e, &parse_country(e, &country))
    }

    pub fn requester(e: &Env, account: Address) -> Option<Requester> {
        get(e, &DataKey::Requester(account))
    }

    pub fn proposal(e: &Env, id: u64) -> Proposal {
        load_proposal(e, id)
    }

    pub fn proposal_count(e: &Env) -> u64 {
        e.storage().instance().get(&DataKey::ProposalCount).unwrap_or(0)
    }

    /// The warrant, with `Expired` reported once an approved warrant lapses.
    pub fn warrant(e: &Env, id: u64) -> Warrant {
        let mut w = load_warrant(e, id);
        if is_expired(e, &w) {
            w.status = WarrantStatus::Expired;
        }
        w
    }

    pub fn warrant_count(e: &Env) -> u64 {
        e.storage().instance().get(&DataKey::WarrantCount).unwrap_or(0)
    }

    pub fn refusal(e: &Env, id: u64) -> Option<Refusal> {
        get(e, &DataKey::Refusal(id))
    }

    pub fn refusal_count(e: &Env) -> u64 {
        e.storage().instance().get(&DataKey::RefusalCount).unwrap_or(0)
    }

    fn policy(e: &Env) -> PolicyClient<'_> {
        PolicyClient::new(e, &e.storage().instance().get::<_, Address>(&DataKey::Policy).unwrap())
    }
}

/// The token's auditor registry. `get_key` serves the custodians' key; it can
/// only ever be set by the custodians' shares (see `post_key_share`).
#[contractimpl(contracttrait)]
impl ConfidentialAuditor for WarrantRegistry {
    fn register_key(e: &Env, _auditor_id: u32, _point: BytesN<64>, _operator: Address) {
        panic_with_error!(e, RegistryError::KeyFromCustodiansOnly)
    }

    fn rotate_key(e: &Env, _auditor_id: u32, _new_point: BytesN<64>, _operator: Address) {
        panic_with_error!(e, RegistryError::KeyFromCustodiansOnly)
    }
}

#[contractimpl(contracttrait)]
impl AccessControl for WarrantRegistry {}
