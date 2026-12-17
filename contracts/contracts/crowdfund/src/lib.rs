#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, token, Address, Env, String, Vec,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MilestoneSpec {
    pub amount_bps: u32,
    pub due: u64,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MsStatus {
    Pending = 0,
    Submitted = 1,
    Rejected = 2,
    Approved = 3,
    Vetoed = 4,
    Released = 5,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MilestoneState {
    pub status: MsStatus,
    pub evidence_cid: Option<String>,
    pub report_cid: Option<String>,
    pub review_deadline: u64,
    pub window_end: u64,
    pub round: u32,
    pub veto_weight: i128,
    pub resubmits_after_veto: u32,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Phase {
    Funding = 0,
    Active = 1,
    Completed = 2,
    Cancelled = 3,
    Failed = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CampaignState {
    pub creator: Address,
    pub token: Address,
    pub goal: i128,
    pub deadline: u64,
    pub total_raised: i128,
    pub released: i128,
    pub phase: Phase,
    pub milestone_count: u32,
    pub veto_window_secs: u64,
    pub meta_cid: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Factory,
    Creator,
    Token,
    Goal,
    Deadline,
    TotalRaised,
    Released,
    Phase,
    VetoWindowSecs,
    ReviewTimeoutSecs,
    MetaCid,
    Verifiers,
    Milestones,
    MsState(u32),
    Donation(Address),
    Veto(u32, u32, Address),
    Refunded(Address),
}

const TTL_THRESHOLD: u32 = 100_000;
const TTL_BUMP: u32 = 100_000;
const MAX_CID_LEN: u32 = 100;
const PROD_REVIEW_TIMEOUT_SECS: u64 = 72 * 3600;
const PROD_VETO_CUTOFF_SECS: u64 = 86_400;

fn extend_instance(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_BUMP);
}

fn require_phase(env: &Env, expected: Phase) {
    let phase: Phase = env
        .storage()
        .instance()
        .get(&DataKey::Phase)
        .expect("Campaign not initialized");
    if phase != expected {
        panic!("Invalid campaign phase");
    }
}

fn get_milestone_specs(env: &Env) -> Vec<MilestoneSpec> {
    env.storage()
        .instance()
        .get(&DataKey::Milestones)
        .expect("Campaign not initialized")
}

fn get_ms_state_internal(env: &Env, idx: u32) -> MilestoneState {
    env.storage()
        .instance()
        .get(&DataKey::MsState(idx))
        .expect("Invalid milestone index")
}

fn set_ms_state_internal(env: &Env, idx: u32, state: &MilestoneState) {
    env.storage().instance().set(&DataKey::MsState(idx), state);
}

#[contract]
pub struct CrowdfundContract;

#[contractimpl]
impl CrowdfundContract {
    /// Stores the factory address at deployment time so only the factory may call init().
    pub fn __constructor(env: Env, factory: Address) {
        env.storage().instance().set(&DataKey::Factory, &factory);
        extend_instance(&env);
    }

    /// Initialize a milestone-escrow campaign. Callable only by the factory that deployed it.
    pub fn init(
        env: Env,
        creator: Address,
        token: Address,
        goal: i128,
        deadline: u64,
        milestones: Vec<MilestoneSpec>,
        verifiers: Vec<Address>,
        veto_window_secs: u64,
        meta_cid: String,
    ) {
        let factory: Address = env
            .storage()
            .instance()
            .get(&DataKey::Factory)
            .expect("Factory not configured");
        factory.require_auth();

        if env.storage().instance().has(&DataKey::Creator) {
            panic!("Campaign already initialized");
        }
        if goal <= 0 {
            panic!("Goal must be > 0");
        }
        if deadline <= env.ledger().timestamp() {
            panic!("Deadline must be in the future");
        }
        if veto_window_secs == 0 {
            panic!("Veto window must be > 0");
        }
        if meta_cid.len() > MAX_CID_LEN {
            panic!("CID exceeds 100 bytes");
        }
        if verifiers.is_empty() {
            panic!("At least one verifier required");
        }
        if milestones.is_empty() {
            panic!("At least one milestone required");
        }

        let mut bps_sum: u64 = 0;
        let mut prev_due: u64 = deadline;
        for i in 0..milestones.len() {
            let spec = milestones.get(i).unwrap();
            if spec.amount_bps == 0 {
                panic!("Milestone bps must be > 0");
            }
            if spec.due <= prev_due {
                panic!("Milestone due dates must strictly increase after deadline");
            }
            bps_sum += spec.amount_bps as u64;
            prev_due = spec.due;
        }
        if bps_sum != 10_000 {
            panic!("Milestone bps must sum to 10000");
        }

        // Derive review timeout from veto_window_secs so production (48h+) gets 72h
        // while demo/test mode (e.g. 5 min or seconds) scales proportionally without changing the 8-arg ABI.
        let review_timeout_secs = if veto_window_secs >= PROD_VETO_CUTOFF_SECS {
            PROD_REVIEW_TIMEOUT_SECS
        } else {
            veto_window_secs
        };

        env.storage().instance().set(&DataKey::Creator, &creator);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::Goal, &goal);
        env.storage().instance().set(&DataKey::Deadline, &deadline);
        env.storage().instance().set(&DataKey::TotalRaised, &0i128);
        env.storage().instance().set(&DataKey::Released, &0i128);
        env.storage().instance().set(&DataKey::Phase, &Phase::Funding);
        env.storage()
            .instance()
            .set(&DataKey::VetoWindowSecs, &veto_window_secs);
        env.storage()
            .instance()
            .set(&DataKey::ReviewTimeoutSecs, &review_timeout_secs);
        env.storage().instance().set(&DataKey::MetaCid, &meta_cid);
        env.storage().instance().set(&DataKey::Verifiers, &verifiers);
        env.storage()
            .instance()
            .set(&DataKey::Milestones, &milestones);

        for i in 0..milestones.len() {
            let initial = MilestoneState {
                status: MsStatus::Pending,
                evidence_cid: None,
                report_cid: None,
                review_deadline: 0,
                window_end: 0,
                round: 0,
                veto_weight: 0,
                resubmits_after_veto: 0,
            };
            set_ms_state_internal(&env, i, &initial);
        }

        extend_instance(&env);
    }

    /// Donate funds during the Funding phase before the campaign deadline.
    pub fn donate(env: Env, donor: Address, amount: i128) {
        donor.require_auth();
        require_phase(&env, Phase::Funding);

        let deadline: u64 = env.storage().instance().get(&DataKey::Deadline).unwrap();
        if env.ledger().timestamp() >= deadline {
            panic!("Campaign funding ended");
        }
        if amount <= 0 {
            panic!("Amount must be > 0");
        }

        let token_id: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let token_client = token::Client::new(&env, &token_id);
        token_client.transfer(&donor, &env.current_contract_address(), &amount);

        let total_raised: i128 = env.storage().instance().get(&DataKey::TotalRaised).unwrap();
        env.storage()
            .instance()
            .set(&DataKey::TotalRaised, &(total_raised + amount));

        let donation_key = DataKey::Donation(donor.clone());
        let prev: i128 = env.storage().persistent().get(&donation_key).unwrap_or(0);
        env.storage()
            .persistent()
            .set(&donation_key, &(prev + amount));
        env.storage()
            .persistent()
            .extend_ttl(&donation_key, TTL_THRESHOLD, TTL_BUMP);

        #[allow(deprecated)]
        env.events()
            .publish((symbol_short!("donate"), donor), amount);

        extend_instance(&env);
    }

    /// Transition Funding -> Active (goal met) or Failed (goal missed) after deadline. Callable by anyone.
    pub fn finalize(env: Env) {
        require_phase(&env, Phase::Funding);

        let deadline: u64 = env.storage().instance().get(&DataKey::Deadline).unwrap();
        if env.ledger().timestamp() < deadline {
            panic!("Deadline not reached");
        }

        let goal: i128 = env.storage().instance().get(&DataKey::Goal).unwrap();
        let total_raised: i128 = env.storage().instance().get(&DataKey::TotalRaised).unwrap();

        let new_phase = if total_raised >= goal {
            Phase::Active
        } else {
            Phase::Failed
        };
        env.storage().instance().set(&DataKey::Phase, &new_phase);

        #[allow(deprecated)]
        env.events()
            .publish((symbol_short!("final"),), new_phase as u32);

        extend_instance(&env);
    }

    /// Creator submits evidence CID for milestone `idx` in order and before its due timestamp.
    pub fn submit_milestone(env: Env, creator: Address, idx: u32, evidence_cid: String) {
        creator.require_auth();
        require_phase(&env, Phase::Active);

        let stored_creator: Address = env.storage().instance().get(&DataKey::Creator).unwrap();
        if creator != stored_creator {
            panic!("Only creator can submit");
        }
        if evidence_cid.len() > MAX_CID_LEN {
            panic!("CID exceeds 100 bytes");
        }

        let specs = get_milestone_specs(&env);
        if idx >= specs.len() {
            panic!("Invalid milestone index");
        }
        let spec = specs.get(idx).unwrap();
        let now = env.ledger().timestamp();
        if now > spec.due {
            panic!("Milestone due date passed");
        }

        if idx > 0 {
            let prev_ms = get_ms_state_internal(&env, idx - 1);
            if prev_ms.status != MsStatus::Released {
                panic!("Previous milestone not released");
            }
        }

        let mut ms = get_ms_state_internal(&env, idx);
        match ms.status {
            MsStatus::Pending | MsStatus::Rejected => {}
            MsStatus::Vetoed => {
                if ms.resubmits_after_veto != 0 {
                    panic!("Resubmit limit reached after veto");
                }
                ms.resubmits_after_veto = 1;
            }
            _ => panic!("Milestone cannot be submitted in current status"),
        }

        let review_timeout: u64 = env
            .storage()
            .instance()
            .get(&DataKey::ReviewTimeoutSecs)
            .unwrap();

        ms.status = MsStatus::Submitted;
        ms.evidence_cid = Some(evidence_cid.clone());
        ms.round += 1;
        ms.veto_weight = 0;
        ms.review_deadline = now + review_timeout;

        set_ms_state_internal(&env, idx, &ms);

        #[allow(deprecated)]
        env.events()
            .publish((symbol_short!("ms_sub"), idx, ms.round), evidence_cid);

        extend_instance(&env);
    }

    /// Registered verifier attests approve/reject with a report CID before review_deadline.
    pub fn attest(env: Env, verifier: Address, idx: u32, approve: bool, report_cid: String) {
        verifier.require_auth();
        require_phase(&env, Phase::Active);

        let verifiers: Vec<Address> = env.storage().instance().get(&DataKey::Verifiers).unwrap();
        let mut is_verifier = false;
        for i in 0..verifiers.len() {
            if verifiers.get(i).unwrap() == verifier {
                is_verifier = true;
                break;
            }
        }
        if !is_verifier {
            panic!("Unauthorized verifier");
        }
        if report_cid.len() > MAX_CID_LEN {
            panic!("CID exceeds 100 bytes");
        }

        let specs = get_milestone_specs(&env);
        if idx >= specs.len() {
            panic!("Invalid milestone index");
        }

        let mut ms = get_ms_state_internal(&env, idx);
        if ms.status != MsStatus::Submitted {
            panic!("Milestone not submitted");
        }

        let now = env.ledger().timestamp();
        if now > ms.review_deadline {
            panic!("Review deadline passed");
        }

        ms.report_cid = Some(report_cid.clone());
        if approve {
            let veto_window: u64 = env
                .storage()
                .instance()
                .get(&DataKey::VetoWindowSecs)
                .unwrap();
            ms.status = MsStatus::Approved;
            ms.window_end = now + veto_window;
        } else {
            ms.status = MsStatus::Rejected;
        }

        set_ms_state_internal(&env, idx, &ms);

        #[allow(deprecated)]
        env.events()
            .publish((symbol_short!("ms_att"), idx, ms.round), (approve, report_cid));

        extend_instance(&env);
    }

    /// Expire a stalled Submitted milestone once now > review_deadline -> Rejected. Callable by anyone.
    pub fn expire_review(env: Env, idx: u32) {
        require_phase(&env, Phase::Active);

        let specs = get_milestone_specs(&env);
        if idx >= specs.len() {
            panic!("Invalid milestone index");
        }

        let mut ms = get_ms_state_internal(&env, idx);
        if ms.status != MsStatus::Submitted {
            panic!("Milestone not submitted");
        }

        let now = env.ledger().timestamp();
        if now <= ms.review_deadline {
            panic!("Review deadline not passed");
        }

        ms.status = MsStatus::Rejected;
        set_ms_state_internal(&env, idx, &ms);

        #[allow(deprecated)]
        env.events()
            .publish((symbol_short!("ms_exp"), idx, ms.round), now);

        extend_instance(&env);
    }

    /// Donor vetoes an Approved milestone during its veto window; >= 33% total_raised flips to Vetoed.
    pub fn veto(env: Env, donor: Address, idx: u32) {
        donor.require_auth();
        require_phase(&env, Phase::Active);

        let specs = get_milestone_specs(&env);
        if idx >= specs.len() {
            panic!("Invalid milestone index");
        }

        let donation: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::Donation(donor.clone()))
            .unwrap_or(0);
        if donation <= 0 {
            panic!("Not a donor");
        }

        let mut ms = get_ms_state_internal(&env, idx);
        if ms.status != MsStatus::Approved {
            panic!("Milestone not approved");
        }
        if env.ledger().timestamp() >= ms.window_end {
            panic!("Veto window closed");
        }

        let veto_key = DataKey::Veto(idx, ms.round, donor.clone());
        if env.storage().persistent().get::<_, bool>(&veto_key).unwrap_or(false) {
            panic!("Already vetoed this round");
        }
        env.storage().persistent().set(&veto_key, &true);
        env.storage()
            .persistent()
            .extend_ttl(&veto_key, TTL_THRESHOLD, TTL_BUMP);

        ms.veto_weight += donation;
        let total_raised: i128 = env.storage().instance().get(&DataKey::TotalRaised).unwrap();
        if ms.veto_weight * 100 >= total_raised * 33 {
            ms.status = MsStatus::Vetoed;
        }

        set_ms_state_internal(&env, idx, &ms);

        #[allow(deprecated)]
        env.events()
            .publish((symbol_short!("ms_veto"), idx, ms.round), (donor, ms.veto_weight));

        extend_instance(&env);
    }

    /// Release funds for an Approved milestone after its veto window expires. Callable by anyone.
    pub fn release(env: Env, idx: u32) {
        require_phase(&env, Phase::Active);

        let specs = get_milestone_specs(&env);
        let len = specs.len();
        if idx >= len {
            panic!("Invalid milestone index");
        }

        let mut ms = get_ms_state_internal(&env, idx);
        if ms.status != MsStatus::Approved {
            panic!("Milestone not approved");
        }
        if env.ledger().timestamp() < ms.window_end {
            panic!("Veto window still open");
        }

        let total_raised: i128 = env.storage().instance().get(&DataKey::TotalRaised).unwrap();
        let released: i128 = env.storage().instance().get(&DataKey::Released).unwrap();
        let spec = specs.get(idx).unwrap();

        let is_last = idx == len - 1;
        let payout = if is_last {
            total_raised - released
        } else {
            total_raised * (spec.amount_bps as i128) / 10_000
        };

        ms.status = MsStatus::Released;
        set_ms_state_internal(&env, idx, &ms);

        env.storage()
            .instance()
            .set(&DataKey::Released, &(released + payout));
        if is_last {
            env.storage()
                .instance()
                .set(&DataKey::Phase, &Phase::Completed);
        }

        let creator: Address = env.storage().instance().get(&DataKey::Creator).unwrap();
        let token_id: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let token_client = token::Client::new(&env, &token_id);
        token_client.transfer(&env.current_contract_address(), &creator, &payout);

        #[allow(deprecated)]
        env.events().publish((symbol_short!("ms_rel"), idx), payout);

        extend_instance(&env);
    }

    /// Cancel an Active campaign if a milestone is overdue in Pending/Rejected/Vetoed or vetoed twice.
    pub fn cancel_overdue(env: Env, idx: u32) {
        require_phase(&env, Phase::Active);

        let specs = get_milestone_specs(&env);
        if idx >= specs.len() {
            panic!("Invalid milestone index");
        }
        let spec = specs.get(idx).unwrap();
        let ms = get_ms_state_internal(&env, idx);
        let now = env.ledger().timestamp();

        let vetoed_twice = ms.status == MsStatus::Vetoed && ms.resubmits_after_veto == 1;
        let overdue_unsubmitted = matches!(
            ms.status,
            MsStatus::Pending | MsStatus::Rejected | MsStatus::Vetoed
        ) && now > spec.due;

        if !vetoed_twice && !overdue_unsubmitted {
            panic!("Milestone is not cancellable");
        }

        env.storage()
            .instance()
            .set(&DataKey::Phase, &Phase::Cancelled);

        #[allow(deprecated)]
        env.events().publish((symbol_short!("cancel"), idx), now);

        extend_instance(&env);
    }

    /// Refund a donor (full if Failed, pro-rata remaining if Cancelled). Callable by anyone; pays donor only.
    pub fn refund(env: Env, donor: Address) {
        let phase: Phase = env
            .storage()
            .instance()
            .get(&DataKey::Phase)
            .expect("Campaign not initialized");
        if phase != Phase::Failed && phase != Phase::Cancelled {
            panic!("Campaign is not refundable");
        }

        let donation: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::Donation(donor.clone()))
            .unwrap_or(0);
        if donation <= 0 {
            panic!("No donation to refund");
        }

        let refunded_key = DataKey::Refunded(donor.clone());
        if env
            .storage()
            .persistent()
            .get::<_, bool>(&refunded_key)
            .unwrap_or(false)
        {
            panic!("Already refunded");
        }
        env.storage().persistent().set(&refunded_key, &true);
        env.storage()
            .persistent()
            .extend_ttl(&refunded_key, TTL_THRESHOLD, TTL_BUMP);

        let total_raised: i128 = env.storage().instance().get(&DataKey::TotalRaised).unwrap();
        let released: i128 = env.storage().instance().get(&DataKey::Released).unwrap();
        let amount = donation * (total_raised - released) / total_raised;

        let token_id: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let token_client = token::Client::new(&env, &token_id);
        token_client.transfer(&env.current_contract_address(), &donor, &amount);

        #[allow(deprecated)]
        env.events().publish((symbol_short!("refund"), donor), amount);

        extend_instance(&env);
    }

    /// Read-only campaign summary state.
    pub fn get_campaign_state(env: Env) -> CampaignState {
        if !env.storage().instance().has(&DataKey::Creator) {
            panic!("Campaign not initialized");
        }
        let specs = get_milestone_specs(&env);
        CampaignState {
            creator: env.storage().instance().get(&DataKey::Creator).unwrap(),
            token: env.storage().instance().get(&DataKey::Token).unwrap(),
            goal: env.storage().instance().get(&DataKey::Goal).unwrap(),
            deadline: env.storage().instance().get(&DataKey::Deadline).unwrap(),
            total_raised: env.storage().instance().get(&DataKey::TotalRaised).unwrap(),
            released: env.storage().instance().get(&DataKey::Released).unwrap(),
            phase: env.storage().instance().get(&DataKey::Phase).unwrap(),
            milestone_count: specs.len(),
            veto_window_secs: env
                .storage()
                .instance()
                .get(&DataKey::VetoWindowSecs)
                .unwrap(),
            meta_cid: env.storage().instance().get(&DataKey::MetaCid).unwrap(),
        }
    }

    /// Read-only state for milestone `idx`.
    pub fn get_milestone(env: Env, idx: u32) -> MilestoneState {
        get_ms_state_internal(&env, idx)
    }

    /// Read-only spec (amount_bps, due) for milestone `idx`.
    pub fn get_milestone_spec(env: Env, idx: u32) -> MilestoneSpec {
        let specs = get_milestone_specs(&env);
        specs.get(idx).expect("Invalid milestone index")
    }

    /// Read-only recorded donation for `donor`.
    pub fn get_donation(env: Env, donor: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Donation(donor))
            .unwrap_or(0)
    }
}

mod test;
