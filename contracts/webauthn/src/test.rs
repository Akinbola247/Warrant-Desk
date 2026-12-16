extern crate std;
use crate::{passkey_test_util::SoftPasskey, WebAuthnVerifier, WebAuthnVerifierClient};
use soroban_sdk::{Bytes, BytesN, Env};

fn setup() -> (Env, WebAuthnVerifierClient<'static>) {
    let e = Env::default();
    let id = e.register(WebAuthnVerifier, ());
    (e.clone(), WebAuthnVerifierClient::new(&e, &id))
}

#[test]
fn accepts_a_passkey_signature_over_the_digest() {
    let (e, v) = setup();
    let pk = SoftPasskey::new(3);
    let digest = BytesN::from_array(&e, &[9u8; 32]);
    let sig = pk.sign(&e, &digest, 0x05);
    assert!(v.verify(&digest.clone().into(), &pk.key_data(&e), &sig));
    assert_eq!(v.canonicalize_key(&pk.key_data(&e)).len(), 65);
}

#[test]
fn rejects_another_digest() {
    let (e, v) = setup();
    let pk = SoftPasskey::new(3);
    let sig = pk.sign(&e, &BytesN::from_array(&e, &[9u8; 32]), 0x05);
    let other: Bytes = BytesN::from_array(&e, &[8u8; 32]).into();
    assert!(v.try_verify(&other, &pk.key_data(&e), &sig).is_err());
}

#[test]
fn rejects_another_key() {
    let (e, v) = setup();
    let digest = BytesN::from_array(&e, &[9u8; 32]);
    let sig = SoftPasskey::new(3).sign(&e, &digest, 0x05);
    assert!(v.try_verify(&digest.into(), &SoftPasskey::new(4).key_data(&e), &sig).is_err());
}

#[test]
fn requires_user_verification() {
    let (e, v) = setup();
    let pk = SoftPasskey::new(3);
    let digest = BytesN::from_array(&e, &[9u8; 32]);
    let sig = pk.sign(&e, &digest, 0x01);
    assert!(v.try_verify(&digest.into(), &pk.key_data(&e), &sig).is_err());
}
