extern crate std;
use crate::{Routine, TeamError, TeamParams, TeamPolicy, TeamPolicyClient};
use soroban_sdk::{
    auth::{Context, ContractContext},
    map, symbol_short,
    testutils::{Address as _, BytesN as _, Ledger, MockAuth, MockAuthInvoke},
    vec, Address, Bytes, BytesN, Env, IntoVal, Symbol, Val, Vec,
};
use stellar_accounts::smart_account::{AuthDigestPreimage, AuthPayload, Signer, SmartAccountError};
use wd_account::{PasskeyAccount, PasskeyAccountClient};
use wd_webauthn::{passkey_test_util::SoftPasskey, WebAuthnVerifier};

struct Setup {
    e: Env,
    verifier: Address,
    account: Address,
    creator: SoftPasskey,
    team: Address,
    token: Address,
    usdc: Address,
    anchor: Address,
}

fn setup() -> Setup {
    let e = Env::default();
    e.ledger().set_sequence_number(1_000);
    let verifier = e.register(WebAuthnVerifier, ());
    let creator = SoftPasskey::new(21);
    let account = e.register(PasskeyAccount, (verifier.clone(), creator.key_data(&e)));
    let team = e.register(TeamPolicy, ());
    let (token, usdc, anchor) = (Address::generate(&e), Address::generate(&e), Address::generate(&e));
    let params = TeamParams {
        threshold: 1,
        scope: vec![&e, token.clone(), usdc.clone(), anchor.clone()],
        routine: vec![
            &e,
            Routine { contract: token.clone(), fn_name: symbol_short!("merge"), to: None },
            Routine { contract: token.clone(), fn_name: symbol_short!("deposit"), to: Some(account.clone()) },
            Routine { contract: token.clone(), fn_name: symbol_short!("withdraw"), to: Some(account.clone()) },
            Routine { contract: usdc.clone(), fn_name: symbol_short!("transfer"), to: Some(token.clone()) },
            Routine { contract: anchor.clone(), fn_name: Symbol::new(&e, "web_auth_verify"), to: None },
        ],
    };
    e.mock_all_auths();
    PasskeyAccountClient::new(&e, &account).add_policy(&0, &team, &params.into_val(&e));
    e.set_auths(&[]);
    Setup { e, verifier, account, creator, team, token, usdc, anchor }
}

impl Setup {
    fn client(&self) -> TeamPolicyClient<'_> {
        TeamPolicyClient::new(&self.e, &self.team)
    }
    fn admin(&self) -> Signer {
        Signer::External(self.verifier.clone(), self.creator.key_data(&self.e))
    }
    /// Runs a management call with the account's authorization mocked.
    fn as_account<T>(&self, f: impl FnOnce(&TeamPolicyClient) -> T) -> T {
        self.e.mock_all_auths();
        let r = f(&self.client());
        self.e.set_auths(&[]);
        r
    }
    /// What the app does: the end of access first, if any, then the signer on the rule.
    fn add(&self, member: &Address, until: Option<u32>) {
        let signer = Signer::Delegated(member.clone());
        if until.is_some() {
            self.as_account(|c| c.set_end(&self.account, &0, &signer, &until));
        }
        self.e.mock_all_auths();
        PasskeyAccountClient::new(&self.e, &self.account).add_signer(&0, &signer);
        self.e.set_auths(&[]);
    }
    fn remove(&self, member: &Address) {
        let account = PasskeyAccountClient::new(&self.e, &self.account);
        self.e.mock_all_auths();
        let id = account.get_signer_id(&Signer::Delegated(member.clone()));
        account.remove_signer(&0, &id);
        self.e.set_auths(&[]);
    }
    fn call(&self, contract: &Address, f: &str, args: Vec<Val>) -> Context {
        Context::Contract(ContractContext { contract: contract.clone(), fn_name: Symbol::new(&self.e, f), args })
    }
    fn pay(&self) -> Context {
        let e = &self.e;
        self.call(&self.token, "confidential_transfer", vec![e, self.account.into_val(e), Address::generate(e).into_val(e), Bytes::new(e).into_val(e)])
    }
    /// Checks `contexts` signed by the creator (if `creator`) and the given
    /// members, each member's own account approving the digest preimage.
    fn check(&self, contexts: Vec<Context>, creator: bool, members: &[&Address]) -> Result<(), SmartAccountError> {
        let e = &self.e;
        let hash = BytesN::<32>::random(e);
        let rules: Vec<u32> = Vec::from_iter(e, contexts.iter().map(|_| 0u32));
        let preimage = AuthDigestPreimage { account: self.account.clone(), signature_payload: hash.clone(), context_rule_ids: rules.clone() };
        let mut signers = map![e];
        if creator {
            signers.set(self.admin(), self.creator.sign(e, &preimage.digest(e), 0x05));
        }
        let args: Vec<Val> = (preimage.clone(),).into_val(e);
        let invokes: std::vec::Vec<MockAuthInvoke> = members
            .iter()
            .map(|_| MockAuthInvoke { contract: &self.account, fn_name: "__check_auth", args: args.clone(), sub_invokes: &[] })
            .collect();
        let mocks: std::vec::Vec<MockAuth> = members.iter().zip(invokes.iter()).map(|(m, i)| MockAuth { address: m, invoke: i }).collect();
        for m in members {
            signers.set(Signer::Delegated((*m).clone()), Bytes::new(e));
        }
        e.mock_auths(&mocks);
        let r = e.try_invoke_contract_check_auth::<SmartAccountError>(&self.account, &hash, AuthPayload { signers, context_rule_ids: rules }.into_val(e), &contexts);
        e.set_auths(&[]);
        r.map_err(|err| match err {
            Ok(code) => code,
            Err(_) => SmartAccountError::UnvalidatedContext,
        })
    }
}

fn ok(r: Result<(), SmartAccountError>) {
    assert!(r.is_ok(), "expected to pass, got {:?}", r);
}
fn refused(r: Result<(), SmartAccountError>) {
    assert!(r.is_err(), "expected to be refused");
}

#[test]
fn installs_with_the_creator_alone() {
    let s = setup();
    let t = s.client().team(&s.account, &0).unwrap();
    assert_eq!(t.threshold, 1);
    assert_eq!(t.admins, vec![&s.e, s.admin()]);
    assert!(t.ends.is_empty());
    ok(s.check(vec![&s.e, s.pay()], true, &[]));
}

#[test]
fn a_member_pays_alone_at_threshold_one() {
    let s = setup();
    let alice = Address::generate(&s.e);
    s.add(&alice, None);
    let rule = PasskeyAccountClient::new(&s.e, &s.account).get_context_rule(&0);
    assert!(rule.signers.contains(Signer::Delegated(alice.clone())));
    ok(s.check(vec![&s.e, s.pay()], false, &[&alice]));
}

#[test]
fn a_member_needs_their_own_account_to_approve() {
    let s = setup();
    let alice = Address::generate(&s.e);
    s.add(&alice, None);
    // The signature map names alice, but her account authorizes nothing.
    let e = &s.e;
    let hash = BytesN::<32>::random(e);
    let signers = map![e, (Signer::Delegated(alice.clone()), Bytes::new(e))];
    let r = e.try_invoke_contract_check_auth::<SmartAccountError>(
        &s.account,
        &hash,
        AuthPayload { signers, context_rule_ids: vec![e, 0] }.into_val(e),
        &vec![e, s.pay()],
    );
    assert!(r.is_err());
}

#[test]
fn a_member_cannot_change_the_account_or_reach_outside_the_scope() {
    let s = setup();
    let alice = Address::generate(&s.e);
    s.add(&alice, None);
    let e = &s.e;
    refused(s.check(vec![e, s.call(&s.account, "add_signer", vec![e, 0u32.into_val(e)])], false, &[&alice]));
    refused(s.check(vec![e, s.call(&s.team, "set_threshold", vec![e, s.account.into_val(e)])], false, &[&alice]));
    refused(s.check(vec![e, s.call(&Address::generate(e), "transfer", vec![e])], false, &[&alice]));
    // The creator can.
    ok(s.check(vec![e, s.call(&s.account, "add_signer", vec![e, 0u32.into_val(e)])], true, &[]));
}

#[test]
fn two_people_for_payments_one_for_routine_calls() {
    let s = setup();
    let e = &s.e;
    let (alice, bob) = (Address::generate(e), Address::generate(e));
    s.add(&alice, None);
    s.add(&bob, None);
    s.as_account(|c| c.set_threshold(&s.account, &0, &2));

    refused(s.check(vec![e, s.pay()], true, &[]));
    refused(s.check(vec![e, s.pay()], false, &[&alice]));
    ok(s.check(vec![e, s.pay()], true, &[&alice]));
    ok(s.check(vec![e, s.pay()], false, &[&alice, &bob]));

    let other = Address::generate(e);
    let me = s.account.clone();
    let amount = 5i128;
    // Routine: alone.
    ok(s.check(vec![e, s.call(&s.token, "merge", vec![e, me.into_val(e)])], false, &[&alice]));
    ok(s.check(
        vec![e, s.call(&s.token, "deposit", vec![e, me.into_val(e), me.into_val(e), amount.into_val(e)]), s.call(&s.usdc, "transfer", vec![e, me.into_val(e), s.token.into_val(e), amount.into_val(e)])],
        false,
        &[&alice],
    ));
    ok(s.check(vec![e, s.call(&s.token, "withdraw", vec![e, me.into_val(e), me.into_val(e), amount.into_val(e)])], false, &[&bob]));
    ok(s.check(vec![e, s.call(&s.anchor, "web_auth_verify", vec![e])], false, &[&bob]));
    // Money leaving: two.
    refused(s.check(vec![e, s.call(&s.token, "withdraw", vec![e, me.into_val(e), other.into_val(e), amount.into_val(e)])], false, &[&bob]));
    refused(s.check(vec![e, s.call(&s.token, "deposit", vec![e, me.into_val(e), other.into_val(e), amount.into_val(e)])], false, &[&bob]));
    refused(s.check(vec![e, s.call(&s.usdc, "transfer", vec![e, me.into_val(e), other.into_val(e), amount.into_val(e)])], true, &[]));
    ok(s.check(vec![e, s.call(&s.usdc, "transfer", vec![e, me.into_val(e), other.into_val(e), amount.into_val(e)])], true, &[&bob]));
    // Changing the account: the creator and one more.
    refused(s.check(vec![e, s.call(&s.account, "remove_signer", vec![e])], true, &[]));
    refused(s.check(vec![e, s.call(&s.account, "remove_signer", vec![e])], false, &[&alice, &bob]));
    ok(s.check(vec![e, s.call(&s.account, "remove_signer", vec![e])], true, &[&alice]));
}

#[test]
fn the_creators_passkeys_count_as_one_person() {
    let e = Env::default();
    e.ledger().set_sequence_number(1_000);
    let verifier = e.register(WebAuthnVerifier, ());
    let (one, two) = (SoftPasskey::new(31), SoftPasskey::new(32));
    let account = e.register(PasskeyAccount, (verifier.clone(), one.key_data(&e)));
    let team = e.register(TeamPolicy, ());
    let token = Address::generate(&e);
    let a = PasskeyAccountClient::new(&e, &account);
    e.mock_all_auths();
    a.add_signer(&0, &Signer::External(verifier.clone(), two.key_data(&e)));
    a.add_policy(&0, &team, &TeamParams { threshold: 1, scope: vec![&e, token.clone()], routine: vec![&e] }.into_val(&e));
    let alice = Address::generate(&e);
    a.add_signer(&0, &Signer::Delegated(alice.clone()));
    TeamPolicyClient::new(&e, &team).set_threshold(&account, &0, &2);
    e.set_auths(&[]);
    // Both of the creator's passkeys were on the rule at install: one person.
    let hash = BytesN::<32>::random(&e);
    let rules = vec![&e, 0u32];
    let digest = AuthDigestPreimage { account: account.clone(), signature_payload: hash.clone(), context_rule_ids: rules.clone() }.digest(&e);
    let signers = map![
        &e,
        (Signer::External(verifier.clone(), one.key_data(&e)), one.sign(&e, &digest, 0x05)),
        (Signer::External(verifier.clone(), two.key_data(&e)), two.sign(&e, &digest, 0x05))
    ];
    let pay = Context::Contract(ContractContext { contract: token, fn_name: symbol_short!("pay"), args: vec![&e] });
    let r = e.try_invoke_contract_check_auth::<SmartAccountError>(&account, &hash, AuthPayload { signers, context_rule_ids: rules }.into_val(&e), &vec![&e, pay]);
    assert!(r.is_err());
}

#[test]
fn access_ends_on_its_ledger() {
    let s = setup();
    let e = &s.e;
    let alice = Address::generate(e);
    s.add(&alice, Some(1_100));
    ok(s.check(vec![e, s.pay()], false, &[&alice]));
    e.ledger().set_sequence_number(1_100);
    ok(s.check(vec![e, s.pay()], false, &[&alice]));
    e.ledger().set_sequence_number(1_101);
    refused(s.check(vec![e, s.pay()], false, &[&alice]));
    refused(s.check(vec![e, s.call(&s.token, "merge", vec![e])], false, &[&alice]));
    // Renewing brings it back, and with no end it runs on.
    s.as_account(|c| c.set_end(&s.account, &0, &Signer::Delegated(alice.clone()), &Some(2_000)));
    ok(s.check(vec![e, s.pay()], false, &[&alice]));
    s.as_account(|c| c.set_end(&s.account, &0, &Signer::Delegated(alice.clone()), &None));
    e.ledger().set_sequence_number(5_000);
    ok(s.check(vec![e, s.pay()], false, &[&alice]));
    // An end in the past is refused.
    let r = s.as_account(|c| c.try_set_end(&s.account, &0, &Signer::Delegated(alice.clone()), &Some(4_000)));
    assert_eq!(r.unwrap_err().unwrap(), TeamError::PastEnd.into());
}

#[test]
fn the_creator_can_still_act_when_others_have_lost_access() {
    let s = setup();
    let e = &s.e;
    let alice = Address::generate(e);
    s.add(&alice, Some(1_100));
    s.as_account(|c| c.set_threshold(&s.account, &0, &2));
    e.ledger().set_sequence_number(1_200);
    // Payments wait for a second person, but the creator can change the account.
    refused(s.check(vec![e, s.pay()], true, &[]));
    ok(s.check(vec![e, s.call(&s.team, "set_threshold", vec![e])], true, &[]));
}

#[test]
fn threshold_limits() {
    let s = setup();
    let e = &s.e;
    for bad in [0u32, 16] {
        let r = s.as_account(|c| c.try_set_threshold(&s.account, &0, &bad));
        assert_eq!(r.unwrap_err().unwrap(), TeamError::BadThreshold.into());
    }
    let (alice, bob) = (Address::generate(e), Address::generate(e));
    s.add(&alice, None);
    s.add(&bob, None);
    s.as_account(|c| c.set_threshold(&s.account, &0, &3));
    ok(s.check(vec![e, s.pay()], true, &[&alice, &bob]));
    // With bob gone, payments wait for a third person, but the creator and alice can lower the threshold.
    s.remove(&bob);
    refused(s.check(vec![e, s.pay()], true, &[&alice]));
    refused(s.check(vec![e, s.pay()], true, &[&bob]));
    ok(s.check(vec![e, s.call(&s.account, "execute", vec![e])], true, &[&alice]));
    refused(s.check(vec![e, s.call(&s.account, "execute", vec![e])], true, &[]));
}

#[test]
fn only_the_account_changes_its_team() {
    let s = setup();
    let e = &s.e;
    // An admin's access has no end.
    let r = s.as_account(|c| c.try_set_end(&s.account, &0, &s.admin(), &Some(5_000)));
    assert_eq!(r.unwrap_err().unwrap(), TeamError::AdminHasNoEnd.into());
    // Every change needs the account.
    assert!(s.client().try_set_end(&s.account, &0, &Signer::Delegated(Address::generate(e)), &None).is_err());
    assert!(s.client().try_set_threshold(&s.account, &0, &1).is_err());
    // An end set before the member joins applies from the start.
    let alice = Address::generate(e);
    s.add(&alice, Some(1_050));
    e.ledger().set_sequence_number(1_051);
    refused(s.check(vec![e, s.pay()], false, &[&alice]));
}

#[test]
fn removing_the_policy_leaves_members_on_the_rule() {
    let s = setup();
    let e = &s.e;
    let alice = Address::generate(e);
    s.add(&alice, None);
    let account = PasskeyAccountClient::new(e, &s.account);
    let id = account.get_policy_id(&s.team);
    // Removed with a member still on the rule: every signer is then needed.
    e.mock_all_auths();
    account.remove_policy(&0, &id);
    e.set_auths(&[]);
    assert!(s.client().team(&s.account, &0).is_none());
    refused(s.check(vec![e, s.pay()], true, &[]));
    ok(s.check(vec![e, s.pay()], true, &[&alice]));
    // Removing the member's signer and installing again starts afresh.
    s.remove(&alice);
    e.mock_all_auths();
    account.add_policy(&0, &s.team, &TeamParams { threshold: 1, scope: vec![e, s.token.clone()], routine: vec![e] }.into_val(e));
    e.set_auths(&[]);
    ok(s.check(vec![e, s.pay()], true, &[]));
}
