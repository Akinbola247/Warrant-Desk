extern crate std;
use crate::{PasskeyAccount, PasskeyAccountClient};
use soroban_sdk::{
    auth::{Context, ContractContext},
    map, symbol_short, testutils::{Address as _, BytesN as _}, vec, xdr::ToXdr, Address, BytesN, Env, IntoVal,
};
use stellar_accounts::smart_account::{AuthDigestPreimage, AuthPayload, Signer, SmartAccountError};
use wd_webauthn::{passkey_test_util::SoftPasskey, WebAuthnVerifier};

struct Setup {
    e: Env,
    verifier: Address,
    account: Address,
    passkey: SoftPasskey,
}

fn setup() -> Setup {
    let e = Env::default();
    let verifier = e.register(WebAuthnVerifier, ());
    let passkey = SoftPasskey::new(11);
    let account = e.register(PasskeyAccount, (verifier.clone(), passkey.key_data(&e)));
    Setup { e, verifier, account, passkey }
}

fn context(e: &Env) -> Context {
    Context::Contract(ContractContext {
        contract: Address::generate(e),
        fn_name: symbol_short!("deposit"),
        args: vec![e, 5u32.into_val(e)],
    })
}

fn payload(s: &Setup, by: &SoftPasskey, signed_hash: &BytesN<32>, rules: soroban_sdk::Vec<u32>) -> AuthPayload {
    let digest = AuthDigestPreimage { account: s.account.clone(), signature_payload: signed_hash.clone(), context_rule_ids: rules.clone() }
        .digest(&s.e);
    let sig = by.sign(&s.e, &digest, 0x05);
    AuthPayload { signers: map![&s.e, (Signer::External(s.verifier.clone(), by.key_data(&s.e)), sig)], context_rule_ids: rules }
}

fn check(s: &Setup, hash: &BytesN<32>, p: AuthPayload) -> Result<(), ()> {
    s.e.try_invoke_contract_check_auth::<SmartAccountError>(&s.account, hash, p.into_val(&s.e), &vec![&s.e, context(&s.e)])
        .map_err(|_| ())
}

#[test]
fn the_owner_passkey_authorizes() {
    let s = setup();
    let hash = BytesN::random(&s.e);
    assert!(check(&s, &hash, payload(&s, &s.passkey, &hash, vec![&s.e, 0])).is_ok());
    assert_eq!(PasskeyAccountClient::new(&s.e, &s.account).get_context_rules_count(), 1);
}

#[test]
fn a_signature_for_another_payload_does_not() {
    let s = setup();
    let p = payload(&s, &s.passkey, &BytesN::random(&s.e), vec![&s.e, 0]);
    assert!(check(&s, &BytesN::random(&s.e), p).is_err());
}

#[test]
fn another_passkey_does_not() {
    let s = setup();
    let hash = BytesN::random(&s.e);
    assert!(check(&s, &hash, payload(&s, &SoftPasskey::new(12), &hash, vec![&s.e, 0])).is_err());
}

#[test]
fn a_signature_is_bound_to_its_account() {
    let s = setup();
    let other = s.e.register(PasskeyAccount, (s.verifier.clone(), s.passkey.key_data(&s.e)));
    let hash = BytesN::random(&s.e);
    let p = payload(&s, &s.passkey, &hash, vec![&s.e, 0]);
    let r = s.e.try_invoke_contract_check_auth::<SmartAccountError>(&other, &hash, p.into_val(&s.e), &vec![&s.e, context(&s.e)]);
    assert!(r.is_err());
    let _ = ToXdr::to_xdr(hash, &s.e);
}
