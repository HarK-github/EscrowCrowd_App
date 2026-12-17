#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    vec, Address, Env, String,
};

mod crowdfund_client {
    soroban_sdk::contractimport!(
        file = "../../target/wasm32v1-none/release/crowdfund.wasm"
    );
}

#[test]
fn test_factory_create_campaign_deploys_inits_and_registers() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_000;
    });

    let admin = Address::generate(&env);
    let wasm_hash = env.deployer().upload_contract_wasm(crowdfund_client::WASM);
    let factory_id = env.register(ProjectFactory, (&admin, &wasm_hash));
    let factory_client = ProjectFactoryClient::new(&env, &factory_id);

    let creator = Address::generate(&env);
    let token = Address::generate(&env);
    let verifier = Address::generate(&env);
    let deadline = 2_000u64;
    let milestones = vec![
        &env,
        MilestoneSpec {
            amount_bps: 4_000,
            due: 3_000,
        },
        MilestoneSpec {
            amount_bps: 6_000,
            due: 4_000,
        },
    ];
    let verifiers = vec![&env, verifier];
    let meta_cid = String::from_str(&env, "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi");

    let campaign_id = factory_client.create_campaign(
        &creator,
        &token,
        &100_000_000,
        &deadline,
        &milestones,
        &verifiers,
        &300,
        &meta_cid,
    );

    let all = factory_client.get_all_campaigns(&0, &10);
    assert_eq!(all.len(), 1);
    assert_eq!(all.get(0).unwrap(), campaign_id);

    let summary = factory_client.get_campaign_metadata(&campaign_id);
    assert_eq!(summary.creator, creator);
    assert_eq!(summary.meta_cid, meta_cid);
    assert_eq!(summary.milestone_count, 2);

    let cf_client = crowdfund_client::Client::new(&env, &campaign_id);
    let state = cf_client.get_campaign_state();
    assert_eq!(state.creator, creator);
    assert_eq!(state.goal, 100_000_000);
    assert_eq!(state.milestone_count, 2);
    assert_eq!(state.phase, crowdfund_client::Phase::Funding);
}

#[test]
#[should_panic(expected = "Only admin can update WASM hash")]
fn test_set_wasm_hash_non_admin_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let other = Address::generate(&env);
    let wasm_hash = env.deployer().upload_contract_wasm(crowdfund_client::WASM);
    let factory_id = env.register(ProjectFactory, (&admin, &wasm_hash));
    let factory_client = ProjectFactoryClient::new(&env, &factory_id);

    factory_client.set_wasm_hash(&other, &wasm_hash);
}

#[test]
#[should_panic(expected = "CID exceeds 100 bytes")]
fn test_factory_create_cid_too_long_fails() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_000;
    });

    let admin = Address::generate(&env);
    let wasm_hash = env.deployer().upload_contract_wasm(crowdfund_client::WASM);
    let factory_id = env.register(ProjectFactory, (&admin, &wasm_hash));
    let factory_client = ProjectFactoryClient::new(&env, &factory_id);

    let creator = Address::generate(&env);
    let token = Address::generate(&env);
    let verifier = Address::generate(&env);
    let milestones = vec![
        &env,
        MilestoneSpec {
            amount_bps: 10_000,
            due: 3_000,
        },
    ];
    let verifiers = vec![&env, verifier];
    let bad_cid = String::from_str(
        &env,
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    );

    factory_client.create_campaign(
        &creator,
        &token,
        &100_000_000,
        &2_000,
        &milestones,
        &verifiers,
        &300,
        &bad_cid,
    );
}

#[test]
#[should_panic(expected = "Campaign not found in registry")]
fn test_factory_get_unknown_campaign_fails() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let wasm_hash = env.deployer().upload_contract_wasm(crowdfund_client::WASM);
    let factory_id = env.register(ProjectFactory, (&admin, &wasm_hash));
    let factory_client = ProjectFactoryClient::new(&env, &factory_id);

    let unknown = Address::generate(&env);
    factory_client.get_campaign_metadata(&unknown);
}

#[test]
fn test_registry_pages_across_many_campaigns() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.timestamp = 1_000);
    let wasm_hash = env.deployer().upload_contract_wasm(crowdfund_client::WASM);
    let factory_id = env.register(ProjectFactory, (&Address::generate(&env), &wasm_hash));
    let client = ProjectFactoryClient::new(&env, &factory_id);
    let milestones = vec![&env, MilestoneSpec { amount_bps: 10_000, due: 3_000 }];
    let verifiers = vec![&env, Address::generate(&env)];

    let mut ids = std::vec::Vec::new();
    for i in 0..5 {
        let creator = Address::generate(&env);
        let id = client.create_campaign(
            &creator,
            &Address::generate(&env),
            &1_000,
            &2_000,
            &milestones,
            &verifiers,
            &60,
            &String::from_str(&env, "bafy-meta"),
        );
        assert_eq!(client.get_campaign_metadata(&id).creator, creator, "campaign {i}");
        ids.push(id);
    }

    let page = |offset: u32, limit: u32| {
        let v = client.get_all_campaigns(&offset, &limit);
        (0..v.len()).map(|i| v.get(i).unwrap()).collect::<std::vec::Vec<_>>()
    };
    assert_eq!(page(0, 2), ids[0..2].to_vec());
    assert_eq!(page(2, 2), ids[2..4].to_vec());
    assert_eq!(page(4, 10), ids[4..5].to_vec());
    assert!(page(5, 10).is_empty());
    assert_eq!(page(1, u32::MAX), ids[1..5].to_vec()); // no overflow in offset + limit
}
