//! # Warrant Desk account factory
//!
//! Deploys passkey accounts at addresses that follow from `(salt, key)`, so
//! the operator knows a user's account address the moment the user creates a
//! passkey, and nobody can take that address with another key. Anyone may
//! deploy (the operator's relayer pays); the result is always controlled by
//! the key alone.
//!
//! The factory does not extend its own TTL per call: code rent is charged on
//! the module's in-memory size, which would make every account cost several
//! XLM. The operator extends the factory's instance and code on a schedule.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, ContractExecutable, Address,
    Bytes, BytesN, Env,
};

#[cfg(test)]
mod test;

#[contracttype]
enum DataKey {
    AccountWasm,
    Verifier,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FactoryError {
    KeyInvalid = 600,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountCreated {
    #[topic]
    pub account: Address,
    pub key: Bytes,
    pub salt: BytesN<32>,
}

#[contract]
pub struct AccountFactory;

fn deploy_salt(e: &Env, salt: &BytesN<32>, key: &Bytes) -> BytesN<32> {
    let mut b = Bytes::from_array(e, &salt.to_array());
    b.append(key);
    e.crypto().sha256(&b).into()
}

#[contractimpl]
impl AccountFactory {
    pub fn __constructor(e: &Env, account_wasm: BytesN<32>, verifier: Address) {
        e.storage().instance().set(&DataKey::AccountWasm, &account_wasm);
        e.storage().instance().set(&DataKey::Verifier, &verifier);
    }

    /// Deploys the account for `key` (65-byte uncompressed P-256 key, then
    /// optionally the credential id) under `salt`.
    pub fn create(e: &Env, salt: BytesN<32>, key: Bytes) -> Address {
        if key.len() < 65 || key.len() > 256 || key.get_unchecked(0) != 0x04 {
            panic_with_error!(e, FactoryError::KeyInvalid);
        }
        let i = e.storage().instance();
        let wasm: BytesN<32> = i.get(&DataKey::AccountWasm).unwrap();
        let verifier: Address = i.get(&DataKey::Verifier).unwrap();
        let account = e
            .deployer()
            .with_current_contract(deploy_salt(e, &salt, &key))
            .deploy_contract(ContractExecutable::Wasm(wasm), (verifier, key.clone()));
        AccountCreated { account: account.clone(), key, salt }.publish(e);
        account
    }

    pub fn address_of(e: &Env, salt: BytesN<32>, key: Bytes) -> Address {
        e.deployer().with_current_contract(deploy_salt(e, &salt, &key)).deployed_address()
    }

    pub fn verifier(e: &Env) -> Address {
        e.storage().instance().get(&DataKey::Verifier).unwrap()
    }

    pub fn account_wasm(e: &Env) -> BytesN<32> {
        e.storage().instance().get(&DataKey::AccountWasm).unwrap()
    }
}
