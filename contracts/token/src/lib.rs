//! # Warrant Desk confidential USDC
//!
//! An OpenZeppelin [`ConfidentialToken`] over a SEP-41 underlying (USDC),
//! wired with [`WarrantDeskHooks`]:
//!
//! - **Fails closed.** Every operation requires a compliance configuration
//!   with a policy contract. Without one, every entry point reverts.
//! - **Designated auditor.** `register` only accepts the deployment's
//!   auditor id. That auditor key is held 2-of-3 by the custodian council, so
//!   no single party, the operator included, can decrypt an account.
//! - **Eligibility.** Every named account must pass the policy
//!   (`wd-policy`: verified by KYC/KYB and not denied) and not be frozen.
//! - **Tier limits.** Deposits (public → confidential) count against the
//!   credited account's monthly limit; withdrawals (confidential → public)
//!   against the debited account's. Those amounts are public, so the chain can
//!   enforce them. Transfer amounts are hidden and are not limited on-chain.
//! - **No spenders.** Delegated spending is disabled in this deployment.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error,
    symbol_short, Address, Bytes, Env, Symbol, Vec,
};
use stellar_access::access_control::{self as access_control, AccessControl};
use stellar_confidential::{
    compliance::{storage as compliance, ComplianceConfig, ComplianceHooks, ConfidentialCompliance},
    storage as confidential, Hooks, RegisterPayload, SetSpenderPayload, SpenderTransferPayload,
    TransferPayload, WithdrawPayload, ConfidentialToken, ConfidentialAccount, SpenderDelegation,
};
use stellar_macros::only_role;

#[cfg(test)]
mod test;

pub const FREEZER_ROLE: Symbol = symbol_short!("freezer");
pub const CONFIG_ROLE: Symbol = symbol_short!("config");

const DAY_SECS: u64 = 86_400;
const DAY_LEDGERS: u32 = 17_280;

/// The extra policy view the token needs beyond `is_authorized`.
#[contractclient(name = "WdPolicyClient")]
pub trait WdPolicy {
    fn monthly_limit(e: Env, account: Address) -> Option<i128>;
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Flow {
    In = 0,
    Out = 1,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    DesignatedAuditor,
    /// Value moved across the boundary by an account in one calendar month.
    Usage(Address, u32, Flow),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum TokenError {
    AuditorNotApproved = 200,
    PolicyRequired = 201,
    MonthlyLimitExceeded = 202,
    SpendersDisabled = 203,
}

/// Calendar month index (year * 12 + month0) of a unix timestamp, UTC.
pub fn month_index(ts: u64) -> u32 {
    // Howard Hinnant's civil_from_days.
    let z = (ts / DAY_SECS) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    (y * 12 + (m - 1)) as u32
}

fn config(e: &Env) -> ComplianceConfig {
    match compliance::compliance_config(e) {
        Some(c) if c.policy.is_some() => c,
        _ => panic_with_error!(e, TokenError::PolicyRequired),
    }
}

fn gate(e: &Env, account: &Address) {
    compliance::gate_account(e, account, &config(e));
}

fn charge(e: &Env, account: &Address, flow: Flow, amount: i128) {
    let policy = config(e).policy.unwrap();
    let limit = WdPolicyClient::new(e, &policy).monthly_limit(account);
    // Usage is counted for every account, so a downgrade mid-month is
    // measured against what has already moved that month.
    let key = DataKey::Usage(account.clone(), month_index(e.ledger().timestamp()), flow);
    let used: i128 = e.storage().temporary().get(&key).unwrap_or(0);
    let next = used.checked_add(amount).unwrap_or(i128::MAX);
    if limit.is_some_and(|l| next > l) {
        panic_with_error!(e, TokenError::MonthlyLimitExceeded);
    }
    e.storage().temporary().set(&key, &next);
    // Keep the counter for the rest of the month.
    e.storage().temporary().extend_ttl(&key, 32 * DAY_LEDGERS, 32 * DAY_LEDGERS);
}

pub struct WarrantDeskHooks;

impl Hooks for WarrantDeskHooks {
    fn on_register(e: &Env, account: &Address, auditor_id: u32, payload: &RegisterPayload) {
        let designated: u32 = e.storage().instance().get(&DataKey::DesignatedAuditor).unwrap();
        if auditor_id != designated {
            panic_with_error!(e, TokenError::AuditorNotApproved);
        }
        let _ = config(e);
        ComplianceHooks::on_register(e, account, auditor_id, payload);
    }

    fn on_deposit(e: &Env, from: &Address, to: &Address, amount: i128) {
        gate(e, from);
        gate(e, to);
        charge(e, to, Flow::In, amount);
    }

    fn on_merge(e: &Env, account: &Address) {
        gate(e, account);
    }

    fn on_withdraw(e: &Env, from: &Address, to: &Address, amount: i128, _payload: &WithdrawPayload) {
        gate(e, from);
        gate(e, to);
        charge(e, from, Flow::Out, amount);
    }

    fn on_transfer(e: &Env, from: &Address, to: &Address, _payload: &TransferPayload) {
        gate(e, from);
        gate(e, to);
    }

    fn on_spender_transfer(e: &Env, _s: &Address, _f: &Address, _t: &Address, _p: &SpenderTransferPayload) {
        panic_with_error!(e, TokenError::SpendersDisabled);
    }

    fn on_set_spender(e: &Env, _a: &Address, _s: &Address, _l: u32, _p: &SetSpenderPayload) {
        panic_with_error!(e, TokenError::SpendersDisabled);
    }

    fn on_revoke_spender(e: &Env, account: &Address, _spender: &Address) {
        gate(e, account);
    }
}

#[contract]
pub struct WarrantDeskToken;

#[contractimpl]
impl WarrantDeskToken {
    /// * `admin` - access-control admin (grants `freezer` and `config`).
    /// * `underlying_asset` - the USDC Stellar Asset Contract.
    /// * `verifier`, `auditor` - the OpenZeppelin verifier and auditor registries.
    /// * `auditor_id` - the council's threshold auditor key in `auditor`.
    /// * `policy` - the `wd-policy` contract.
    /// * `compliance_desk` - the operator address allowed to freeze.
    pub fn __constructor(
        e: &Env,
        admin: Address,
        underlying_asset: Address,
        verifier: Address,
        auditor: Address,
        auditor_id: u32,
        policy: Address,
        compliance_desk: Address,
    ) {
        confidential::set_underlying_asset(e, &underlying_asset);
        confidential::set_verifier(e, &verifier);
        confidential::set_auditor(e, &auditor);
        confidential::set_address_as_field_element(e);
        e.storage().instance().set(&DataKey::DesignatedAuditor, &auditor_id);
        access_control::set_admin(e, &admin);
        access_control::grant_role_no_auth(e, &compliance_desk, &FREEZER_ROLE, &admin);
        access_control::grant_role_no_auth(e, &admin, &CONFIG_ROLE, &admin);
        compliance::set_compliance_config(e, &ComplianceConfig { policy: Some(policy), sac_passthrough: false });
    }

    pub fn designated_auditor(e: &Env) -> u32 {
        e.storage().instance().get(&DataKey::DesignatedAuditor).unwrap()
    }

    /// Value `account` moved across the boundary this month in direction `flow`.
    pub fn month_usage(e: &Env, account: Address, flow: Flow) -> i128 {
        let key = DataKey::Usage(account, month_index(e.ledger().timestamp()), flow);
        e.storage().temporary().get(&key).unwrap_or(0)
    }
}

#[contractimpl(contracttrait)]
impl ConfidentialToken for WarrantDeskToken {
    type Hooks = WarrantDeskHooks;
}

#[contractimpl(contracttrait)]
impl ConfidentialCompliance for WarrantDeskToken {
    #[only_role(operator, "freezer")]
    fn freeze(e: &Env, account: Address, operator: Address) {
        compliance::freeze(e, &account);
    }

    #[only_role(operator, "freezer")]
    fn unfreeze(e: &Env, account: Address, operator: Address) {
        compliance::unfreeze(e, &account);
    }

    /// The policy can be replaced but never removed.
    #[only_role(operator, "config")]
    fn set_compliance_config(e: &Env, config: ComplianceConfig, operator: Address) {
        if config.policy.is_none() {
            panic_with_error!(e, TokenError::PolicyRequired);
        }
        compliance::set_compliance_config(e, &config);
    }
}

#[contractimpl(contracttrait)]
impl AccessControl for WarrantDeskToken {}

// Keep the imports the trait macros expand into resolvable.
#[allow(dead_code)]
fn _types(_: Bytes, _: Vec<u32>, _: ConfidentialAccount, _: SpenderDelegation) {}
