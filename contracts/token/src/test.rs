//! Unit tests for the Warrant Desk hooks. As in OpenZeppelin's own tests, the
//! proof verifier is replaced by a test-only contract that accepts every proof,
//! so these tests exercise the hook logic in isolation. Real proofs against the
//! real verifier are covered by the testnet end-to-end run.
extern crate std;

use soroban_sdk::{
    contract, contractimpl, testutils::{Address as _, Ledger}, token::StellarAssetClient, xdr::ToXdr,
    Address, Bytes, BytesN, Env, String,
};
use stellar_confidential::{
    auditor::{storage as auditor_storage, ConfidentialAuditor, ConfidentialAuditorClient},
    verifier::{CircuitType, ConfidentialVerifier},
    RegisterData, RegisterPayload, TransferData, TransferPayload, WithdrawData, WithdrawPayload,
};
use stellar_contract_utils::crypto::grumpkin::Grumpkin;
use wd_policy::{Limits, PartyKind, PolicyContract, PolicyContractClient, Tier};

use crate::{month_index, Flow, WarrantDeskToken, WarrantDeskTokenClient};

const AUDITOR_ID: u32 = 7;
const USDC: i128 = 10_000_000;

#[contract]
struct AcceptAllVerifier;

#[contractimpl(contracttrait)]
impl ConfidentialVerifier for AcceptAllVerifier {
    fn register_verification_key(_e: &Env, _ct: CircuitType, _vk: Bytes, _op: Address) {}
    fn update_verification_key(_e: &Env, _ct: CircuitType, _vk: Bytes, _op: Address) {}
    fn verify_proof(_e: &Env, _ct: CircuitType, _pi: Bytes, _proof: Bytes) -> bool {
        true
    }
}

#[contract]
struct TestAuditor;

#[contractimpl(contracttrait)]
impl ConfidentialAuditor for TestAuditor {
    fn register_key(e: &Env, auditor_id: u32, point: BytesN<64>, _operator: Address) {
        auditor_storage::register_key(e, auditor_id, &point);
    }
    fn rotate_key(_e: &Env, _auditor_id: u32, _new_point: BytesN<64>, _operator: Address) {}
}

struct H<'a> {
    e: Env,
    sac: StellarAssetClient<'a>,
    policy: PolicyContractClient<'a>,
    token: WarrantDeskTokenClient<'a>,
    kyc: Address,
    desk: Address,
}

fn setup<'a>() -> H<'a> {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().set_timestamp(1_796_947_200); // 2026-12-11T00:00:00Z
    let admin = Address::generate(&e);
    let kyc = Address::generate(&e);
    let desk = Address::generate(&e);
    let sac = e.register_stellar_asset_contract_v2(Address::generate(&e));
    let sac = StellarAssetClient::new(&e, &sac.address());
    let verifier = e.register(AcceptAllVerifier, ());
    let auditor = e.register(TestAuditor, ());
    let ac = ConfidentialAuditorClient::new(&e, &auditor);
    ac.register_key(&AUDITOR_ID, &Grumpkin::generator(&e), &admin);
    ac.register_key(&(AUDITOR_ID + 1), &Grumpkin::generator(&e), &admin);
    let policy_id = e.register(
        PolicyContract,
        (admin.clone(), kyc.clone(), desk.clone(), Limits { basic_monthly: 1_000 * USDC, full_monthly: None }),
    );
    let token_id = e.register(
        WarrantDeskToken,
        (admin.clone(), sac.address.clone(), verifier, auditor, AUDITOR_ID, policy_id.clone(), desk.clone()),
    );
    H {
        policy: PolicyContractClient::new(&e, &policy_id),
        token: WarrantDeskTokenClient::new(&e, &token_id),
        sac,
        kyc,
        desk,
        e,
    }
}

fn field(e: &Env) -> BytesN<32> {
    BytesN::from_array(e, &[0u8; 32])
}

fn register_data(e: &Env) -> Bytes {
    RegisterData { payload: RegisterPayload { y: Grumpkin::generator(e), pvk: Grumpkin::generator(e) }, proof: Bytes::new(e) }
        .to_xdr(e)
}

fn withdraw_data(e: &Env) -> Bytes {
    WithdrawData {
        payload: WithdrawPayload {
            c_spend_new: Grumpkin::generator(e),
            b_tilde: field(e),
            r_e_point: Grumpkin::generator(e),
            sigma: field(e),
            b_tilde_aud_s: field(e),
            r_tilde_aud_s: field(e),
        },
        proof: Bytes::new(e),
    }
    .to_xdr(e)
}

fn transfer_data(e: &Env) -> Bytes {
    TransferData {
        payload: TransferPayload {
            c_spend_new: Grumpkin::generator(e),
            c_transfer: Grumpkin::generator(e),
            r_e_point: Grumpkin::generator(e),
            v_tilde: field(e),
            b_tilde: field(e),
            sigma: field(e),
            v_tilde_aud_r: field(e),
            r_tilde_aud_r: field(e),
            v_tilde_aud_s: field(e),
            b_tilde_aud_s: field(e),
            r_tilde_aud_s: field(e),
        },
        proof: Bytes::new(e),
    }
    .to_xdr(e)
}

impl H<'_> {
    fn person(&self, tier: Tier) -> Address {
        let a = Address::generate(&self.e);
        self.policy.set_verified(&a, &PartyKind::Person, &tier, &String::from_str(&self.e, "NG"), &self.kyc);
        self.token.register(&a, &AUDITOR_ID, &register_data(&self.e));
        a
    }
}

#[test]
fn month_index_is_calendar_month() {
    assert_eq!(month_index(1_796_947_200), 2026 * 12 + 11); // 11 Dec 2026
    assert_eq!(month_index(1_798_761_599), 2026 * 12 + 11); // 31 Dec 2026 23:59:59
    assert_eq!(month_index(1_798_761_600), 2027 * 12); // 1 Jan 2027
    assert_eq!(month_index(951_782_400), 2000 * 12 + 1); // 29 Feb 2000
}

#[test]
fn open_tier_can_register_and_deposit_up_to_500() {
    let h = setup();
    let a = Address::generate(&h.e);
    h.token.register(&a, &AUDITOR_ID, &register_data(&h.e));
    h.sac.mint(&a, &(1_000 * USDC));
    h.token.deposit(&a, &a, &(500 * USDC));
    assert_eq!(h.token.month_usage(&a, &Flow::In), 500 * USDC);
    assert!(h.token.try_deposit(&a, &a, &1).is_err());
}

#[test]
#[should_panic(expected = "Error(Contract, #200)")]
fn other_auditor_rejected() {
    let h = setup();
    let a = Address::generate(&h.e);
    h.policy.set_verified(&a, &PartyKind::Person, &Tier::Full, &String::from_str(&h.e, "NG"), &h.kyc);
    h.token.register(&a, &(AUDITOR_ID + 1), &register_data(&h.e));
}

#[test]
fn basic_tier_deposit_limit() {
    let h = setup();
    let a = h.person(Tier::Basic);
    h.sac.mint(&a, &(2_000 * USDC));
    h.token.deposit(&a, &a, &(600 * USDC));
    assert_eq!(h.token.month_usage(&a, &Flow::In), 600 * USDC);
    let over = h.token.try_deposit(&a, &a, &(500 * USDC));
    assert!(over.is_err());
    h.token.deposit(&a, &a, &(400 * USDC));
    // A new month resets the counter.
    h.e.ledger().set_timestamp(1_798_761_600);
    h.token.deposit(&a, &a, &(500 * USDC));
    assert_eq!(h.token.month_usage(&a, &Flow::In), 500 * USDC);
}

#[test]
fn full_tier_unlimited_and_withdraw_counts_out() {
    let h = setup();
    let a = h.person(Tier::Full);
    h.sac.mint(&a, &(50_000 * USDC));
    h.token.deposit(&a, &a, &(50_000 * USDC));
    h.token.merge(&a);
    h.token.withdraw(&a, &a, &(1_000 * USDC), &withdraw_data(&h.e));
    assert_eq!(h.token.month_usage(&a, &Flow::Out), 1_000 * USDC);
}

#[test]
fn deny_list_blocks_transfer() {
    let h = setup();
    let a = h.person(Tier::Full);
    let b = h.person(Tier::Full);
    h.token.confidential_transfer(&a, &b, &transfer_data(&h.e));
    h.policy.deny(&b, &String::from_str(&h.e, "Sanctions list match"), &h.desk);
    let r = h.token.try_confidential_transfer(&a, &b, &transfer_data(&h.e));
    assert!(r.is_err());
}

#[test]
fn frozen_account_cannot_send() {
    let h = setup();
    let a = h.person(Tier::Full);
    let b = h.person(Tier::Full);
    h.token.freeze(&a, &h.desk);
    assert!(h.token.try_confidential_transfer(&a, &b, &transfer_data(&h.e)).is_err());
    h.token.unfreeze(&a, &h.desk);
    h.token.confidential_transfer(&a, &b, &transfer_data(&h.e));
}

/// The production wiring: the token's auditor contract is the warrant
/// registry, so accounts can only register once the custodians have
/// generated the auditor key.
#[test]
fn registry_is_the_auditor() {
    use soroban_sdk::Map;
    use wd_registry::{Delays, RequesterKind, Rule, WarrantRegistry, WarrantRegistryClient};

    let e = Env::default();
    e.mock_all_auths();
    let admin = Address::generate(&e);
    let kyc = Address::generate(&e);
    let policy_id = e.register(
        PolicyContract,
        (admin.clone(), kyc.clone(), admin.clone(), Limits { basic_monthly: 1_000 * USDC, full_monthly: None }),
    );
    let mut baseline = Map::new(&e);
    baseline.set(RequesterKind::TaxAuthority, Rule { max_window_days: 366, max_embargo_days: 0, expiry_days: 30 });
    let delays = Delays { scope_change: 0, accreditation: 0, custodian_change: 0 };
    let reg_id = e.register(
        WarrantRegistry,
        (admin.clone(), admin.clone(), policy_id.clone(), AUDITOR_ID, delays, baseline),
    );
    let reg = WarrantRegistryClient::new(&e, &reg_id);
    let sac = e.register_stellar_asset_contract_v2(Address::generate(&e));
    let verifier = e.register(AcceptAllVerifier, ());
    let token_id = e.register(
        WarrantDeskToken,
        (admin.clone(), sac.address(), verifier, reg_id.clone(), AUDITOR_ID, policy_id.clone(), admin.clone()),
    );
    let token = WarrantDeskTokenClient::new(&e, &token_id);
    let policy = PolicyContractClient::new(&e, &policy_id);

    let ada = Address::generate(&e);
    policy.set_verified(&ada, &PartyKind::Person, &Tier::Full, &String::from_str(&e, "NG"), &kyc);
    // No key yet: registration fails.
    let err = token.try_register(&ada, &AUDITOR_ID, &register_data(&e)).unwrap_err().unwrap();
    assert_eq!(err, soroban_sdk::Error::from_contract_error(3301));

    let g = Grumpkin::generator(&e);
    for s in 1..=3u32 {
        let (acc, node) = (Address::generate(&e), Address::generate(&e));
        reg.seat_custodian(&s, &acc, &node, &String::from_str(&e, "Custodian"), &(s > 1));
        reg.accept_seat(&s);
    }
    for s in 1..=3u32 {
        reg.post_key_share(&s, &Grumpkin::mul(&e, &g, 5 + 7 * s as u128));
    }
    token.register(&ada, &AUDITOR_ID, &register_data(&e));
}
