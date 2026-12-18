extern crate std;

use soroban_sdk::{
    testutils::{Address as _, Ledger},
    xdr::ToXdr,
    Address, BytesN, Env, Map, String, Symbol,
};
use stellar_contract_utils::crypto::grumpkin::Grumpkin;
use wd_policy::{Limits, PartyKind, PolicyContract, PolicyContractClient, Tier};

use crate::*;

const AUDITOR_ID: u32 = 1;
const DAY: u64 = 86_400;
const T0: u64 = 1_796_947_200; // 2026-12-11T00:00:00Z

struct Council {
    account: Address,
    node: Address,
}

struct H<'a> {
    e: Env,
    reg: WarrantRegistryClient<'a>,
    policy: PolicyContractClient<'a>,
    kyc: Address,
    operator: Address,
    seats: std::vec::Vec<Council>,
}

fn rule(window: u32, embargo: u32, expiry: u32) -> Rule {
    Rule { max_window_days: window, max_embargo_days: embargo, expiry_days: expiry }
}

fn baseline(e: &Env) -> Map<RequesterKind, Rule> {
    let mut m = Map::new(e);
    m.set(RequesterKind::TaxAuthority, rule(366, 0, 30));
    m.set(RequesterKind::FinancialRegulator, rule(366, 90, 30));
    m.set(RequesterKind::Court, rule(1_830, 180, 60));
    m
}

/// Public share of seat `i` on the line `(k + a·i)·G`.
fn share(e: &Env, k: u128, a: u128, i: u128) -> BytesN<64> {
    Grumpkin::mul(e, &Grumpkin::generator(e), k + a * i)
}

fn str(e: &Env, s: &str) -> String {
    String::from_str(e, s)
}

fn doc(e: &Env) -> BytesN<32> {
    BytesN::from_array(e, &[9u8; 32])
}

fn setup<'a>() -> H<'a> {
    setup_with(2 * DAY)
}

fn setup_with<'a>(accreditation: u64) -> H<'a> {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().set_timestamp(T0);
    let admin = Address::generate(&e);
    let kyc = Address::generate(&e);
    let operator = Address::generate(&e);
    let policy_id = e.register(
        PolicyContract,
        (admin.clone(), kyc.clone(), admin.clone(), Limits { basic_monthly: 1, full_monthly: None }),
    );
    let delays = Delays { scope_change: 7 * DAY, accreditation, custodian_change: 7 * DAY };
    let reg_id = e.register(
        WarrantRegistry,
        (admin, operator.clone(), policy_id.clone(), AUDITOR_ID, delays, baseline(&e)),
    );
    let seats = (0..3).map(|_| Council { account: Address::generate(&e), node: Address::generate(&e) }).collect();
    H {
        reg: WarrantRegistryClient::new(&e, &reg_id),
        policy: PolicyContractClient::new(&e, &policy_id),
        kyc,
        operator,
        seats,
        e,
    }
}

impl H<'_> {
    fn seat_all(&self, independent: [bool; 3]) {
        for (i, c) in self.seats.iter().enumerate() {
            let s = i as u32 + 1;
            let name = str(&self.e, ["Operator Trust", "Custodian B", "Custodian C"][i]);
            self.reg.seat_custodian(&s, &c.account, &c.node, &name, &independent[i]);
            self.reg.accept_seat(&s);
        }
    }

    fn post_shares(&self, k: u128, a: u128) {
        for s in 1..=3u32 {
            self.reg.post_key_share(&s, &share(&self.e, k, a, s as u128));
        }
    }

    fn activate(&self) {
        self.seat_all([false, true, true]);
        self.post_shares(5, 7);
    }

    fn pass(&self, action: Action) -> u64 {
        let id = self.reg.propose(&self.operator, &action);
        self.reg.vote(&id, &2, &true, &str(&self.e, "ok"));
        self.reg.vote(&id, &3, &true, &str(&self.e, "ok"));
        let p = self.reg.proposal(&id);
        self.e.ledger().set_timestamp(p.executable_at);
        self.reg.execute(&id);
        id
    }

    fn accredit(&self, kind: RequesterKind, country: &str) -> Address {
        let a = Address::generate(&self.e);
        let app = RequesterApplication {
            name: str(&self.e, "Federal Inland Revenue Service"),
            kind,
            country: str(&self.e, country),
            dossier_hash: doc(&self.e),
        };
        self.pass(Action::AccreditRequester(a.clone(), app));
        a
    }

    fn holder(&self, country: &str) -> Address {
        let a = Address::generate(&self.e);
        self.policy.set_verified(&a, &PartyKind::Person, &Tier::Full, &str(&self.e, country), &self.kyc);
        a
    }

    fn now(&self) -> u64 {
        self.e.ledger().timestamp()
    }

    fn file(&self, req: &Address, subject: Subject, days: u64, embargo: u32) -> Filing {
        let to = self.now();
        self.reg.file_warrant(req, &subject, &(to - days * DAY), &to, &embargo, &doc(&self.e), &str(&self.e, "FIRS/2026/0412"), &hash(&self.e, 0xdd))
    }

    fn approve(&self, id: u64) {
        self.reg.vote_warrant(&id, &1, &true, &str(&self.e, "Order verified"));
        self.reg.vote_warrant(&id, &2, &true, &str(&self.e, "Order verified"));
    }

    fn refused_with(&self, f: Filing, code: RefusalCode) {
        let Filing::Refused(id) = f else { panic!("expected refusal, got {f:?}") };
        assert_eq!(self.reg.refusal(&id).unwrap().code, code);
    }
}

fn filed(f: Filing) -> u64 {
    match f {
        Filing::Filed(id) => id,
        other => panic!("expected filing, got {other:?}"),
    }
}

fn hash(e: &Env, b: u8) -> BytesN<32> {
    BytesN::from_array(e, &[b; 32])
}

// ------------------------------------------------------------ key generation

#[test]
fn shares_on_a_line_activate_the_key() {
    let h = setup();
    h.seat_all([false, true, true]);
    h.reg.post_key_share(&1, &share(&h.e, 5, 7, 1));
    h.reg.post_key_share(&2, &share(&h.e, 5, 7, 2));
    assert_eq!(h.reg.phase(), Phase::Forming);
    h.reg.post_key_share(&3, &share(&h.e, 5, 7, 3));
    let key = Grumpkin::mul(&h.e, &Grumpkin::generator(&h.e), 5);
    assert_eq!(h.reg.phase(), Phase::Active);
    assert_eq!(h.reg.group_key(), Some(key.clone()));
    // The token reads the key through the auditor interface.
    assert_eq!(h.reg.get_key(&AUDITOR_ID), key);
    assert_eq!(h.reg.epoch(), 1);
}

#[test]
#[should_panic(expected = "Error(Contract, #304)")]
fn shares_off_the_line_are_rejected() {
    let h = setup();
    h.seat_all([false, true, true]);
    h.reg.post_key_share(&1, &share(&h.e, 5, 7, 1));
    h.reg.post_key_share(&2, &share(&h.e, 5, 7, 2));
    h.reg.post_key_share(&3, &share(&h.e, 5, 8, 3));
}

#[test]
#[should_panic(expected = "Error(Contract, #304)")]
fn identical_shares_are_rejected() {
    // A constant polynomial would hand every custodian the whole key.
    let h = setup();
    h.seat_all([false, true, true]);
    h.post_shares(5, 0);
}

#[test]
#[should_panic(expected = "Error(Contract, #305)")]
fn two_independent_custodians_required() {
    let h = setup();
    h.seat_all([false, false, true]);
    h.post_shares(5, 7);
}

#[test]
#[should_panic(expected = "Error(Contract, #306)")]
fn nobody_can_register_a_key_directly() {
    let h = setup();
    h.reg.register_key(&AUDITOR_ID, &Grumpkin::generator(&h.e), &h.operator);
}

#[test]
fn seating_accepts_the_seat() {
    let h = setup();
    let c = &h.seats[0];
    h.reg.seat_custodian(&1, &c.account, &c.node, &str(&h.e, "A"), &true);
    assert!(h.reg.custodian(&1).unwrap().accepted);
    h.reg.post_key_share(&1, &share(&h.e, 5, 7, 1));
    assert_eq!(h.reg.phase(), Phase::Forming);
}

#[test]
fn reseating_discards_posted_shares() {
    let h = setup();
    h.seat_all([false, true, true]);
    h.reg.post_key_share(&1, &share(&h.e, 5, 7, 1));
    let c = &h.seats[1];
    h.reg.seat_custodian(&2, &c.account, &c.node, &str(&h.e, "Custodian B"), &true);
    assert_eq!(h.reg.custodian(&1).unwrap().key_share, None);
}

// ------------------------------------------------------------ governance

#[test]
fn accreditation_waits_for_votes_and_timelock() {
    let h = setup();
    h.activate();
    let a = Address::generate(&h.e);
    let app = RequesterApplication {
        name: str(&h.e, "HM Revenue & Customs"),
        kind: RequesterKind::TaxAuthority,
        country: str(&h.e, "GB"),
        dossier_hash: doc(&h.e),
    };
    let id = h.reg.propose(&h.operator, &Action::AccreditRequester(a.clone(), app));
    h.reg.vote(&id, &1, &true, &str(&h.e, ""));
    assert_eq!(h.reg.proposal(&id).status, ProposalStatus::Open);
    h.reg.vote(&id, &3, &true, &str(&h.e, ""));
    let p = h.reg.proposal(&id);
    assert_eq!(p.status, ProposalStatus::Queued);
    assert_eq!(p.executable_at, h.now() + 2 * DAY);
    assert_eq!(h.reg.try_execute(&id).unwrap_err().unwrap(), RegistryError::TimelockActive.into());
    h.e.ledger().set_timestamp(p.executable_at);
    h.reg.execute(&id);
    let r = h.reg.requester(&a).unwrap();
    assert_eq!(r.country, Symbol::new(&h.e, "GB"));
    assert_eq!(r.status, RequesterStatus::Active);
}

#[test]
fn accreditation_with_no_delay_executes_on_approval() {
    let h = setup_with(0);
    h.activate();
    let a = Address::generate(&h.e);
    let app = RequesterApplication {
        name: str(&h.e, "Thameside Financial Standards"),
        kind: RequesterKind::FinancialRegulator,
        country: str(&h.e, "GB"),
        dossier_hash: doc(&h.e),
    };
    let id = h.reg.propose(&h.operator, &Action::AccreditRequester(a.clone(), app));
    h.reg.vote(&id, &1, &true, &str(&h.e, ""));
    h.reg.vote(&id, &2, &true, &str(&h.e, ""));
    let p = h.reg.proposal(&id);
    assert_eq!(p.status, ProposalStatus::Queued);
    assert_eq!(p.executable_at, h.now());
    h.reg.execute(&id);
    assert_eq!(h.reg.requester(&a).unwrap().status, RequesterStatus::Active);
}

#[test]
fn two_rejections_close_a_proposal() {
    let h = setup();
    h.activate();
    let id = h.reg.propose(&h.operator, &Action::RefreshShares);
    h.reg.vote(&id, &1, &false, &str(&h.e, "not needed"));
    h.reg.vote(&id, &2, &false, &str(&h.e, "not needed"));
    assert_eq!(h.reg.proposal(&id).status, ProposalStatus::Rejected);
    assert!(h.reg.try_vote(&id, &3, &true, &str(&h.e, "")).is_err());
}

#[test]
#[should_panic(expected = "Error(Contract, #308)")]
fn outsiders_cannot_propose() {
    let h = setup();
    h.activate();
    h.reg.propose(&Address::generate(&h.e), &Action::RefreshShares);
}

#[test]
fn country_profile_changes_the_rules() {
    let h = setup();
    h.activate();
    let mut strict = Map::new(&h.e);
    strict.set(RequesterKind::TaxAuthority, rule(90, 0, 14));
    h.pass(Action::SetProfile(Symbol::new(&h.e, "strict"), strict));
    h.pass(Action::AssignCountry(str(&h.e, "DE"), Symbol::new(&h.e, "strict")));
    assert_eq!(h.reg.profile_for(&str(&h.e, "DE")), Symbol::new(&h.e, "strict"));
    assert_eq!(h.reg.profile_for(&str(&h.e, "NG")), BASELINE);

    let de = h.accredit(RequesterKind::TaxAuthority, "DE");
    let subject = h.holder("DE");
    h.refused_with(h.file(&de, Subject::Named(subject.clone()), 120, 0), RefusalCode::WindowTooLong);
    filed(h.file(&de, Subject::Named(subject), 90, 0));
}

#[test]
fn custodian_replacement_reshares_the_same_key() {
    let h = setup();
    h.activate();
    let key = h.reg.group_key().unwrap();
    let new_account = Address::generate(&h.e);
    let new_node = Address::generate(&h.e);
    let n = Nomination {
        seat: 3,
        account: new_account.clone(),
        node: new_node.clone(),
        name: str(&h.e, "Custodian D"),
        independent: true,
    };
    let id = h.reg.propose(&h.operator, &Action::ReplaceCustodian(n));
    h.reg.vote(&id, &1, &true, &str(&h.e, ""));
    h.reg.vote(&id, &2, &true, &str(&h.e, ""));
    // Not queued until the nominee accepts.
    assert_eq!(h.reg.proposal(&id).status, ProposalStatus::Open);
    h.reg.accept_nomination(&id);
    let p = h.reg.proposal(&id);
    h.e.ledger().set_timestamp(p.executable_at);
    h.reg.execute(&id);
    assert_eq!(h.reg.phase(), Phase::Resharing);
    assert_eq!(h.reg.custodian(&3).unwrap().account, new_account);

    // A refresh that would change the key is refused.
    for s in 1..=2u32 {
        h.reg.post_key_share(&s, &share(&h.e, 6, 11, s as u128));
    }
    assert_eq!(
        h.reg.try_post_key_share(&3, &share(&h.e, 6, 11, 3)).unwrap_err().unwrap(),
        RegistryError::SharesChangeKey.into()
    );
    // New line, same secret.
    h.post_shares(5, 11);
    assert_eq!(h.reg.phase(), Phase::Active);
    assert_eq!(h.reg.epoch(), 2);
    assert_eq!(h.reg.group_key().unwrap(), key);
    assert_eq!(h.reg.custodian(&3).unwrap().key_share, Some(share(&h.e, 5, 11, 3)));
}

// ------------------------------------------------------------ warrants

#[test]
fn warrant_lifecycle_to_disclosure() {
    let h = setup();
    h.activate();
    let firs = h.accredit(RequesterKind::TaxAuthority, "NG");
    let ada = h.holder("NG");
    let id = filed(h.file(&firs, Subject::Named(ada.clone()), 365, 0));
    let w = h.reg.warrant(&id);
    assert_eq!(w.status, WarrantStatus::Pending);
    assert_eq!(w.kind, RequesterKind::TaxAuthority);
    assert_eq!(w.expiry_days, 30);
    assert_eq!(w.delivery_key, hash(&h.e, 0xdd));

    h.approve(id);
    let w = h.reg.warrant(&id);
    assert_eq!(w.status, WarrantStatus::Approved);
    assert_eq!(w.expires_at, h.now() + 30 * DAY);

    h.reg.attest_disclosure(&id, &1, &hash(&h.e, 1), &hash(&h.e, 11), &14);
    assert_eq!(h.reg.warrant(&id).status, WarrantStatus::Approved);
    // A node that disagrees on the scope does not complete it.
    h.reg.attest_disclosure(&id, &2, &hash(&h.e, 2), &hash(&h.e, 12), &15);
    assert_eq!(h.reg.warrant(&id).status, WarrantStatus::Approved);
    h.reg.attest_disclosure(&id, &3, &hash(&h.e, 1), &hash(&h.e, 13), &14);
    let w = h.reg.warrant(&id);
    assert_eq!(w.status, WarrantStatus::Disclosed);
    assert_eq!(w.disclosed_at, h.now());
}

#[test]
fn refusals_are_recorded_not_thrown() {
    let h = setup();
    h.activate();
    let firs = h.accredit(RequesterKind::TaxAuthority, "NG");
    let ng = h.holder("NG");
    let gh = h.holder("GH");

    h.refused_with(h.file(&firs, Subject::Named(gh), 30, 0), RefusalCode::OutsideJurisdiction);
    h.refused_with(h.file(&firs, Subject::Named(ng.clone()), 400, 0), RefusalCode::WindowTooLong);
    h.refused_with(h.file(&firs, Subject::Named(ng.clone()), 30, 10), RefusalCode::EmbargoNeedsSealedSubject);
    // Tax authorities may not seal a warrant under the baseline profile.
    h.refused_with(h.file(&firs, Subject::Sealed(hash(&h.e, 5)), 30, 10), RefusalCode::EmbargoTooLong);
    h.refused_with(h.file(&Address::generate(&h.e), Subject::Named(ng.clone()), 30, 0), RefusalCode::RequesterNotAccredited);

    let police = h.accredit(RequesterKind::LawEnforcement, "NG");
    h.refused_with(h.file(&police, Subject::Named(ng.clone()), 30, 0), RefusalCode::KindNotPermitted);

    let to = h.now() + DAY;
    let f = h.reg.file_warrant(&firs, &Subject::Named(ng.clone()), &(to - 2 * DAY), &to, &0, &doc(&h.e), &str(&h.e, "x"), &hash(&h.e, 0xdd));
    h.refused_with(f, RefusalCode::WindowInvalid);
    let f = h.reg.file_warrant(
        &firs,
        &Subject::Named(ng),
        &(h.now() - DAY),
        &h.now(),
        &0,
        &BytesN::from_array(&h.e, &[0u8; 32]),
        &str(&h.e, "x"),
        &hash(&h.e, 0xdd),
    );
    h.refused_with(f, RefusalCode::NoDocument);

    assert_eq!(h.reg.refusal_count(), 8);
    assert_eq!(h.reg.warrant_count(), 0);
}

#[test]
fn nothing_files_before_the_council_is_formed() {
    let h = setup();
    let f = h.reg.file_warrant(
        &Address::generate(&h.e),
        &Subject::Named(Address::generate(&h.e)),
        &(T0 - DAY),
        &T0,
        &0,
        &doc(&h.e),
        &str(&h.e, "x"),
        &hash(&h.e, 0xdd),
    );
    h.refused_with(f, RefusalCode::NetworkNotActive);
}

#[test]
fn revoked_holder_stays_in_jurisdiction() {
    let h = setup();
    h.activate();
    let firs = h.accredit(RequesterKind::TaxAuthority, "NG");
    let ada = h.holder("NG");
    h.policy.revoke(&ada, &str(&h.e, "Closed account"), &h.kyc);
    filed(h.file(&firs, Subject::Named(ada), 30, 0));
}

#[test]
fn rejected_and_expired_warrants_cannot_be_disclosed() {
    let h = setup();
    h.activate();
    let firs = h.accredit(RequesterKind::TaxAuthority, "NG");
    let ada = h.holder("NG");

    let rejected = filed(h.file(&firs, Subject::Named(ada.clone()), 30, 0));
    h.reg.vote_warrant(&rejected, &2, &false, &str(&h.e, "Order does not name the account"));
    h.reg.vote_warrant(&rejected, &3, &false, &str(&h.e, "Same"));
    assert_eq!(h.reg.warrant(&rejected).status, WarrantStatus::Rejected);
    assert_eq!(
        h.reg.try_attest_disclosure(&rejected, &1, &hash(&h.e, 1), &hash(&h.e, 1), &1).unwrap_err().unwrap(),
        RegistryError::WarrantClosed.into()
    );

    let lapsed = filed(h.file(&firs, Subject::Named(ada), 30, 0));
    h.approve(lapsed);
    h.e.ledger().set_timestamp(h.now() + 30 * DAY);
    assert_eq!(h.reg.warrant(&lapsed).status, WarrantStatus::Expired);
    assert_eq!(
        h.reg.try_attest_disclosure(&lapsed, &1, &hash(&h.e, 1), &hash(&h.e, 1), &1).unwrap_err().unwrap(),
        RegistryError::WarrantExpired.into()
    );
}

#[test]
fn suspended_requester_is_refused_and_cannot_receive() {
    let h = setup();
    h.activate();
    let firs = h.accredit(RequesterKind::TaxAuthority, "NG");
    let ada = h.holder("NG");
    let id = filed(h.file(&firs, Subject::Named(ada.clone()), 30, 0));
    h.approve(id);
    h.reg.suspend_requester(&firs, &h.seats[1].account, &str(&h.e, "Officer credentials compromised"));
    h.refused_with(h.file(&firs, Subject::Named(ada), 30, 0), RefusalCode::RequesterSuspended);
    assert!(h.reg.try_attest_disclosure(&id, &1, &hash(&h.e, 1), &hash(&h.e, 1), &1).is_err());
}

fn seal(e: &Env, subject: &Address, salt: &BytesN<32>) -> BytesN<32> {
    let mut b = subject.clone().to_xdr(e);
    b.append(&salt.clone().into());
    e.crypto().sha256(&b).into()
}

#[test]
fn sealed_warrant_is_checked_at_reveal() {
    let h = setup();
    h.activate();
    let sec = h.accredit(RequesterKind::FinancialRegulator, "NG");
    let ada = h.holder("NG");
    let salt = hash(&h.e, 42);
    let id = filed(h.file(&sec, Subject::Sealed(seal(&h.e, &ada, &salt)), 90, 60));
    assert_eq!(h.reg.warrant(&id).embargo_until, h.now() + 60 * DAY);

    assert_eq!(
        h.reg.try_reveal_subject(&id, &ada, &hash(&h.e, 43)).unwrap_err().unwrap(),
        RegistryError::CommitmentMismatch.into()
    );
    h.reg.reveal_subject(&id, &ada, &salt);
    let w = h.reg.warrant(&id);
    assert_eq!(w.revealed, Some(ada.clone()));
    assert!(!w.violation);
    assert!(h.reg.try_reveal_subject(&id, &ada, &salt).is_err());

    // A sealed subject outside the jurisdiction is exposed as a violation.
    let kofi = h.holder("GH");
    let salt = hash(&h.e, 7);
    let bad = filed(h.file(&sec, Subject::Sealed(seal(&h.e, &kofi, &salt)), 90, 60));
    h.reg.reveal_subject(&bad, &kofi, &salt);
    assert!(h.reg.warrant(&bad).violation);

    // An account never verified has no country, so revealing it is no violation.
    let stranger = Address::generate(&h.e);
    let salt = hash(&h.e, 8);
    let open = filed(h.file(&sec, Subject::Sealed(seal(&h.e, &stranger, &salt)), 90, 60));
    h.reg.reveal_subject(&open, &stranger, &salt);
    assert!(!h.reg.warrant(&open).violation);
}

#[test]
fn unverified_accounts_can_be_named_by_any_authority() {
    let h = setup();
    h.activate();
    let firs = h.accredit(RequesterKind::TaxAuthority, "NG");
    let gra = h.accredit(RequesterKind::TaxAuthority, "GH");
    let stranger = Address::generate(&h.e);
    // No country on record: authorities of either country may file.
    filed(h.file(&firs, Subject::Named(stranger.clone()), 30, 0));
    filed(h.file(&gra, Subject::Named(stranger), 30, 0));
    // A verified account still belongs to its own country's authorities only.
    let gh = h.holder("GH");
    h.refused_with(h.file(&firs, Subject::Named(gh.clone()), 30, 0), RefusalCode::OutsideJurisdiction);
    filed(h.file(&gra, Subject::Named(gh), 30, 0));
}

#[test]
fn node_refusal_is_logged() {
    let h = setup();
    h.activate();
    let firs = h.accredit(RequesterKind::TaxAuthority, "NG");
    let id = filed(h.file(&firs, Subject::Named(h.holder("NG")), 30, 0));
    let r = h.reg.log_refusal(&2, &id, &RefusalCode::WarrantNotApproved, &str(&h.e, "Decryption asked before approval"));
    let refusal = h.reg.refusal(&r).unwrap();
    assert_eq!(refusal.seat, Some(2));
    assert_eq!(refusal.warrant, Some(id));
    assert_eq!(refusal.requester, firs);
}

#[test]
fn requester_can_withdraw() {
    let h = setup();
    h.activate();
    let firs = h.accredit(RequesterKind::TaxAuthority, "NG");
    let id = filed(h.file(&firs, Subject::Named(h.holder("NG")), 30, 0));
    h.reg.withdraw_warrant(&id);
    assert_eq!(h.reg.warrant(&id).status, WarrantStatus::Withdrawn);
    assert!(h.reg.try_vote_warrant(&id, &1, &true, &str(&h.e, "")).is_err());
}

// ------------------------------------------------------------ carrying over

impl<'a> H<'a> {
    /// A new registry over the same policy, with different settings of its own.
    fn successor(&self) -> WarrantRegistryClient<'a> {
        let delays = Delays { scope_change: DAY, accreditation: DAY, custodian_change: DAY };
        let mut rules = Map::new(&self.e);
        rules.set(RequesterKind::Court, rule(10, 0, 5));
        let id = self.e.register(
            WarrantRegistry,
            (Address::generate(&self.e), self.operator.clone(), self.policy.address.clone(), AUDITOR_ID, delays, rules),
        );
        WarrantRegistryClient::new(&self.e, &id)
    }
}

#[test]
fn a_carried_over_council_keeps_its_seats_key_rules_and_authorities() {
    let h = setup();
    h.activate();
    let tax = h.accredit(RequesterKind::TaxAuthority, "NG");
    let next = h.successor();
    next.carry_over(&h.reg.address);

    assert_eq!(next.phase(), Phase::Active);
    assert_eq!(next.epoch(), h.reg.epoch());
    assert_eq!(next.group_key(), h.reg.group_key());
    // The token keeps reading the key from the old registry; both serve the same one.
    assert_eq!(next.get_key(&AUDITOR_ID), h.reg.get_key(&AUDITOR_ID));
    for s in 1..=3u32 {
        assert_eq!(next.custodian(&s), h.reg.custodian(&s));
    }
    assert_eq!(next.delays(), h.reg.delays());
    assert_eq!(next.profile(&BASELINE), h.reg.profile(&BASELINE));
    assert_eq!(next.predecessor(), Some(h.reg.address.clone()));

    next.carry_over_requester(&tax);
    assert_eq!(next.requester(&tax), h.reg.requester(&tax));

    // The new rules apply from here: a verified account at home, and an unverified one.
    let mut h2 = h;
    h2.reg = next;
    let home = h2.holder("NG");
    let id = filed(h2.file(&tax, Subject::Named(home), 30, 0));
    h2.approve(id);
    assert_eq!(h2.reg.warrant(&id).status, WarrantStatus::Approved);
    filed(h2.file(&tax, Subject::Named(Address::generate(&h2.e)), 30, 0));
    let abroad = h2.holder("GH");
    h2.refused_with(h2.file(&tax, Subject::Named(abroad), 30, 0), RefusalCode::OutsideJurisdiction);
}

#[test]
#[should_panic(expected = "Error(Contract, #329)")]
fn only_an_empty_registry_can_be_carried_over() {
    let h = setup();
    h.activate();
    let next = h.successor();
    next.seat_custodian(&1, &h.seats[0].account, &h.seats[0].node, &str(&h.e, "Operator Trust"), &false);
    next.carry_over(&h.reg.address);
}

#[test]
#[should_panic(expected = "Error(Contract, #329)")]
fn a_council_still_forming_cannot_be_carried_over() {
    let h = setup();
    h.seat_all([false, true, true]);
    h.successor().carry_over(&h.reg.address);
}

#[test]
#[should_panic(expected = "Error(Contract, #301)")]
fn a_registry_is_carried_over_once() {
    let h = setup();
    h.activate();
    let next = h.successor();
    next.carry_over(&h.reg.address);
    next.carry_over(&h.reg.address);
}

#[test]
#[should_panic(expected = "Error(Contract, #317)")]
fn authorities_accredited_after_the_carry_over_stay_behind() {
    let h = setup();
    h.activate();
    let next = h.successor();
    next.carry_over(&h.reg.address);
    h.e.ledger().set_timestamp(h.now() + 1);
    let late = h.accredit(RequesterKind::TaxAuthority, "NG");
    next.carry_over_requester(&late);
}

#[test]
#[should_panic(expected = "Error(Contract, #317)")]
fn suspended_authorities_are_not_carried_over() {
    let h = setup();
    h.activate();
    let tax = h.accredit(RequesterKind::TaxAuthority, "NG");
    h.reg.suspend_requester(&tax, &h.operator, &str(&h.e, "Forged order"));
    let next = h.successor();
    next.carry_over(&h.reg.address);
    next.carry_over_requester(&tax);
}

#[test]
#[should_panic(expected = "Error(Contract, #316)")]
fn an_authority_is_carried_over_once() {
    let h = setup();
    h.activate();
    let tax = h.accredit(RequesterKind::TaxAuthority, "NG");
    let next = h.successor();
    next.carry_over(&h.reg.address);
    next.carry_over_requester(&tax);
    next.carry_over_requester(&tax);
}

#[test]
#[should_panic(expected = "Error(Contract, #331)")]
fn a_registry_formed_on_its_own_has_nothing_to_carry() {
    let h = setup();
    h.activate();
    let tax = h.accredit(RequesterKind::TaxAuthority, "NG");
    h.successor().carry_over_requester(&tax);
}
