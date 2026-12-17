#![no_std]
//! `policy_account`: a custom account for a backer and their agent (ARCHITECTURE §2.3).
//!
//! `__check_auth` approves a payload signed by the owner key without limits, or by an agent
//! session key within its `AgentPolicy`: allowed functions, allowed campaigns, a per-transaction
//! cap and a per-period cap on `donate` amounts. A token `transfer` is allowed only as the nested
//! transfer of an allowed `donate`, to the same campaign, for the same amount.
//! `revoke_agent` is the kill switch.

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    symbol_short, vec, Address, BytesN, Env, IntoVal, Symbol, TryFromVal, Val, Vec,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentPolicy {
    pub allowed_fns: Vec<Symbol>,
    /// `None` means: any campaign registered in the factory given at deploy time.
    pub allowed_contracts: Option<Vec<Address>>,
    pub per_tx_cap: i128,
    pub period_cap: i128,
    pub period_secs: u64,
    pub expires_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccSignature {
    pub public_key: BytesN<32>,
    pub signature: BytesN<64>,
}

/// Spend of one agent key in its current period.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Spend {
    pub period_start: u64,
    pub spent: i128,
}

#[contracttype]
enum DataKey {
    Owner,
    Factory,
    Agent(BytesN<32>),
    Spend(BytesN<32>),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PolicyError {
    UnknownSigner = 1,
    KeyExpired = 2,
    FnNotAllowed = 3,
    ContractNotAllowed = 4,
    OverTxCap = 5,
    OverPeriodCap = 6,
    TransferNotAllowed = 7,
    NotAllowed = 8,
    BadArgs = 9,
    BadPolicy = 10,
}

const TTL_THRESHOLD: u32 = 17_280; // ~1 day
const TTL_BUMP: u32 = 518_400; // ~30 days

#[contract]
pub struct PolicyAccount;

#[contractimpl]
impl PolicyAccount {
    pub fn __constructor(env: Env, owner: BytesN<32>, factory: Option<Address>) {
        env.storage().instance().set(&DataKey::Owner, &owner);
        if let Some(f) = factory {
            env.storage().instance().set(&DataKey::Factory, &f);
        }
    }

    /// Owner only (the account authorises itself, which only the owner key can do).
    pub fn add_agent(env: Env, key: BytesN<32>, policy: AgentPolicy) -> Result<(), PolicyError> {
        env.current_contract_address().require_auth();
        if policy.per_tx_cap <= 0
            || policy.period_cap < policy.per_tx_cap
            || policy.period_secs == 0
            || policy.allowed_fns.is_empty()
        {
            return Err(PolicyError::BadPolicy);
        }
        let store = env.storage().persistent();
        store.set(&DataKey::Agent(key.clone()), &policy);
        store.extend_ttl(&DataKey::Agent(key.clone()), TTL_THRESHOLD, TTL_BUMP);
        store.remove(&DataKey::Spend(key.clone()));
        #[allow(deprecated)]
        env.events().publish((symbol_short!("agent_add"), key), policy.per_tx_cap);
        Ok(())
    }

    /// Kill switch: the key can no longer authorise anything.
    pub fn revoke_agent(env: Env, key: BytesN<32>) {
        env.current_contract_address().require_auth();
        env.storage().persistent().remove(&DataKey::Agent(key.clone()));
        env.storage().persistent().remove(&DataKey::Spend(key.clone()));
        #[allow(deprecated)]
        env.events().publish((symbol_short!("agent_rev"), key), ());
    }

    pub fn get_agent(env: Env, key: BytesN<32>) -> Option<AgentPolicy> {
        env.storage().persistent().get(&DataKey::Agent(key))
    }

    pub fn get_spend(env: Env, key: BytesN<32>) -> Option<Spend> {
        env.storage().persistent().get(&DataKey::Spend(key))
    }

    pub fn get_owner(env: Env) -> BytesN<32> {
        env.storage().instance().get(&DataKey::Owner).unwrap()
    }
}

fn arg<T: TryFromVal<Env, Val>>(env: &Env, args: &Vec<Val>, i: u32) -> Result<T, PolicyError> {
    let v = args.get(i).ok_or(PolicyError::BadArgs)?;
    T::try_from_val(env, &v).map_err(|_| PolicyError::BadArgs)
}

fn campaign_allowed(env: &Env, policy: &AgentPolicy, campaign: &Address) -> bool {
    if let Some(list) = &policy.allowed_contracts {
        return list.contains(campaign);
    }
    let factory: Option<Address> = env.storage().instance().get(&DataKey::Factory);
    match factory {
        // The factory panics for unknown campaigns, so a successful call means "registered".
        Some(f) => matches!(
            env.try_invoke_contract::<Val, soroban_sdk::Error>(
                &f,
                &Symbol::new(env, "get_campaign_metadata"),
                vec![env, campaign.into_val(env)],
            ),
            Ok(Ok(_))
        ),
        None => false,
    }
}

#[contractimpl]
impl CustomAccountInterface for PolicyAccount {
    type Signature = AccSignature;
    type Error = PolicyError;

    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: AccSignature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), PolicyError> {
        // Panics (fails the auth) on a bad signature.
        env.crypto().ed25519_verify(
            &signature.public_key,
            &signature_payload.into(),
            &signature.signature,
        );

        let owner: BytesN<32> = env.storage().instance().get(&DataKey::Owner).unwrap();
        if signature.public_key == owner {
            return Ok(());
        }

        let key = signature.public_key;
        let policy: AgentPolicy = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(key.clone()))
            .ok_or(PolicyError::UnknownSigner)?;
        let now = env.ledger().timestamp();
        if now >= policy.expires_at {
            return Err(PolicyError::KeyExpired);
        }

        let me = env.current_contract_address();
        let donate = symbol_short!("donate");
        let transfer = Symbol::new(&env, "transfer");
        let mut spend: i128 = 0;
        let mut donations: Vec<(Address, i128)> = Vec::new(&env);
        let mut transfers: Vec<Vec<Val>> = Vec::new(&env);

        for ctx in auth_contexts.iter() {
            let c = match ctx {
                Context::Contract(c) => c,
                _ => return Err(PolicyError::NotAllowed), // no contract deployments
            };
            if c.contract == me {
                return Err(PolicyError::NotAllowed); // add_agent / revoke_agent: owner only
            }
            if c.fn_name == transfer {
                transfers.push_back(c.args.clone());
                continue;
            }
            if !policy.allowed_fns.contains(&c.fn_name) {
                return Err(PolicyError::FnNotAllowed);
            }
            if !campaign_allowed(&env, &policy, &c.contract) {
                return Err(PolicyError::ContractNotAllowed);
            }
            // Every campaign call this account authorises names it as the donor / backer.
            let who: Address = arg(&env, &c.args, 0)?;
            if who != me {
                return Err(PolicyError::BadArgs);
            }
            if c.fn_name == donate {
                let amount: i128 = arg(&env, &c.args, 1)?;
                if amount <= 0 || amount > policy.per_tx_cap {
                    return Err(PolicyError::OverTxCap);
                }
                spend = spend.checked_add(amount).ok_or(PolicyError::BadArgs)?;
                donations.push_back((c.contract.clone(), amount));
            }
        }

        // Each transfer must be the nested transfer of one allowed donate: me -> campaign, same amount.
        for t in transfers.iter() {
            let from: Address = arg(&env, &t, 0)?;
            let to: Address = arg(&env, &t, 1)?;
            let amount: i128 = arg(&env, &t, 2)?;
            let found = donations
                .iter()
                .position(|(campaign, a)| from == me && campaign == to && a == amount);
            match found {
                Some(i) => {
                    donations.remove(i as u32);
                }
                None => return Err(PolicyError::TransferNotAllowed),
            }
        }

        if spend > 0 {
            let spend_key = DataKey::Spend(key);
            let store = env.storage().persistent();
            let mut state: Spend = store.get(&spend_key).unwrap_or(Spend {
                period_start: now,
                spent: 0,
            });
            if now >= state.period_start.saturating_add(policy.period_secs) {
                state = Spend {
                    period_start: now,
                    spent: 0,
                };
            }
            let total = state.spent.checked_add(spend).ok_or(PolicyError::BadArgs)?;
            if total > policy.period_cap {
                return Err(PolicyError::OverPeriodCap);
            }
            state.spent = total;
            store.set(&spend_key, &state);
            store.extend_ttl(&spend_key, TTL_THRESHOLD, TTL_BUMP);
        }
        Ok(())
    }
}

mod test;
