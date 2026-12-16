extern crate std;

use soroban_sdk::{testutils::Address as _, Address, Bytes, Env};
use stellar_confidential::verifier::CircuitType;

use crate::{WarrantDeskVerifier, WarrantDeskVerifierClient};

const VKS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../circuits/oz/vks");

fn vk(e: &Env, name: &str) -> Bytes {
    Bytes::from_slice(e, &std::fs::read(std::format!("{VKS}/{name}.vk.bin")).unwrap())
}

fn setup(e: &Env) -> WarrantDeskVerifierClient<'_> {
    let id = e.register(WarrantDeskVerifier, (vk(e, "register"), vk(e, "withdraw"), vk(e, "transfer")));
    WarrantDeskVerifierClient::new(e, &id)
}

#[test]
fn keys_are_fixed_at_deployment() {
    let e = Env::default();
    e.mock_all_auths();
    let v = setup(&e);
    assert_eq!(v.get_verification_key(&CircuitType::Transfer), vk(&e, "transfer"));
    let op = Address::generate(&e);
    assert!(v.try_update_verification_key(&CircuitType::Transfer, &vk(&e, "register"), &op).is_err());
    assert!(v.try_register_verification_key(&CircuitType::Clawback, &vk(&e, "clawback"), &op).is_err());
}

#[test]
fn unused_circuits_have_no_key() {
    let e = Env::default();
    let v = setup(&e);
    assert!(v.try_get_verification_key(&CircuitType::SpenderTransfer).is_err());
    assert!(v.try_get_verification_key(&CircuitType::SetSpender).is_err());
}
