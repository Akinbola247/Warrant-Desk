//! # Warrant Desk passkey account
//!
//! The on-chain account of a holder, a business or an authority: an
//! OpenZeppelin smart account whose `owner` rule is a passkey, verified by
//! the shared WebAuthn verifier. The owner can add more passkeys (another
//! device, another officer of an organization), add rules scoped to one
//! contract, or attach policies. No operator key can act for the account:
//! fees are sponsored, authority never is.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    vec, Address, Bytes, BytesN, Env, Map, String, Symbol, Val, Vec,
};
use stellar_accounts::smart_account::{
    add_context_rule, do_check_auth, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, ExecutionEntryPoint, Signer, SmartAccount,
    SmartAccountError,
};

#[cfg(test)]
mod test;

#[contract]
pub struct PasskeyAccount;

#[contractimpl]
impl PasskeyAccount {
    /// Creates the account with one passkey in a `Default` rule named `owner`.
    pub fn __constructor(e: &Env, verifier: Address, key: Bytes) {
        add_context_rule(
            e,
            &ContextRuleType::Default,
            &String::from_str(e, "owner"),
            None,
            &vec![e, Signer::External(verifier, key)],
            &Map::new(e),
        );
    }
}

#[contractimpl]
impl CustomAccountInterface for PasskeyAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), SmartAccountError> {
        do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

#[contractimpl(contracttrait)]
impl SmartAccount for PasskeyAccount {}

#[contractimpl(contracttrait)]
impl ExecutionEntryPoint for PasskeyAccount {}
