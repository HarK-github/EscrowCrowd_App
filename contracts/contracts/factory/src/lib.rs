#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, Address, BytesN, Env, IntoVal, Map, String,
    Symbol, Val, Vec,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MilestoneSpec {
    pub amount_bps: u32,
    pub due: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CampaignSummary {
    pub creator: Address,
    pub title: String,
    pub meta_cid: String,
    pub milestone_count: u32,
    pub created_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FactoryKey {
    Admin,
    WasmHash,
    All,
    Meta,
}

const TTL_THRESHOLD: u32 = 100_000;
const TTL_BUMP: u32 = 100_000;
const MAX_CID_LEN: u32 = 100;

/// ProjectFactory — deploys, initializes, and registers CrowdfundContract instances in one call.
#[contract]
pub struct ProjectFactory;

#[contractimpl]
impl ProjectFactory {
    /// Configure the admin and stored Crowdfund WASM hash at factory deployment.
    pub fn __constructor(env: Env, admin: Address, wasm_hash: BytesN<32>) {
        env.storage().instance().set(&FactoryKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&FactoryKey::WasmHash, &wasm_hash);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_BUMP);
    }

    /// Update the stored Crowdfund WASM hash (admin only).
    pub fn set_wasm_hash(env: Env, admin: Address, wasm_hash: BytesN<32>) {
        admin.require_auth();
        let stored_admin: Address = env
            .storage()
            .instance()
            .get(&FactoryKey::Admin)
            .expect("Factory not initialized");
        if admin != stored_admin {
            panic!("Only admin can update WASM hash");
        }
        env.storage()
            .instance()
            .set(&FactoryKey::WasmHash, &wasm_hash);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_BUMP);
    }

    /// Deploy a CrowdfundContract instance from the stored WASM hash, initialize it, and register it.
    pub fn create_campaign(
        env: Env,
        creator: Address,
        token: Address,
        goal: i128,
        deadline: u64,
        milestones: Vec<MilestoneSpec>,
        verifiers: Vec<Address>,
        veto_window_secs: u64,
        meta_cid: String,
    ) -> Address {
        creator.require_auth();

        if meta_cid.len() > MAX_CID_LEN {
            panic!("CID exceeds 100 bytes");
        }

        let wasm_hash: BytesN<32> = env
            .storage()
            .instance()
            .get(&FactoryKey::WasmHash)
            .expect("WASM hash not set");

        let mut all_campaigns: Vec<Address> = env
            .storage()
            .instance()
            .get(&FactoryKey::All)
            .unwrap_or(Vec::new(&env));

        let nonce = all_campaigns.len() as u64;
        let mut salt_bytes = [0u8; 32];
        salt_bytes[24..32].copy_from_slice(&nonce.to_be_bytes());
        let salt = BytesN::from_array(&env, &salt_bytes);

        let deployed = env
            .deployer()
            .with_current_contract(salt)
            .deploy_v2(wasm_hash, (env.current_contract_address(),));

        let mut args: Vec<Val> = Vec::new(&env);
        args.push_back(creator.clone().into_val(&env));
        args.push_back(token.into_val(&env));
        args.push_back(goal.into_val(&env));
        args.push_back(deadline.into_val(&env));
        args.push_back(milestones.clone().into_val(&env));
        args.push_back(verifiers.into_val(&env));
        args.push_back(veto_window_secs.into_val(&env));
        args.push_back(meta_cid.clone().into_val(&env));

        env.invoke_contract::<()>(&deployed, &Symbol::new(&env, "init"), args);

        let milestone_count = milestones.len();
        all_campaigns.push_back(deployed.clone());
        env.storage().instance().set(&FactoryKey::All, &all_campaigns);

        let mut meta: Map<Address, CampaignSummary> = env
            .storage()
            .instance()
            .get(&FactoryKey::Meta)
            .unwrap_or(Map::new(&env));

        let summary = CampaignSummary {
            creator: creator.clone(),
            title: String::from_str(&env, ""),
            meta_cid: meta_cid.clone(),
            milestone_count,
            created_at: env.ledger().timestamp(),
        };
        meta.set(deployed.clone(), summary);
        env.storage().instance().set(&FactoryKey::Meta, &meta);

        #[allow(deprecated)]
        env.events().publish(
            (symbol_short!("reg"), deployed.clone()),
            (creator, meta_cid, milestone_count),
        );

        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_BUMP);

        deployed
    }

    /// Get a paginated list of all registered campaigns.
    pub fn get_all_campaigns(env: Env, offset: u32, limit: u32) -> Vec<Address> {
        let all_campaigns: Vec<Address> = env
            .storage()
            .instance()
            .get(&FactoryKey::All)
            .unwrap_or(Vec::new(&env));
        let len = all_campaigns.len();

        let mut result = Vec::new(&env);
        if offset >= len {
            return result;
        }

        let end = core::cmp::min(offset + limit, len);
        for i in offset..end {
            result.push_back(all_campaigns.get(i).unwrap());
        }

        result
    }

    /// Get metadata for a specific campaign.
    pub fn get_campaign_metadata(env: Env, address: Address) -> CampaignSummary {
        let meta: Map<Address, CampaignSummary> = env
            .storage()
            .instance()
            .get(&FactoryKey::Meta)
            .expect("Campaign not found in registry");
        meta.get(address).expect("Campaign not found in registry")
    }

    /// Get the stored Crowdfund WASM hash.
    pub fn get_wasm_hash(env: Env) -> BytesN<32> {
        env.storage()
            .instance()
            .get(&FactoryKey::WasmHash)
            .expect("WASM hash not set")
    }
}

mod test;
