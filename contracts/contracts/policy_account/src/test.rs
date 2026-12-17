#![cfg(test)]
extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    auth::ContractContext,
    contract, contractimpl,
    testutils::{Address as _, Ledger},
    token, vec,
    xdr::{self, WriteXdr},
    Bytes, Env, IntoVal, String,
};

mod crowdfund {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/crowdfund.wasm");
}

// A stand-in factory: `get_campaign_metadata` panics for unknown campaigns, like the real one.
#[contract]
struct MockFactory;

#[contractimpl]
impl MockFactory {
    pub fn register(env: Env, campaign: Address) {
        env.storage().instance().set(&campaign, &true);
    }
    pub fn get_campaign_metadata(env: Env, campaign: Address) -> bool {
        env.storage()
            .instance()
            .get::<_, bool>(&campaign)
            .expect("Campaign not found in registry")
    }
}

struct Setup {
    env: Env,
    account: Address,
    owner: SigningKey,
    agent: SigningKey,
    campaign: Address,
    token: Address,
}

fn pk(env: &Env, sk: &SigningKey) -> BytesN<32> {
    BytesN::from_array(env, &sk.verifying_key().to_bytes())
}

fn policy(env: &Env, allowed_contracts: Option<Vec<Address>>) -> AgentPolicy {
    AgentPolicy {
        allowed_fns: vec![env, symbol_short!("donate"), symbol_short!("veto")],
        allowed_contracts,
        per_tx_cap: 50,
        period_cap: 100,
        period_secs: 86_400,
        expires_at: 1_000_000,
    }
}

fn setup() -> Setup {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = 1_000);
    let factory = env.register(MockFactory, ());
    let campaign = Address::generate(&env);
    let token = Address::generate(&env);
    MockFactoryClient::new(&env, &factory).register(&campaign);

    let owner = SigningKey::from_bytes(&[1u8; 32]);
    let agent = SigningKey::from_bytes(&[2u8; 32]);
    let account = env.register(PolicyAccount, (pk(&env, &owner), Some(factory)));
    env.mock_all_auths();
    PolicyAccountClient::new(&env, &account).add_agent(&pk(&env, &agent), &policy(&env, None));
    Setup { env, account, owner, agent, campaign, token }
}

fn call(env: &Env, contract: &Address, f: &str, args: Vec<Val>) -> Context {
    Context::Contract(ContractContext {
        contract: contract.clone(),
        fn_name: Symbol::new(env, f),
        args,
    })
}

fn donate(s: &Setup, campaign: &Address, amount: i128) -> Context {
    call(&s.env, campaign, "donate", vec![&s.env, s.account.into_val(&s.env), amount.into_val(&s.env)])
}

fn transfer(s: &Setup, to: &Address, amount: i128) -> Context {
    call(
        &s.env,
        &s.token,
        "transfer",
        vec![&s.env, s.account.into_val(&s.env), to.into_val(&s.env), amount.into_val(&s.env)],
    )
}

fn check(s: &Setup, signer: &SigningKey, contexts: std::vec::Vec<Context>) -> Result<(), PolicyError> {
    let payload = BytesN::from_array(&s.env, &[7u8; 32]);
    let sig = AccSignature {
        public_key: pk(&s.env, signer),
        signature: BytesN::from_array(&s.env, &signer.sign(&[7u8; 32]).to_bytes()),
    };
    let mut ctxs = Vec::new(&s.env);
    for c in contexts {
        ctxs.push_back(c);
    }
    s.env
        .try_invoke_contract_check_auth::<PolicyError>(&s.account, &payload, sig.into_val(&s.env), &ctxs)
        .map_err(|e| e.expect("expected a policy error, got a host error"))
}

#[test]
fn agent_donation_within_caps_is_allowed_and_counted() {
    let s = setup();
    assert_eq!(check(&s, &s.agent, std::vec![donate(&s, &s.campaign, 40), transfer(&s, &s.campaign, 40)]), Ok(()));
    let spend = PolicyAccountClient::new(&s.env, &s.account).get_spend(&pk(&s.env, &s.agent)).unwrap();
    assert_eq!(spend.spent, 40);
}

#[test]
fn over_cap_donation_rejected() {
    let s = setup();
    assert_eq!(
        check(&s, &s.agent, std::vec![donate(&s, &s.campaign, 500), transfer(&s, &s.campaign, 500)]),
        Err(PolicyError::OverTxCap)
    );
}

#[test]
fn period_cap_enforced_then_resets() {
    let s = setup();
    for _ in 0..2 {
        assert_eq!(check(&s, &s.agent, std::vec![donate(&s, &s.campaign, 50), transfer(&s, &s.campaign, 50)]), Ok(()));
    }
    assert_eq!(
        check(&s, &s.agent, std::vec![donate(&s, &s.campaign, 1), transfer(&s, &s.campaign, 1)]),
        Err(PolicyError::OverPeriodCap)
    );
    s.env.ledger().with_mut(|l| l.timestamp += 86_400);
    assert_eq!(check(&s, &s.agent, std::vec![donate(&s, &s.campaign, 50), transfer(&s, &s.campaign, 50)]), Ok(()));
}

#[test]
fn direct_transfer_rejected() {
    let s = setup();
    let thief = Address::generate(&s.env);
    assert_eq!(check(&s, &s.agent, std::vec![transfer(&s, &thief, 10)]), Err(PolicyError::TransferNotAllowed));
    // A donate does not cover a transfer to somewhere else or of a bigger amount.
    assert_eq!(
        check(&s, &s.agent, std::vec![donate(&s, &s.campaign, 10), transfer(&s, &thief, 10)]),
        Err(PolicyError::TransferNotAllowed)
    );
    assert_eq!(
        check(&s, &s.agent, std::vec![donate(&s, &s.campaign, 10), transfer(&s, &s.campaign, 49)]),
        Err(PolicyError::TransferNotAllowed)
    );
}

#[test]
fn function_outside_policy_rejected() {
    let s = setup();
    let release = call(&s.env, &s.campaign, "release", vec![&s.env, s.account.into_val(&s.env)]);
    assert_eq!(check(&s, &s.agent, std::vec![release]), Err(PolicyError::FnNotAllowed));
}

#[test]
fn donate_must_name_this_account_as_donor() {
    let s = setup();
    let other = Address::generate(&s.env);
    let ctx = call(&s.env, &s.campaign, "donate", vec![&s.env, other.into_val(&s.env), 10i128.into_val(&s.env)]);
    assert_eq!(check(&s, &s.agent, std::vec![ctx]), Err(PolicyError::BadArgs));
}

#[test]
fn unregistered_campaign_rejected() {
    let s = setup();
    let fake = Address::generate(&s.env);
    assert_eq!(
        check(&s, &s.agent, std::vec![donate(&s, &fake, 10), transfer(&s, &fake, 10)]),
        Err(PolicyError::ContractNotAllowed)
    );
    // An explicit allowlist wins over the factory registry.
    let other_agent = SigningKey::from_bytes(&[3u8; 32]);
    PolicyAccountClient::new(&s.env, &s.account)
        .add_agent(&pk(&s.env, &other_agent), &policy(&s.env, Some(vec![&s.env, fake.clone()])));
    assert_eq!(
        check(&s, &other_agent, std::vec![donate(&s, &s.campaign, 10), transfer(&s, &s.campaign, 10)]),
        Err(PolicyError::ContractNotAllowed)
    );
    assert_eq!(check(&s, &other_agent, std::vec![donate(&s, &fake, 10), transfer(&s, &fake, 10)]), Ok(()));
}

#[test]
fn revoked_key_rejected() {
    let s = setup();
    PolicyAccountClient::new(&s.env, &s.account).revoke_agent(&pk(&s.env, &s.agent));
    assert_eq!(
        check(&s, &s.agent, std::vec![donate(&s, &s.campaign, 10), transfer(&s, &s.campaign, 10)]),
        Err(PolicyError::UnknownSigner)
    );
}

#[test]
fn expired_key_rejected() {
    let s = setup();
    s.env.ledger().with_mut(|l| l.timestamp = 1_000_000);
    assert_eq!(
        check(&s, &s.agent, std::vec![donate(&s, &s.campaign, 10), transfer(&s, &s.campaign, 10)]),
        Err(PolicyError::KeyExpired)
    );
}

#[test]
fn agent_cannot_manage_agents() {
    let s = setup();
    let ctx = call(&s.env, &s.account, "add_agent", vec![&s.env]);
    assert_eq!(check(&s, &s.agent, std::vec![ctx]), Err(PolicyError::NotAllowed));
}

#[test]
fn owner_key_is_unrestricted() {
    let s = setup();
    let anywhere = Address::generate(&s.env);
    assert_eq!(check(&s, &s.owner, std::vec![transfer(&s, &anywhere, 1_000_000)]), Ok(()));
}

#[test]
fn unknown_key_and_bad_signature_rejected() {
    let s = setup();
    let stranger = SigningKey::from_bytes(&[9u8; 32]);
    assert_eq!(check(&s, &stranger, std::vec![donate(&s, &s.campaign, 1)]), Err(PolicyError::UnknownSigner));

    // The agent's key, but signing a different payload: the host rejects the signature.
    let payload = BytesN::from_array(&s.env, &[7u8; 32]);
    let sig = AccSignature {
        public_key: pk(&s.env, &s.agent),
        signature: BytesN::from_array(&s.env, &s.agent.sign(&[8u8; 32]).to_bytes()),
    };
    let r = s.env.try_invoke_contract_check_auth::<PolicyError>(
        &s.account,
        &payload,
        sig.into_val(&s.env),
        &vec![&s.env, donate(&s, &s.campaign, 1)],
    );
    assert!(r.is_err());
}

#[test]
fn add_agent_rejects_bad_policy() {
    let s = setup();
    let mut p = policy(&s.env, None);
    p.period_cap = 10; // below per_tx_cap
    let r = PolicyAccountClient::new(&s.env, &s.account).try_add_agent(&pk(&s.env, &s.agent), &p);
    assert_eq!(r, Err(Ok(PolicyError::BadPolicy)));
}

// ---- End to end: a real crowdfund campaign, real token, real signed auth entries (no mocks). ----

fn sc(env: &Env, v: Val) -> xdr::ScVal {
    xdr::ScVal::try_from_val(env, &v).unwrap()
}

fn sc_addr(env: &Env, a: &Address) -> xdr::ScAddress {
    match sc(env, a.to_val()) {
        xdr::ScVal::Address(a) => a,
        _ => unreachable!(),
    }
}

fn invocation(
    env: &Env,
    contract: &Address,
    f: &str,
    args: std::vec::Vec<Val>,
    subs: std::vec::Vec<xdr::SorobanAuthorizedInvocation>,
) -> xdr::SorobanAuthorizedInvocation {
    xdr::SorobanAuthorizedInvocation {
        function: xdr::SorobanAuthorizedFunction::ContractFn(xdr::InvokeContractArgs {
            contract_address: sc_addr(env, contract),
            function_name: xdr::ScSymbol(f.try_into().unwrap()),
            args: args.into_iter().map(|v| sc(env, v)).collect::<std::vec::Vec<_>>().try_into().unwrap(),
        }),
        sub_invocations: subs.try_into().unwrap(),
    }
}

fn signed_entry(
    env: &Env,
    account: &Address,
    signer: &SigningKey,
    root: xdr::SorobanAuthorizedInvocation,
    nonce: i64,
) -> xdr::SorobanAuthorizationEntry {
    let expiration = env.ledger().sequence() + 100;
    let preimage = xdr::HashIdPreimage::SorobanAuthorization(xdr::HashIdPreimageSorobanAuthorization {
        network_id: xdr::Hash(env.ledger().network_id().to_array()),
        nonce,
        signature_expiration_ledger: expiration,
        invocation: root.clone(),
    });
    let payload = env
        .crypto()
        .sha256(&Bytes::from_slice(env, &preimage.to_xdr(xdr::Limits::none()).unwrap()))
        .to_array();
    let sig = AccSignature {
        public_key: pk(env, signer),
        signature: BytesN::from_array(env, &signer.sign(&payload).to_bytes()),
    };
    xdr::SorobanAuthorizationEntry {
        credentials: xdr::SorobanCredentials::Address(xdr::SorobanAddressCredentials {
            address: sc_addr(env, account),
            nonce,
            signature_expiration_ledger: expiration,
            signature: sc(env, sig.into_val(env)),
        }),
        root_invocation: root,
    }
}

#[test]
fn agent_donates_to_real_campaign_with_signed_auth() {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = 1_000);
    env.mock_all_auths();

    let token_admin = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(token_admin).address();
    let factory = Address::generate(&env);
    let campaign = env.register(crowdfund::WASM, (&factory,));
    let cf = crowdfund::Client::new(&env, &campaign);
    cf.init(
        &Address::generate(&env),
        &token_id,
        &1_000,
        &2_000,
        &vec![&env, crowdfund::MilestoneSpec { amount_bps: 10_000, due: 3_000 }],
        &vec![&env, Address::generate(&env)],
        &60,
        &String::from_str(&env, "bafy-meta"),
    );

    let owner = SigningKey::from_bytes(&[1u8; 32]);
    let agent = SigningKey::from_bytes(&[2u8; 32]);
    let account = env.register(PolicyAccount, (pk(&env, &owner), None::<Address>));
    PolicyAccountClient::new(&env, &account)
        .add_agent(&pk(&env, &agent), &policy(&env, Some(vec![&env, campaign.clone()])));
    token::StellarAssetClient::new(&env, &token_id).mint(&account, &1_000);

    let donate_auth = |amount: i128, nonce: i64| {
        let sub = invocation(
            &env,
            &token_id,
            "transfer",
            std::vec![account.into_val(&env), campaign.into_val(&env), amount.into_val(&env)],
            std::vec![],
        );
        let root = invocation(
            &env,
            &campaign,
            "donate",
            std::vec![account.into_val(&env), amount.into_val(&env)],
            std::vec![sub],
        );
        signed_entry(&env, &account, &agent, root, nonce)
    };

    // Within the cap: the donation lands, and the policy counted it.
    env.set_auths(&[donate_auth(40, 1)]);
    cf.donate(&account, &40);
    assert_eq!(cf.get_donation(&account), 40);
    assert_eq!(token::Client::new(&env, &token_id).balance(&account), 960);

    // Over the per-transaction cap: refused on-chain, nothing moves.
    env.set_auths(&[donate_auth(500, 2)]);
    assert!(cf.try_donate(&account, &500).is_err());
    assert_eq!(cf.get_donation(&account), 40);
    assert_eq!(token::Client::new(&env, &token_id).balance(&account), 960);
}
