extern crate std;
use crate::{AccountFactory, AccountFactoryClient};
use soroban_sdk::{testutils::BytesN as _, Bytes, BytesN, Env};
use wd_webauthn::{passkey_test_util::SoftPasskey, WebAuthnVerifier};

mod account {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/wd_account.wasm");
}

fn setup() -> (Env, AccountFactoryClient<'static>) {
    let e = Env::default();
    let verifier = e.register(WebAuthnVerifier, ());
    let wasm = e.deployer().upload_contract_wasm(account::WASM);
    let id = e.register(AccountFactory, (wasm, verifier));
    (e.clone(), AccountFactoryClient::new(&e, &id))
}

#[test]
fn deploys_at_the_predicted_address() {
    let (e, f) = setup();
    let key = SoftPasskey::new(5).key_data(&e);
    let salt = BytesN::from_array(&e, &[0u8; 32]);
    let predicted = f.address_of(&salt, &key);
    assert_eq!(f.create(&salt, &key), predicted);
    let acct = account::Client::new(&e, &predicted);
    assert_eq!(acct.get_context_rules_count(), 1);
    // Another key, or another salt, is another account.
    assert_ne!(f.address_of(&salt, &SoftPasskey::new(6).key_data(&e)), predicted);
    assert_ne!(f.address_of(&BytesN::random(&e), &key), predicted);
    // The same key and salt cannot be deployed twice.
    assert!(f.try_create(&salt, &key).is_err());
}

#[test]
fn rejects_a_malformed_key() {
    let (e, f) = setup();
    let salt = BytesN::from_array(&e, &[0u8; 32]);
    assert!(f.try_create(&salt, &Bytes::from_array(&e, &[4u8; 33])).is_err());
}
