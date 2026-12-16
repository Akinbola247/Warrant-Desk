//! # Warrant Desk WebAuthn verifier
//!
//! Verifies passkey (secp256r1 WebAuthn) signatures for smart accounts, as an
//! OpenZeppelin `Verifier`: stateless, not upgradeable, shared by every
//! account. Key data is the 65-byte uncompressed public key, optionally
//! followed by the credential id so a client can find its credential from
//! the chain. Signature data is the XDR of `WebAuthnSigData`.
#![no_std]

use soroban_sdk::{contract, contracterror, contractimpl, panic_with_error, xdr::FromXdr, Bytes, BytesN, Env, Vec};
use stellar_accounts::verifiers::webauthn::{self, WebAuthnSigData};

#[cfg(test)]
mod test;
#[cfg(any(test, feature = "testutils"))]
pub mod passkey_test_util;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum WebAuthnVerifierError {
    SignatureDataInvalid = 500,
}

#[contract]
pub struct WebAuthnVerifier;

#[contractimpl]
impl WebAuthnVerifier {
    /// Checks `sig_data` over `hash` (the smart account's auth digest).
    /// Panics on a malformed or wrong signature.
    pub fn verify(e: &Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        let key: BytesN<65> = webauthn::canonicalize_key(e, &key_data).try_into().unwrap();
        let sig = WebAuthnSigData::from_xdr(e, &sig_data)
            .unwrap_or_else(|_| panic_with_error!(e, WebAuthnVerifierError::SignatureDataInvalid));
        webauthn::verify(e, &hash, &key, &sig)
    }

    pub fn canonicalize_key(e: &Env, key_data: Bytes) -> Bytes {
        webauthn::canonicalize_key(e, &key_data)
    }

    pub fn batch_canonicalize_key(e: &Env, key_data: Vec<Bytes>) -> Vec<Bytes> {
        webauthn::batch_canonicalize_key(e, &key_data)
    }
}
