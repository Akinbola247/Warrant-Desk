//! # Warrant Desk verifier
//!
//! UltraHonk verification keys for the three circuits Warrant Desk uses —
//! register, withdraw and transfer — fixed at deployment. There is no way to
//! add, replace or remove a key afterwards: a wrong key would accept forged
//! proofs, so the only safe key is one nobody can change. Circuits Warrant
//! Desk does not use (spender transfer, set spender, clawback) have no key, so
//! proofs for them never verify.
//!
//! The keys are OpenZeppelin's pinned `circuits/vks/*.vk.bin`, which this
//! project rebuilds byte for byte with nargo 1.0.0-beta.11 and bb 0.87.0.
#![no_std]

use soroban_sdk::{contract, contracterror, contractimpl, panic_with_error, Address, Bytes, Env};
use stellar_confidential::verifier::{storage as verifier, CircuitType, ConfidentialVerifier};

#[cfg(test)]
mod test;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum WdVerifierError {
    KeysAreImmutable = 400,
}

#[contract]
pub struct WarrantDeskVerifier;

#[contractimpl]
impl WarrantDeskVerifier {
    pub fn __constructor(e: &Env, register: Bytes, withdraw: Bytes, transfer: Bytes) {
        verifier::register_verification_key(e, CircuitType::Register, &register);
        verifier::register_verification_key(e, CircuitType::Withdraw, &withdraw);
        verifier::register_verification_key(e, CircuitType::Transfer, &transfer);
    }
}

#[contractimpl(contracttrait)]
impl ConfidentialVerifier for WarrantDeskVerifier {
    fn register_verification_key(e: &Env, _circuit_type: CircuitType, _vk: Bytes, _operator: Address) {
        panic_with_error!(e, WdVerifierError::KeysAreImmutable)
    }

    fn update_verification_key(e: &Env, _circuit_type: CircuitType, _vk: Bytes, _operator: Address) {
        panic_with_error!(e, WdVerifierError::KeysAreImmutable)
    }
}
