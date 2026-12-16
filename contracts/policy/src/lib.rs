//! # Warrant Desk policy
//!
//! The eligibility gate for Warrant Desk confidential USDC. The token calls
//! `is_authorized(account, token)` on every operation. An address that is not
//! on the deny list may hold a balance. Until it is verified it is on the open
//! tier: 500 USDC a month in and the same out. Verification raises that to the
//! basic or full tier. A revoked verification does not fall back to the open
//! tier.
//!
//! What is stored per address is deliberately small and public:
//! - whether it is a person or a business,
//! - its verification tier (basic or full),
//! - its country of residence or registration (ISO 3166-1 alpha-2).
//!
//! The country is public on purpose: the warrant registry uses it to make sure
//! only that country's accredited authorities can ever file a warrant about the
//! address. Names, documents and every other identity attribute stay with the
//! operator, off-chain.
//!
//! The tier sets a monthly limit on value crossing the public/confidential
//! boundary (deposits and withdrawals). Those are the only amounts the chain
//! can see, so they are the only ones it can limit.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    symbol_short, Address, Env, String, Symbol, Vec,
};
use stellar_access::access_control::{self as access_control, AccessControl};
use stellar_macros::only_role;

#[cfg(test)]
mod test;

/// Role held by the operator's identity-verification service.
pub const KYC_ROLE: Symbol = symbol_short!("kyc");
/// Role held by the operator's compliance desk (deny list).
pub const DENY_ROLE: Symbol = symbol_short!("deny");
/// Role allowed to change tier limits.
pub const LIMITS_ROLE: Symbol = symbol_short!("limits");

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 120 * DAY_LEDGERS;

/// Monthly add and withdraw allowance for an account that has never been
/// verified, in the token's base units (500 USDC at 7 decimals).
pub const OPEN_MONTHLY: i128 = 5_000_000_000;

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PartyKind {
    Person = 0,
    Business = 1,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Tier {
    /// Identity document, liveness and screening passed; no proof of address.
    Basic = 0,
    /// Basic plus proof of address (person) or full KYB (business).
    Full = 1,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Verification {
    pub kind: PartyKind,
    pub tier: Tier,
    /// ISO 3166-1 alpha-2, upper case, e.g. "NG".
    pub country: Symbol,
    pub verified_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Limits {
    /// Monthly limit for basic tier, in the token's base units.
    pub basic_monthly: i128,
    /// Monthly limit for full tier. `None` means no limit.
    pub full_monthly: Option<i128>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Verification(Address),
    /// The last verification of an account whose verification was revoked.
    /// Kept so its jurisdiction is still known to the warrant registry.
    Former(Address),
    Denied(Address),
    Limits,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PolicyError {
    InvalidCountry = 100,
    NotVerified = 101,
    InvalidLimits = 102,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountVerified {
    #[topic]
    pub account: Address,
    pub kind: PartyKind,
    pub tier: Tier,
    pub country: Symbol,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VerificationRevoked {
    #[topic]
    pub account: Address,
    pub reason: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountDenied {
    #[topic]
    pub account: Address,
    pub reason: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountUndenied {
    #[topic]
    pub account: Address,
    pub reason: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LimitsChanged {
    pub basic_monthly: i128,
    pub full_monthly: Option<i128>,
}

/// Parses an ISO 3166-1 alpha-2 code: exactly two upper-case ASCII letters.
fn parse_country(e: &Env, c: &String) -> Symbol {
    if c.len() != 2 {
        panic_with_error!(e, PolicyError::InvalidCountry);
    }
    let mut buf = [0u8; 2];
    c.copy_into_slice(&mut buf);
    if !buf.iter().all(|b| b.is_ascii_uppercase()) {
        panic_with_error!(e, PolicyError::InvalidCountry);
    }
    // Two upper-case ASCII letters are valid UTF-8 and valid Symbol chars.
    Symbol::new(e, core::str::from_utf8(&buf).unwrap())
}

#[contract]
pub struct PolicyContract;

#[contractimpl]
impl PolicyContract {
    pub fn __constructor(e: &Env, admin: Address, kyc_service: Address, compliance_desk: Address, limits: Limits) {
        access_control::set_admin(e, &admin);
        access_control::grant_role_no_auth(e, &kyc_service, &KYC_ROLE, &admin);
        access_control::grant_role_no_auth(e, &compliance_desk, &DENY_ROLE, &admin);
        access_control::grant_role_no_auth(e, &admin, &LIMITS_ROLE, &admin);
        Self::write_limits(e, &limits);
    }

    /// Records a successful identity check. Called by the operator's identity
    /// service after the KYC/KYB provider approves the applicant. Calling it
    /// again updates tier or country (e.g. after proof of address).
    #[only_role(operator, "kyc")]
    pub fn set_verified(e: &Env, account: Address, kind: PartyKind, tier: Tier, country: String, operator: Address) {
        let country = parse_country(e, &country);
        let v = Verification { kind, tier, country: country.clone(), verified_at: e.ledger().timestamp() };
        let key = DataKey::Verification(account.clone());
        e.storage().persistent().set(&key, &v);
        e.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        e.storage().persistent().remove(&DataKey::Former(account.clone()));
        AccountVerified { account, kind, tier, country }.publish(e);
    }

    /// Removes a verification, e.g. when a document expires or a review is
    /// overturned. The account can no longer send, receive, deposit or withdraw.
    #[only_role(operator, "kyc")]
    pub fn revoke(e: &Env, account: Address, reason: String, operator: Address) {
        let key = DataKey::Verification(account.clone());
        let v: Verification =
            e.storage().persistent().get(&key).unwrap_or_else(|| panic_with_error!(e, PolicyError::NotVerified));
        e.storage().persistent().remove(&key);
        let former = DataKey::Former(account.clone());
        e.storage().persistent().set(&former, &v);
        e.storage().persistent().extend_ttl(&former, TTL_THRESHOLD, TTL_EXTEND);
        VerificationRevoked { account, reason }.publish(e);
    }

    /// Adds an address to the deny list. Takes effect immediately. The reason
    /// is public.
    #[only_role(operator, "deny")]
    pub fn deny(e: &Env, account: Address, reason: String, operator: Address) {
        let key = DataKey::Denied(account.clone());
        e.storage().persistent().set(&key, &reason);
        e.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        AccountDenied { account, reason }.publish(e);
    }

    #[only_role(operator, "deny")]
    pub fn undeny(e: &Env, account: Address, reason: String, operator: Address) {
        e.storage().persistent().remove(&DataKey::Denied(account.clone()));
        AccountUndenied { account, reason }.publish(e);
    }

    #[only_role(operator, "limits")]
    pub fn set_limits(e: &Env, limits: Limits, operator: Address) {
        Self::write_limits(e, &limits);
    }

    // ------------------------------------------------------------ views

    pub fn verification(e: &Env, account: Address) -> Option<Verification> {
        e.storage().persistent().get(&DataKey::Verification(account))
    }

    /// The jurisdiction of an account that is, or was, verified. The warrant
    /// registry uses it to keep every warrant inside the subject's country.
    pub fn country_of(e: &Env, account: Address) -> Option<Symbol> {
        let p = e.storage().persistent();
        p.get::<_, Verification>(&DataKey::Verification(account.clone()))
            .or_else(|| p.get(&DataKey::Former(account)))
            .map(|v| v.country)
    }

    pub fn deny_reason(e: &Env, account: Address) -> Option<String> {
        e.storage().persistent().get(&DataKey::Denied(account))
    }

    pub fn limits(e: &Env) -> Limits {
        e.storage().instance().get(&DataKey::Limits).unwrap()
    }

    /// Monthly cash-in / cash-out limit for `account`. `None` = unlimited.
    /// An account that was never verified gets [`OPEN_MONTHLY`]. A revoked
    /// account panics with `NotVerified`: losing verification is not the open tier.
    pub fn monthly_limit(e: &Env, account: Address) -> Option<i128> {
        let stored: Option<Verification> = e.storage().persistent().get(&DataKey::Verification(account.clone()));
        if let Some(v) = stored {
            let l = Self::limits(e);
            return match v.tier {
                Tier::Basic => Some(l.basic_monthly),
                Tier::Full => l.full_monthly,
            };
        }
        if e.storage().persistent().has(&DataKey::Former(account)) {
            panic_with_error!(e, PolicyError::NotVerified);
        }
        Some(OPEN_MONTHLY)
    }

    /// The gate the confidential token calls. Denied and revoked accounts are
    /// refused. Everyone else may move value, within `monthly_limit`.
    pub fn is_authorized(e: Env, account: Address, _token: Address) -> bool {
        if e.storage().persistent().has(&DataKey::Denied(account.clone())) {
            return false;
        }
        let key = DataKey::Verification(account.clone());
        if e.storage().persistent().has(&key) {
            // Keep the record of an active account alive.
            e.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
            return true;
        }
        !e.storage().persistent().has(&DataKey::Former(account))
    }

    fn write_limits(e: &Env, limits: &Limits) {
        if limits.basic_monthly <= 0 || limits.full_monthly.is_some_and(|f| f < limits.basic_monthly) {
            panic_with_error!(e, PolicyError::InvalidLimits);
        }
        e.storage().instance().set(&DataKey::Limits, limits);
        LimitsChanged { basic_monthly: limits.basic_monthly, full_monthly: limits.full_monthly }.publish(e);
    }
}

#[contractimpl(contracttrait)]
impl AccessControl for PolicyContract {}
