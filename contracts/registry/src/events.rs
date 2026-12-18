//! Every state change emits an event. Together they are the public
//! transparency log: the indexer archives them past the RPC retention window
//! and the public log, holder feed and statements are rebuilt from them.
use soroban_sdk::{contractevent, Address, BytesN, Map, String, Symbol};

use crate::types::{Action, RefusalCode, RequesterKind, Rule, Subject};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustodianSeated {
    #[topic]
    pub seat: u32,
    pub account: Address,
    pub node: Address,
    pub name: String,
    pub independent: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SeatAccepted {
    #[topic]
    pub seat: u32,
    pub account: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeySharePosted {
    #[topic]
    pub seat: u32,
    pub epoch: u32,
    pub share: BytesN<64>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NetworkActivated {
    pub auditor_id: u32,
    pub group_key: BytesN<64>,
}

/// The council of `predecessor` continues here, with the same key.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CouncilCarriedOver {
    pub predecessor: Address,
    pub epoch: u32,
    pub auditor_id: u32,
    pub group_key: BytesN<64>,
}

/// A seat copied from the predecessor, with the public key share its node holds.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SeatCarriedOver {
    #[topic]
    pub seat: u32,
    pub account: Address,
    pub node: Address,
    pub name: String,
    pub independent: bool,
    pub epoch: u32,
    pub share: BytesN<64>,
}

/// An accreditation copied from the predecessor, as it was granted there.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RequesterCarriedOver {
    #[topic]
    pub requester: Address,
    pub name: String,
    pub kind: RequesterKind,
    pub country: Symbol,
    pub accredited_at: u64,
    pub predecessor: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResharingStarted {
    pub epoch: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SharesRefreshed {
    pub epoch: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProposalCreated {
    #[topic]
    pub id: u64,
    pub proposer: Address,
    pub action: Action,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProposalVoted {
    #[topic]
    pub id: u64,
    pub seat: u32,
    pub approve: bool,
    pub note: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NominationAccepted {
    #[topic]
    pub id: u64,
    pub account: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProposalQueued {
    #[topic]
    pub id: u64,
    pub executable_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProposalExecuted {
    #[topic]
    pub id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProposalRejected {
    #[topic]
    pub id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProposalCancelled {
    #[topic]
    pub id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProfileSet {
    #[topic]
    pub name: Symbol,
    pub rules: Map<RequesterKind, Rule>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CountryAssigned {
    #[topic]
    pub country: Symbol,
    pub profile: Symbol,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RequesterAccredited {
    #[topic]
    pub requester: Address,
    pub name: String,
    pub kind: RequesterKind,
    pub country: Symbol,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RequesterSuspended {
    #[topic]
    pub requester: Address,
    pub by: Address,
    pub reason: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WarrantFiled {
    #[topic]
    pub id: u64,
    #[topic]
    pub subject: Subject,
    pub requester: Address,
    pub kind: RequesterKind,
    pub from: u64,
    pub to: u64,
    pub embargo_until: u64,
    pub doc_hash: BytesN<32>,
    pub reference: String,
    pub delivery_key: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WarrantRefused {
    #[topic]
    pub refusal_id: u64,
    #[topic]
    pub requester: Address,
    pub code: RefusalCode,
    pub subject: Subject,
    pub from: u64,
    pub to: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WarrantVoted {
    #[topic]
    pub id: u64,
    pub seat: u32,
    pub approve: bool,
    pub note: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WarrantApproved {
    #[topic]
    pub id: u64,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WarrantRejected {
    #[topic]
    pub id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WarrantWithdrawn {
    #[topic]
    pub id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DisclosureAttested {
    #[topic]
    pub id: u64,
    pub seat: u32,
    pub scope_hash: BytesN<32>,
    pub partials_hash: BytesN<32>,
    pub event_count: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WarrantDisclosed {
    #[topic]
    pub id: u64,
    pub scope_hash: BytesN<32>,
    pub event_count: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubjectRevealed {
    #[topic]
    pub id: u64,
    #[topic]
    pub subject: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct JurisdictionViolation {
    #[topic]
    pub id: u64,
    pub subject: Address,
    pub requester_country: Symbol,
    pub subject_country: Option<Symbol>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NodeRefusal {
    #[topic]
    pub refusal_id: u64,
    #[topic]
    pub requester: Address,
    pub seat: u32,
    pub warrant: u64,
    pub code: RefusalCode,
    pub note: String,
}
