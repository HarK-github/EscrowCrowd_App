# EscrowCrowd Soroban Smart Contracts

This directory contains the Soroban smart contracts powering the EscrowCrowd platform on the Stellar network.

## Contracts

### 1. `crowdfund`
Milestone escrow, one instance per campaign, deployed and initialised by the factory:
- **`init`** (factory only): creator, token, goal, deadline, milestones (`amount_bps` summing to 10000, increasing `due`), verifiers, veto window, metadata CID.
- **`donate(donor, amount)`**: escrows funds during the funding window. Donations past the goal are accepted.
- **`finalize`**: after the deadline, moves the campaign to `Active` (goal met) or `Failed`.
- **`submit_milestone`** (creator), **`attest`** (verifier), **`expire_review`**, **`veto`** (donors, weighted by donation), **`release`**, **`cancel_overdue`**: the milestone lifecycle; funds leave escrow only through `release`.
- **`refund(donor)`**: callable by anyone once the campaign is `Failed` or `Cancelled`; pays the donor their pro-rata share of what is unreleased.
- Getters: `get_campaign_state`, `get_milestone`, `get_milestone_spec`, `get_donation`.

### 2. `factory`
Deploys and registers campaigns:
- **`create_campaign`**: deploys a `crowdfund` instance from the stored WASM hash, initialises it and registers it (one persistent entry per campaign).
- **`get_all_campaigns(offset, limit)`**: paginated campaign addresses.
- **`get_campaign_metadata(address)`**: creator, metadata CID, milestone count, creation time; fails for unregistered addresses.
- **`set_wasm_hash`** (admin), **`get_wasm_hash`**.

### 3. `policy_account`
A custom account for a backer and their AI agent: the owner key is unrestricted; an agent session key may only `donate`/`veto` within on-chain caps. See [docs/ARCHITECTURE.md §2.3](../docs/ARCHITECTURE.md).

## Building & Testing

Build the WASM first (the factory and policy_account tests import `crowdfund.wasm`), then test:
```bash
cargo build --target wasm32v1-none --release
cargo test
```
