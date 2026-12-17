#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token, vec, Address, Env, IntoVal, String, Vec,
};

struct TestSetup {
    env: Env,
    _factory: Address,
    contract_id: Address,
    creator: Address,
    verifier: Address,
    token_id: Address,
    _token_admin: Address,
    deadline: u64,
    milestones: Vec<MilestoneSpec>,
}

fn setup_default() -> TestSetup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_000;
    });

    let factory = Address::generate(&env);
    let creator = Address::generate(&env);
    let verifier = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_sac = env.register_stellar_asset_contract_v2(token_admin.clone());
    let token_id = token_sac.address();
    let contract_id = env.register(CrowdfundContract, (&factory,));

    let deadline = 2_000u64;
    let milestones = vec![
        &env,
        MilestoneSpec {
            amount_bps: 3_000,
            due: 3_000,
        },
        MilestoneSpec {
            amount_bps: 3_000,
            due: 5_000,
        },
        MilestoneSpec {
            amount_bps: 4_000,
            due: 7_000,
        },
    ];

    TestSetup {
        env,
        _factory: factory,
        contract_id,
        creator,
        verifier,
        token_id,
        _token_admin: token_admin,
        deadline,
        milestones,
    }
}

fn init_default(s: &TestSetup, veto_window_secs: u64) -> CrowdfundContractClient<'_> {
    let client = CrowdfundContractClient::new(&s.env, &s.contract_id);
    let verifiers = vec![&s.env, s.verifier.clone()];
    let meta_cid = String::from_str(&s.env, "bafybeimeta0000000000000000000000000000000000000000001");
    client.init(
        &s.creator,
        &s.token_id,
        &100_000_000,
        &s.deadline,
        &s.milestones,
        &verifiers,
        &veto_window_secs,
        &meta_cid,
    );
    client
}

fn set_time(env: &Env, ts: u64) {
    env.ledger().with_mut(|li| {
        li.timestamp = ts;
    });
}

fn mint_and_donate(
    env: &Env,
    client: &CrowdfundContractClient<'_>,
    token_id: &Address,
    donor: &Address,
    amount: i128,
) {
    let admin_client = token::StellarAssetClient::new(env, token_id);
    admin_client.mint(donor, &amount);
    client.donate(donor, &amount);
}

fn cid(env: &Env, label: &str) -> String {
    String::from_str(env, label)
}

fn cid_101_bytes(env: &Env) -> String {
    String::from_str(
        env,
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    )
}

// ─── Happy Path ─────────────────────────────────────────────────────────────

#[test]
fn happy_path() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let token_client = token::Client::new(&s.env, &s.token_id);

    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    assert_eq!(client.get_donation(&donor), 100_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();
    assert_eq!(client.get_campaign_state().phase, Phase::Active);

    // Release 3 milestones sequentially
    let mut t = s.deadline + 100;
    for idx in 0..3u32 {
        set_time(&s.env, t);
        client.submit_milestone(&s.creator, &idx, &cid(&s.env, "bafyev"));
        t += 50;
        set_time(&s.env, t);
        client.attest(&s.verifier, &idx, &true, &cid(&s.env, "bafyrep"));
        t += 300;
        set_time(&s.env, t);
        client.release(&idx);
        assert_eq!(client.get_milestone(&idx).status, MsStatus::Released);
        t += 100;
    }

    let state = client.get_campaign_state();
    assert_eq!(state.phase, Phase::Completed);
    assert_eq!(state.released, 100_000_000);
    assert_eq!(token_client.balance(&s.creator), 100_000_000);
    assert_eq!(token_client.balance(&s.contract_id), 0);
}

// ─── Money Threats (M1–M12) ─────────────────────────────────────────────────

#[test]
#[should_panic(expected = "Veto window still open")]
fn release_before_window_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));

    set_time(&s.env, s.deadline + 299);
    client.release(&0);
}

#[test]
#[should_panic(expected = "Milestone not approved")]
fn double_release_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));
    set_time(&s.env, s.deadline + 300);
    client.release(&0);
    client.release(&0);
}

#[test]
fn last_release_takes_remainder() {
    let s = setup_default();
    let client = CrowdfundContractClient::new(&s.env, &s.contract_id);
    let token_client = token::Client::new(&s.env, &s.token_id);

    // 3 milestones of 3333, 3333, 3334 bps with total_raised = 100_003 (indivisible by 10_000)
    let milestones = vec![
        &s.env,
        MilestoneSpec {
            amount_bps: 3_333,
            due: 3_000,
        },
        MilestoneSpec {
            amount_bps: 3_333,
            due: 5_000,
        },
        MilestoneSpec {
            amount_bps: 3_334,
            due: 7_000,
        },
    ];
    let verifiers = vec![&s.env, s.verifier.clone()];
    client.init(
        &s.creator,
        &s.token_id,
        &100_000,
        &s.deadline,
        &milestones,
        &verifiers,
        &300,
        &cid(&s.env, "bafymeta"),
    );

    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_003);

    set_time(&s.env, s.deadline);
    client.finalize();

    let mut t = s.deadline + 10;
    for idx in 0..3u32 {
        set_time(&s.env, t);
        client.submit_milestone(&s.creator, &idx, &cid(&s.env, "bafyev"));
        client.attest(&s.verifier, &idx, &true, &cid(&s.env, "bafyrep"));
        t += 300;
        set_time(&s.env, t);
        client.release(&idx);
        t += 10;
    }

    assert_eq!(token_client.balance(&s.creator), 100_003);
    assert_eq!(token_client.balance(&s.contract_id), 0);
    assert_eq!(client.get_campaign_state().released, 100_003);
}

#[test]
fn failed_campaign_refunds_all() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let token_client = token::Client::new(&s.env, &s.token_id);

    let d1 = Address::generate(&s.env);
    let d2 = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &d1, 30_000_000);
    mint_and_donate(&s.env, &client, &s.token_id, &d2, 20_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();
    assert_eq!(client.get_campaign_state().phase, Phase::Failed);

    client.refund(&d1);
    client.refund(&d2);

    assert_eq!(token_client.balance(&d1), 30_000_000);
    assert_eq!(token_client.balance(&d2), 20_000_000);
    assert_eq!(token_client.balance(&s.contract_id), 0);
}

#[test]
#[should_panic(expected = "Already refunded")]
fn double_refund_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);

    let d1 = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &d1, 30_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();
    client.refund(&d1);
    client.refund(&d1);
}

#[test]
fn prorata_after_one_release() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let token_client = token::Client::new(&s.env, &s.token_id);

    let d1 = Address::generate(&s.env);
    let d2 = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &d1, 60_000_000);
    mint_and_donate(&s.env, &client, &s.token_id, &d2, 40_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();

    // Release milestone 0 (30% = 30_000_000)
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));
    set_time(&s.env, s.deadline + 300);
    client.release(&0);

    // Milestone 1 misses its due date (5_000) -> cancel_overdue
    set_time(&s.env, 5_001);
    client.cancel_overdue(&1);
    assert_eq!(client.get_campaign_state().phase, Phase::Cancelled);

    // Remaining = 70_000_000 -> d1 gets 42_000_000, d2 gets 28_000_000
    client.refund(&d1);
    client.refund(&d2);
    assert_eq!(token_client.balance(&d1), 42_000_000);
    assert_eq!(token_client.balance(&d2), 28_000_000);
    assert_eq!(token_client.balance(&s.contract_id), 0);
}

#[test]
fn refund_pays_only_donor() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let token_client = token::Client::new(&s.env, &s.token_id);

    let d1 = Address::generate(&s.env);
    let keeper = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &d1, 40_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();

    // Anyone (keeper) can invoke refund(d1), funds still go strictly to d1
    client.refund(&d1);
    assert_eq!(token_client.balance(&d1), 40_000_000);
    assert_eq!(token_client.balance(&keeper), 0);
}

#[test]
#[should_panic(expected = "Milestone bps must sum to 10000")]
fn bps_sum_must_be_10000() {
    let s = setup_default();
    let client = CrowdfundContractClient::new(&s.env, &s.contract_id);
    let bad_ms = vec![
        &s.env,
        MilestoneSpec {
            amount_bps: 5_000,
            due: 3_000,
        },
        MilestoneSpec {
            amount_bps: 4_000,
            due: 4_000,
        },
    ];
    let verifiers = vec![&s.env, s.verifier.clone()];
    client.init(
        &s.creator,
        &s.token_id,
        &100_000_000,
        &s.deadline,
        &bad_ms,
        &verifiers,
        &300,
        &cid(&s.env, "bafymeta"),
    );
}

#[test]
#[should_panic]
fn init_only_by_factory() {
    let env = Env::default();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_000;
    });

    let real_factory = Address::generate(&env);
    let creator = Address::generate(&env);
    let token = Address::generate(&env);
    let verifier = Address::generate(&env);
    let contract_id = env.register(CrowdfundContract, (&real_factory,));
    let client = CrowdfundContractClient::new(&env, &contract_id);

    let milestones = vec![
        &env,
        MilestoneSpec {
            amount_bps: 10_000,
            due: 3_000,
        },
    ];
    let verifiers = vec![&env, verifier];
    let meta = cid(&env, "bafymeta");

    // Creator authenticates the call, NOT the factory -> factory.require_auth() fails
    client
        .mock_auths(&[MockAuth {
            address: &creator,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "init",
                args: vec![
                    &env,
                    creator.clone().into_val(&env),
                    token.clone().into_val(&env),
                    100_000_000i128.into_val(&env),
                    2_000u64.into_val(&env),
                    milestones.clone().into_val(&env),
                    verifiers.clone().into_val(&env),
                    300u64.into_val(&env),
                    meta.clone().into_val(&env),
                ],
                sub_invokes: &[],
            },
        }])
        .init(
            &creator,
            &token,
            &100_000_000,
            &2_000,
            &milestones,
            &verifiers,
            &300,
            &meta,
        );
}

#[test]
fn anyone_can_finalize() {
    let s = setup_default();
    let client = init_default(&s, 300);

    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);

    // Clear all mocked auths and invoke finalize with zero signatures
    s.env.set_auths(&[]);
    set_time(&s.env, s.deadline);
    client.finalize();

    assert_eq!(client.get_campaign_state().phase, Phase::Active);
}

#[test]
#[should_panic(expected = "Milestone is not cancellable")]
fn cannot_cancel_approved_milestone() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();

    // Submitted and Approved before due (3_000), veto window ends at 3_250 (> due)
    set_time(&s.env, 2_900);
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    set_time(&s.env, 2_950);
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));

    set_time(&s.env, 3_050);
    client.cancel_overdue(&0);
}

#[test]
#[should_panic(expected = "Previous milestone not released")]
fn out_of_order_submit_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();

    client.submit_milestone(&s.creator, &1, &cid(&s.env, "bafyev1"));
}

// ─── Verifier / Attestation Threats (A4, A6, A7) ────────────────────────────

#[test]
#[should_panic(expected = "Unauthorized verifier")]
fn non_verifier_attest_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));

    let attacker = Address::generate(&s.env);
    client.attest(&attacker, &0, &true, &cid(&s.env, "bafyrep"));
}

#[test]
#[should_panic(expected = "Milestone not submitted")]
fn attest_wrong_status_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();

    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep"));
}

#[test]
fn expire_review_after_timeout() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));

    // review_deadline = 2000 + 300 = 2300
    set_time(&s.env, s.deadline + 301);
    client.expire_review(&0);
    assert_eq!(client.get_milestone(&0).status, MsStatus::Rejected);

    // Creator can resubmit before due (3000)
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0b"));
    assert_eq!(client.get_milestone(&0).status, MsStatus::Submitted);
    assert_eq!(client.get_milestone(&0).round, 2);
}

#[test]
#[should_panic(expected = "Review deadline passed")]
fn late_attest_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));

    set_time(&s.env, s.deadline + 301);
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));
}

// ─── Veto Threats (V1, V2, V2b, V2c) ─────────────────────────────────────────

#[test]
#[should_panic(expected = "Veto window closed")]
fn late_veto_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));

    set_time(&s.env, s.deadline + 300);
    client.veto(&donor, &0);
}

#[test]
#[should_panic(expected = "Already vetoed this round")]
fn double_veto_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let d1 = Address::generate(&s.env);
    let d2 = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &d1, 20_000_000); // 20% < 33%
    mint_and_donate(&s.env, &client, &s.token_id, &d2, 80_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));

    client.veto(&d1, &0);
    client.veto(&d1, &0);
}

#[test]
fn resubmit_resets_veto() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let d1 = Address::generate(&s.env);
    let d2 = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &d1, 40_000_000);
    mint_and_donate(&s.env, &client, &s.token_id, &d2, 60_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));

    // Round 1: d1 (40%) vetoes -> Vetoed
    client.veto(&d1, &0);
    assert_eq!(client.get_milestone(&0).status, MsStatus::Vetoed);
    assert_eq!(client.get_milestone(&0).veto_weight, 40_000_000);

    // Resubmit -> round 2, veto_weight resets to 0, d1 can vote again
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0b"));
    let ms = client.get_milestone(&0);
    assert_eq!(ms.round, 2);
    assert_eq!(ms.veto_weight, 0);
    assert_eq!(ms.resubmits_after_veto, 1);

    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0b"));
    client.veto(&d1, &0);
    assert_eq!(client.get_milestone(&0).status, MsStatus::Vetoed);
}

#[test]
fn second_veto_allows_cancel() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let d1 = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &d1, 100_000_000);

    set_time(&s.env, s.deadline);
    client.finalize();

    // Round 1 veto
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));
    client.veto(&d1, &0);

    // Round 2 (resubmit once) veto -> can cancel immediately even before due!
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0b"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0b"));
    client.veto(&d1, &0);

    client.cancel_overdue(&0);
    assert_eq!(client.get_campaign_state().phase, Phase::Cancelled);
}

// ─── Additional Rejection Paths (per function table) ────────────────────────

#[test]
#[should_panic(expected = "Campaign already initialized")]
fn double_init_fails() {
    let s = setup_default();
    init_default(&s, 300);
    init_default(&s, 300);
}

#[test]
#[should_panic(expected = "Goal must be > 0")]
fn invalid_goal_fails() {
    let s = setup_default();
    let client = CrowdfundContractClient::new(&s.env, &s.contract_id);
    let verifiers = vec![&s.env, s.verifier.clone()];
    client.init(
        &s.creator,
        &s.token_id,
        &0,
        &s.deadline,
        &s.milestones,
        &verifiers,
        &300,
        &cid(&s.env, "bafymeta"),
    );
}

#[test]
#[should_panic(expected = "Deadline must be in the future")]
fn invalid_deadline_fails() {
    let s = setup_default();
    let client = CrowdfundContractClient::new(&s.env, &s.contract_id);
    let verifiers = vec![&s.env, s.verifier.clone()];
    client.init(
        &s.creator,
        &s.token_id,
        &100_000_000,
        &1_000,
        &s.milestones,
        &verifiers,
        &300,
        &cid(&s.env, "bafymeta"),
    );
}

#[test]
#[should_panic(expected = "CID exceeds 100 bytes")]
fn cid_over_100_bytes_fails() {
    let s = setup_default();
    let client = CrowdfundContractClient::new(&s.env, &s.contract_id);
    let verifiers = vec![&s.env, s.verifier.clone()];
    client.init(
        &s.creator,
        &s.token_id,
        &100_000_000,
        &s.deadline,
        &s.milestones,
        &verifiers,
        &300,
        &cid_101_bytes(&s.env),
    );
}

#[test]
#[should_panic(expected = "At least one verifier required")]
fn empty_verifiers_fails() {
    let s = setup_default();
    let client = CrowdfundContractClient::new(&s.env, &s.contract_id);
    let verifiers: Vec<Address> = Vec::new(&s.env);
    client.init(
        &s.creator,
        &s.token_id,
        &100_000_000,
        &s.deadline,
        &s.milestones,
        &verifiers,
        &300,
        &cid(&s.env, "bafymeta"),
    );
}

#[test]
#[should_panic(expected = "Milestone due dates must strictly increase after deadline")]
fn non_increasing_dues_fails() {
    let s = setup_default();
    let client = CrowdfundContractClient::new(&s.env, &s.contract_id);
    let bad_ms = vec![
        &s.env,
        MilestoneSpec {
            amount_bps: 5_000,
            due: 4_000,
        },
        MilestoneSpec {
            amount_bps: 5_000,
            due: 4_000,
        },
    ];
    let verifiers = vec![&s.env, s.verifier.clone()];
    client.init(
        &s.creator,
        &s.token_id,
        &100_000_000,
        &s.deadline,
        &bad_ms,
        &verifiers,
        &300,
        &cid(&s.env, "bafymeta"),
    );
}

#[test]
#[should_panic(expected = "Campaign funding ended")]
fn donate_after_deadline_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    set_time(&s.env, s.deadline);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 10_000_000);
}

#[test]
#[should_panic(expected = "Invalid campaign phase")]
fn donate_wrong_phase_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();

    let donor2 = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor2, 10_000_000);
}

#[test]
#[should_panic(expected = "Amount must be > 0")]
fn donate_zero_amount_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    client.donate(&donor, &0);
}

#[test]
#[should_panic(expected = "Deadline not reached")]
fn finalize_before_deadline_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    set_time(&s.env, s.deadline - 1);
    client.finalize();
}

#[test]
#[should_panic(expected = "Invalid campaign phase")]
fn finalize_twice_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    set_time(&s.env, s.deadline);
    client.finalize();
    client.finalize();
}

#[test]
#[should_panic(expected = "Only creator can submit")]
fn submit_non_creator_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();

    let impostor = Address::generate(&s.env);
    client.submit_milestone(&impostor, &0, &cid(&s.env, "bafyev0"));
}

#[test]
#[should_panic(expected = "Milestone due date passed")]
fn submit_after_due_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();

    set_time(&s.env, 3_001);
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
}

#[test]
#[should_panic(expected = "Milestone cannot be submitted in current status")]
fn submit_while_submitted_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();

    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0b"));
}

#[test]
#[should_panic(expected = "Resubmit limit reached after veto")]
fn submit_twice_after_veto_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();

    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));
    client.veto(&donor, &0);

    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0b"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0b"));
    client.veto(&donor, &0);

    // Third attempt (second resubmit after veto) fails
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0c"));
}

#[test]
fn attest_reject_allows_resubmit() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();

    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &false, &cid(&s.env, "bafyrep0"));
    assert_eq!(client.get_milestone(&0).status, MsStatus::Rejected);

    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0b"));
    assert_eq!(client.get_milestone(&0).status, MsStatus::Submitted);
    assert_eq!(client.get_milestone(&0).round, 2);
}

#[test]
#[should_panic(expected = "Review deadline not passed")]
fn expire_review_before_timeout_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));

    set_time(&s.env, s.deadline + 300);
    client.expire_review(&0);
}

#[test]
#[should_panic(expected = "Milestone not submitted")]
fn expire_review_wrong_status_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();

    client.expire_review(&0);
}

#[test]
#[should_panic(expected = "Not a donor")]
fn veto_non_donor_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));

    let stranger = Address::generate(&s.env);
    client.veto(&stranger, &0);
}

#[test]
#[should_panic(expected = "Milestone not approved")]
fn veto_wrong_status_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));

    client.veto(&donor, &0);
}

#[test]
fn veto_below_threshold_stays_approved() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let d1 = Address::generate(&s.env);
    let d2 = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &d1, 32_000_000); // 32% < 33%
    mint_and_donate(&s.env, &client, &s.token_id, &d2, 68_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));

    client.veto(&d1, &0);
    assert_eq!(client.get_milestone(&0).status, MsStatus::Approved);
    assert_eq!(client.get_milestone(&0).veto_weight, 32_000_000);

    set_time(&s.env, s.deadline + 300);
    client.release(&0);
    assert_eq!(client.get_milestone(&0).status, MsStatus::Released);
}

#[test]
#[should_panic(expected = "Milestone not approved")]
fn release_wrong_status_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));
    client.attest(&s.verifier, &0, &true, &cid(&s.env, "bafyrep0"));
    client.veto(&donor, &0);

    set_time(&s.env, s.deadline + 300);
    client.release(&0);
}

#[test]
#[should_panic(expected = "Milestone is not cancellable")]
fn cancel_before_due_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();

    client.cancel_overdue(&0);
}

#[test]
#[should_panic(expected = "Milestone is not cancellable")]
fn cannot_cancel_submitted_milestone() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();
    set_time(&s.env, 2_950);
    client.submit_milestone(&s.creator, &0, &cid(&s.env, "bafyev0"));

    set_time(&s.env, 3_050);
    client.cancel_overdue(&0);
}

#[test]
#[should_panic(expected = "Campaign is not refundable")]
fn refund_active_campaign_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 100_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();

    client.refund(&donor);
}

#[test]
#[should_panic(expected = "No donation to refund")]
fn refund_non_donor_fails() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let donor = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &donor, 20_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();

    let stranger = Address::generate(&s.env);
    client.refund(&stranger);
}

/// S6: refunds never depend on the backend's donor list. A donor claims their own refund
/// with one call and no signature from anyone (no keeper, no indexer, no creator).
#[test]
fn donor_self_refund() {
    let s = setup_default();
    let client = init_default(&s, 300);
    let token_client = token::Client::new(&s.env, &s.token_id);

    let d1 = Address::generate(&s.env);
    mint_and_donate(&s.env, &client, &s.token_id, &d1, 30_000_000);
    set_time(&s.env, s.deadline);
    client.finalize();

    s.env.set_auths(&[]); // no mocked authorisations from here on
    client.refund(&d1);
    assert_eq!(token_client.balance(&d1), 30_000_000);
    assert_eq!(token_client.balance(&s.contract_id), 0);
}
