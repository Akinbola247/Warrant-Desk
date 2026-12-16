//! A software passkey for tests: signs the way a browser authenticator does.
extern crate std;
use p256::ecdsa::{signature::Signer as _, Signature, SigningKey};
use soroban_sdk::{xdr::ToXdr, Bytes, BytesN, Env};
use std::{format, string::String, vec::Vec};
use stellar_accounts::verifiers::webauthn::WebAuthnSigData;

pub struct SoftPasskey {
    pub key: SigningKey,
}

fn b64url(data: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |a, (i, b)| a | (*b as u32) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

impl SoftPasskey {
    pub fn new(seed: u8) -> Self {
        Self { key: SigningKey::from_bytes(&[seed; 32].into()).unwrap() }
    }

    /// 65-byte uncompressed key followed by a credential id.
    pub fn key_data(&self, e: &Env) -> Bytes {
        let point = self.key.verifying_key().to_encoded_point(false);
        let mut b = Bytes::from_slice(e, point.as_bytes());
        b.extend_from_slice(b"credential-id");
        b
    }

    /// XDR of `WebAuthnSigData` over `digest`, with the given authenticator flags.
    pub fn sign(&self, e: &Env, digest: &BytesN<32>, flags: u8) -> Bytes {
        let client = format!(
            r#"{{"type":"webauthn.get","challenge":"{}","origin":"https://app.warrantdesk.example","crossOrigin":false}}"#,
            b64url(&digest.to_array())
        );
        let mut auth: Vec<u8> = [7u8; 32].to_vec();
        auth.push(flags);
        auth.extend_from_slice(&[0, 0, 0, 1]);
        let client_hash = <sha2::Sha256 as sha2::Digest>::digest(client.as_bytes());
        let mut msg = auth.clone();
        msg.extend_from_slice(&client_hash);
        let sig: Signature = self.key.sign(&msg);
        let sig = sig.normalize_s().unwrap_or(sig);
        WebAuthnSigData {
            signature: BytesN::from_array(e, &sig.to_bytes().into()),
            authenticator_data: Bytes::from_slice(e, &auth),
            client_data: Bytes::from_slice(e, client.as_bytes()),
        }
        .to_xdr(e)
    }
}
