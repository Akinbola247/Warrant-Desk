//! # Warrant Desk team policy
//!
//! An OpenZeppelin smart-account policy for an organization's account. It is
//! installed on the account's `owner` rule, the rule every account is created
//! with, which holds the creator's passkey. Other officers join that rule as
//! [`Signer::Delegated`] signers: their own passkey accounts, so whatever
//! passkey their own account trusts is what signs for the organization. This
//! policy then decides, for each call the account authorizes:
//!
//! - **Who counts.** The signers on the rule when the policy was installed
//!   are admins: the creator. Every signer added since is a member, who counts
//!   until the end of their access (a ledger sequence) if they have one.
//!   However many admin signers sign, they count as one person.
//! - **Routine calls** (moving money into the account's own balance, signing
//!   in to a bank anchor) need one person.
//! - **Calls to the organization's contracts** (paying, withdrawing) need
//!   `threshold` people. A threshold of 1 lets any officer act alone.
//! - **Anything else**, including changes to the account itself and to this
//!   policy, needs an admin, plus enough others to meet the threshold if that
//!   many people still have access.
//!
//! Members are added and removed on the account itself (`add_signer`,
//! `remove_signer` on the rule). The end of a member's access and the
//! threshold are set here, by the account through its `execute`: the policy
//! never calls the account, which is on the call stack whenever it is asked.
#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address, Env,
    Map, Symbol, TryFromVal, Vec,
};
use stellar_accounts::smart_account::{ContextRule, Signer};

#[cfg(test)]
mod test;

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 120 * DAY_LEDGERS;

/// Most people a payment can need: a rule holds at most 15 signers.
pub const MAX_THRESHOLD: u32 = 15;

/// A call one person may make even when payments need more.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Routine {
    pub contract: Address,
    pub fn_name: Symbol,
    /// When set, the call's second argument (`to` in a deposit, a withdrawal
    /// or a transfer) must be this address.
    pub to: Option<Address>,
}

/// What the account installs the policy with.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TeamParams {
    /// People needed for a call to one of `scope`. Must be 1 at install: the
    /// creator is the only person yet.
    pub threshold: u32,
    /// The contracts officers act on.
    pub scope: Vec<Address>,
    pub routine: Vec<Routine>,
}

/// The policy's state for one rule of one account.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Team {
    pub threshold: u32,
    pub scope: Vec<Address>,
    pub routine: Vec<Routine>,
    /// The signers on the rule at install.
    pub admins: Vec<Signer>,
    /// The last ledger of a member's access; a member not here has no end.
    pub ends: Map<Signer, u32>,
}

#[contracttype]
enum Key {
    Team(Address, u32),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum TeamError {
    NotInstalled = 4300,
    AlreadyInstalled = 4301,
    /// A threshold of 0, or more than a rule can hold.
    BadThreshold = 4302,
    /// Fewer people signed than the call needs.
    NotEnoughApprovals = 4303,
    /// The call changes the account, or reaches outside the organization's contracts.
    AdminRequired = 4304,
    /// No one who counts signed.
    NoSigner = 4305,
    /// Admins' access does not end.
    AdminHasNoEnd = 4306,
    /// An end of access that has already passed.
    PastEnd = 4307,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TeamAccessEnds {
    #[topic]
    pub account: Address,
    pub context_rule_id: u32,
    pub signer: Signer,
    /// None: their access no longer ends.
    pub valid_until: Option<u32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TeamThresholdSet {
    #[topic]
    pub account: Address,
    pub context_rule_id: u32,
    pub threshold: u32,
}

#[contract]
pub struct TeamPolicy;

fn load(e: &Env, account: &Address, rule: u32) -> Team {
    let key = Key::Team(account.clone(), rule);
    let team: Team = e.storage().persistent().get(&key).unwrap_or_else(|| panic_with_error!(e, TeamError::NotInstalled));
    e.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    team
}

fn save(e: &Env, account: &Address, rule: u32, team: &Team) {
    let key = Key::Team(account.clone(), rule);
    e.storage().persistent().set(&key, team);
    e.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

fn has_access(team: &Team, signer: &Signer, now: u32) -> bool {
    team.ends.get(signer.clone()).is_none_or(|until| until >= now)
}

/// Members on the rule whose access has not ended, plus the creator.
fn people_with_access(team: &Team, rule: &ContextRule, now: u32) -> u32 {
    1 + rule.signers.iter().filter(|s| !team.admins.contains(s) && has_access(team, s, now)).count() as u32
}

fn is_routine(e: &Env, team: &Team, c: &ContractContext) -> bool {
    team.routine.iter().any(|r| {
        r.contract == c.contract
            && r.fn_name == c.fn_name
            && match &r.to {
                None => true,
                Some(to) => c.args.get(1).and_then(|v| Address::try_from_val(e, &v).ok()).as_ref() == Some(to),
            }
    })
}

#[contractimpl]
impl TeamPolicy {
    // ------------------------------------------------------------ the policy interface

    /// Called by the account when the policy is added to one of its rules.
    /// The rule's signers at this moment are the admins.
    pub fn install(e: Env, install_params: TeamParams, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        let key = Key::Team(smart_account.clone(), context_rule.id);
        if e.storage().persistent().has(&key) {
            panic_with_error!(&e, TeamError::AlreadyInstalled);
        }
        if install_params.threshold != 1 {
            panic_with_error!(&e, TeamError::BadThreshold);
        }
        let team = Team {
            threshold: 1,
            scope: install_params.scope,
            routine: install_params.routine,
            admins: context_rule.signers,
            ends: Map::new(&e),
        };
        save(&e, &smart_account, context_rule.id, &team);
        TeamThresholdSet { account: smart_account, context_rule_id: context_rule.id, threshold: 1 }.publish(&e);
    }

    /// Called by the account when the policy, or its rule, is removed. The
    /// account removes the policy even if this fails, so it never refuses.
    /// Members left on the rule stay there as signers, and a rule without a
    /// policy needs every one of its signers: remove the members first.
    pub fn uninstall(e: Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        e.storage().persistent().remove(&Key::Team(smart_account, context_rule.id));
    }

    /// Called by the account for each context its rule authorizes, with the
    /// rule's signers whose signatures it has already verified.
    pub fn enforce(e: Env, context: Context, authenticated_signers: Vec<Signer>, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        let team = load(&e, &smart_account, context_rule.id);
        let now = e.ledger().sequence();
        let mut admin = false;
        let mut members = 0u32;
        for s in authenticated_signers.iter() {
            if team.admins.contains(&s) {
                admin = true;
            } else if has_access(&team, &s, now) {
                members += 1;
            }
        }
        let people = members + admin as u32;
        if people == 0 {
            panic_with_error!(&e, TeamError::NoSigner);
        }
        let admin_call = || {
            if !admin {
                panic_with_error!(&e, TeamError::AdminRequired);
            }
            // If people have lost access since the threshold was set, the
            // creator, with whoever is left, can still change the account.
            if people < team.threshold.min(people_with_access(&team, &context_rule, now)) {
                panic_with_error!(&e, TeamError::NotEnoughApprovals);
            }
        };
        match &context {
            Context::Contract(c) if c.contract == smart_account => admin_call(),
            Context::Contract(c) if is_routine(&e, &team, c) => {}
            Context::Contract(c) if team.scope.contains(&c.contract) => {
                if people < team.threshold {
                    panic_with_error!(&e, TeamError::NotEnoughApprovals);
                }
            }
            _ => admin_call(),
        }
    }

    // ------------------------------------------------------------ managing the team, through the account's `execute`

    /// Sets the last ledger of a member's access, or with none, lets it run
    /// on. May be set before the member is added to the rule, so that their
    /// access is limited from the moment it starts.
    pub fn set_end(e: Env, account: Address, context_rule_id: u32, signer: Signer, valid_until: Option<u32>) {
        account.require_auth();
        let mut team = load(&e, &account, context_rule_id);
        if team.admins.contains(&signer) {
            panic_with_error!(&e, TeamError::AdminHasNoEnd);
        }
        match valid_until {
            Some(until) if until < e.ledger().sequence() => panic_with_error!(&e, TeamError::PastEnd),
            Some(until) => team.ends.set(signer.clone(), until),
            None => {
                team.ends.remove(signer.clone());
            }
        }
        save(&e, &account, context_rule_id, &team);
        TeamAccessEnds { account, context_rule_id, signer, valid_until }.publish(&e);
    }

    /// How many people a payment needs.
    pub fn set_threshold(e: Env, account: Address, context_rule_id: u32, threshold: u32) {
        account.require_auth();
        let mut team = load(&e, &account, context_rule_id);
        if threshold == 0 || threshold > MAX_THRESHOLD {
            panic_with_error!(&e, TeamError::BadThreshold);
        }
        team.threshold = threshold;
        save(&e, &account, context_rule_id, &team);
        TeamThresholdSet { account, context_rule_id, threshold }.publish(&e);
    }

    /// The team on a rule, if the policy is installed there.
    pub fn team(e: Env, account: Address, context_rule_id: u32) -> Option<Team> {
        e.storage().persistent().get(&Key::Team(account, context_rule_id))
    }
}
