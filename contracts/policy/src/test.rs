extern crate std;

use soroban_sdk::{symbol_short, testutils::Address as _, Address, Env, String, Symbol};

use crate::{OPEN_MONTHLY, Limits, PartyKind, PolicyContract, PolicyContractClient, Tier};

const USDC: i128 = 10_000_000; // 7 decimals

fn setup() -> (Env, PolicyContractClient<'static>, Address, Address, Address) {
    let e = Env::default();
    e.mock_all_auths();
    let admin = Address::generate(&e);
    let kyc = Address::generate(&e);
    let desk = Address::generate(&e);
    let id = e.register(
        PolicyContract,
        (admin.clone(), kyc.clone(), desk.clone(), Limits { basic_monthly: 1_000 * USDC, full_monthly: None }),
    );
    let client = PolicyContractClient::new(&e, &id);
    (e, client, admin, kyc, desk)
}

#[test]
fn unverified_is_on_the_open_tier() {
    let (e, p, _, _, desk) = setup();
    let a = Address::generate(&e);
    assert!(p.is_authorized(&a, &a));
    assert_eq!(p.monthly_limit(&a), Some(OPEN_MONTHLY));
    assert_eq!(OPEN_MONTHLY, 500 * USDC);
    p.deny(&a, &String::from_str(&e, "Sanctions list match"), &desk);
    assert!(!p.is_authorized(&a, &a));
}

#[test]
fn verified_is_authorized_until_denied() {
    let (e, p, _, kyc, desk) = setup();
    let a = Address::generate(&e);
    p.set_verified(&a, &PartyKind::Person, &Tier::Basic, &String::from_str(&e, "NG"), &kyc);
    assert!(p.is_authorized(&a, &a));
    assert_eq!(p.monthly_limit(&a), Some(1_000 * USDC));
    p.deny(&a, &String::from_str(&e, "Sanctions list match"), &desk);
    assert!(!p.is_authorized(&a, &a));
    p.undeny(&a, &String::from_str(&e, "False positive cleared"), &desk);
    assert!(p.is_authorized(&a, &a));
}

#[test]
fn full_tier_has_no_limit() {
    let (e, p, _, kyc, _) = setup();
    let a = Address::generate(&e);
    p.set_verified(&a, &PartyKind::Person, &Tier::Full, &String::from_str(&e, "SE"), &kyc);
    assert_eq!(p.monthly_limit(&a), None);
    assert_eq!(p.verification(&a).unwrap().country, symbol_short!("SE"));
}

#[test]
fn revoke_removes_authorization() {
    let (e, p, _, kyc, _) = setup();
    let a = Address::generate(&e);
    p.set_verified(&a, &PartyKind::Business, &Tier::Full, &String::from_str(&e, "GB"), &kyc);
    p.revoke(&a, &String::from_str(&e, "Document expired"), &kyc);
    assert!(!p.is_authorized(&a, &a));
    assert_eq!(p.verification(&a), None);
    // The jurisdiction outlives the verification.
    assert_eq!(p.country_of(&a), Some(Symbol::new(&e, "GB")));
    assert_eq!(p.country_of(&Address::generate(&e)), None);
}

#[test]
#[should_panic(expected = "Error(Contract, #100)")]
fn rejects_bad_country() {
    let (e, p, _, kyc, _) = setup();
    let a = Address::generate(&e);
    p.set_verified(&a, &PartyKind::Person, &Tier::Basic, &String::from_str(&e, "ng"), &kyc);
}

#[test]
#[should_panic]
fn kyc_role_required() {
    let (e, p, _, _, desk) = setup();
    let a = Address::generate(&e);
    p.set_verified(&a, &PartyKind::Person, &Tier::Basic, &String::from_str(&e, "NG"), &desk);
}
