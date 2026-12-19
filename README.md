# EscrowCrowd: Decentralized Crowdfunding & Escrow on Stellar

[![Vercel Deployment](https://img.shields.io/badge/Vercel-Deployed-black?logo=vercel)](https://escrow-crowd.vercel.app)
[![Stellar Network](https://img.shields.io/badge/Stellar-Testnet-blue)](https://stellar.org)
[![CI Pipeline](https://github.com/HarK-github/EscrowCrowd_App/actions/workflows/ci.yml/badge.svg)](https://github.com/HarK-github/EscrowCrowd_App/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

**EscrowCrowd** is a decentralized, trustless crowdfunding and escrow platform built on the **Stellar network** using **Soroban smart contracts**. It guarantees that backer funds are held in transparent, automated escrow and only released to campaign creators when target funding goals are achieved before deadlines. If a campaign fails to reach its goal, backers are guaranteed refunds without intermediaries.

> **Upgrading to PledgeProof:** See [PLAN.md](PLAN.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and the legacy [docs/documentation.md](docs/documentation.md).

---

## Demo video: https://drive.google.com/file/d/1mgehQliBfAuGfMMY_2ceGnMjw4RyBaim/view?usp=sharing

## 🌟 Application Preview

![Landing Page](./frontend/src/assets/Stellar-dApp-front.png)

| Dashboard | Launch Builder + Floating Copilot | Floating Copilot (Landing) |
|---|---|---|
| ![Dashboard](./frontend/public/screenshots/dashboard.png) | ![Launch & Copilot](./frontend/public/screenshots/launch-copilot.png) | ![Landing Copilot](./frontend/public/screenshots/landing-copilot.png) |

| Wallet Selection | Connecting Wallet | Transaction Popup | Transaction Complete |
|---|---|---|---|
| ![Wallet Selection](./frontend/public/screenshots/disconnected.png) | ![Connecting Wallet](./frontend/public/screenshots/connecting.png) | ![Transaction Popup](./frontend/public/screenshots/transaction_popup1.png) | ![Transaction Complete](./frontend/public/screenshots/transaction%20complete.png) |

---

## ✨ Key Features

- **Smart Contract Escrow:** Absolute trust. Backers' XLM is locked securely by Soroban until funding goals and deadlines are validated on-chain.
- **Inter-Contract Reputation Badges *(Planned)*:** Future integration for awarding "Top Supporter" badges on contributions $\ge 100\text{ XLM}$ (the `RewardBadge` contract source is not in this repository and `CrowdfundContract::donate()` does not invoke it yet).
- **Hybrid Real-Time Architecture:** A dedicated Node.js/Socket.IO backend continuously indexes blockchain events, streaming live donation feeds and progress bar updates instantly to the UI.
- **Graceful Decentralized Fallback:** If the backend socket disconnects, the frontend seamlessly degrades to direct on-chain Soroban RPC polling, ensuring 100% uptime without a centralized single point of failure.
- **Automated Refund Protection:** Guaranteed `refund(donor)` claims for unmet funding goals after the campaign deadline.
- **Stellar Speed:** Near-instant settlement and low transaction fees on Stellar Testnet.
- **Modern Responsive UI:** Glassmorphism, dynamic animations, mobile-first responsive stacking, and accessible touch targets down to 320px.

---

## 🏛️ Smart Contract Architecture

The repository contains three Soroban smart contracts:

1. **CrowdfundContract (`CANOYAM53...7AYA`)**: The core escrow vault (`contracts/contracts/crowdfund`). It locks contributed XLM, tracks deadline timestamps and goal thresholds, manages donor contribution ledgers, and handles creator withdrawals or donor refunds when a campaign fails to meet its goal.
2. **ProjectFactory (`contracts/contracts/factory`)**: An on-chain registry (`register_campaign`, `get_all_campaigns`, `get_campaign_metadata`) for discovering deployed campaigns.
3. **policy_account (`contracts/contracts/policy_account`)**: A Soroban custom account for a backer. The owner key can do anything; an AI agent session key can only `donate`/`veto` on registered campaigns, within a per-transaction cap, a per-period cap and an expiry, all enforced on-chain in `__check_auth`. `revoke_agent` is the kill switch. See [docs/ARCHITECTURE.md §2.3](docs/ARCHITECTURE.md).

> **Planned (`RewardBadge`):** Inter-contract `award_badge()` invocations via `env.try_invoke_contract()` are planned for a later milestone; `CrowdfundContract::donate()` currently only transfers tokens and updates escrow state.

```mermaid
flowchart TD
    A["Backer / Donor"] -->|"1. donate(amount)"| B["CrowdfundContract"]
    B -->|"Verifies active deadline"| B
    B -->|"Holds XLM in trustless escrow"| B
    B -->|"Updates contribution state & emits donate event"| B
```

---

## 🤖 Agents

| Agent | File | Keys it holds | What it does |
|---|---|---|---|
| Verifier | `agent/verifier.js` | verifier key (can only `attest`) | Checks evidence hashes and checklist coverage in code, asks an LLM for a structured verdict, approves only when every item is met with no fraud signals |
| Keepers | `agent/keepers.js` | keeper key (no funds) | Calls `finalize`, `expire_review`, `release`, `cancel_overdue`, `refund` when they are due |
| Creator copilot | `agent/copilot.js`, `agent/mcp.js` | none | Drafts milestones and returns an **unsigned** `create_campaign` XDR |
| Backer agent (Phase 4) | `agent/backer.js` | `policy_account` session key | Donates to campaigns matching the backer's keywords within a budget; vetoes approved milestones whose verifier report shows red flags |

Run the backer agent with `cd agent && npm run backer` after setting the `BACKER_*` variables (see `.env.example`). To create the account and register a session key on testnet, run `scripts/phase4-demo.sh`.

---

## 🔗 Relationship to Freelancer Escrow Network

This crowdfunding dApp serves as a concrete, production-ready implementation of the core **trust-and-transparency escrow pattern** designed for our larger **Freelancer Escrow Network** architecture. By enforcing decentralized escrow custody, multi-wallet authentication, and cross-contract event verification within Soroban, EscrowCrowd demonstrates the foundational building blocks required for milestone-gated freelance payments and decentralized reputation tracking on Stellar.

---

## 🔍 On-Chain Contract Transparency Panel

EscrowCrowd includes an integrated **Contract Transparency Panel** directly in the UI (available on both the Landing page and Dashboard):

- **Live Ledger Sequence Pulse:** Real-time synchronization displaying the latest Stellar Testnet ledger sequence via Soroban RPC.
- **Direct Explorer Links:** One-click navigation to verified contract addresses on [Stellar Expert Explorer](https://stellar.expert).
- **Verified Transaction Proofs:** Live links to the deployment transaction and on-chain cross-contract execution proofs.
- **One-Click Address Copy:** Instant clipboard copy with visual confirmation feedback.

### Verified Testnet Deployments & Proofs

| Contract / Action | Address / Transaction Hash | Explorer Link |
|---|---|---|
| **Crowdfund Escrow Contract** | `CANOYAM53C5Q6DNECYVNIQAQN5VI4GMWRXPGQ6CDTHNZBWPBAJ3A7AYA` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CANOYAM53C5Q6DNECYVNIQAQN5VI4GMWRXPGQ6CDTHNZBWPBAJ3A7AYA) |
| **Deployment Transaction** | `93e4b3b2fc78ef5bfd1bf4cd31364c0f1c1cf63cb3164767c9c547780957168a` | [View Deployment Tx](https://stellar.expert/explorer/testnet/tx/93e4b3b2fc78ef5bfd1bf4cd31364c0f1c1cf63cb3164767c9c547780957168a) |

### Testnet deployment (Phase 1)

| Artifact | Value | Explorer Link |
|---|---|---|
| **ProjectFactory Contract** | `CB7IL2VZYRPTFF5QPKIS6RP6FG7U2GX64JFRDTVUJGVJ5673NCD2KB6R` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CB7IL2VZYRPTFF5QPKIS6RP6FG7U2GX64JFRDTVUJGVJ5673NCD2KB6R) |
| **Crowdfund WASM Hash** | `da8a0e8ef6c5b0c17bdcbbf7b3fa309d40741458bf32f962bd68397a8a0fdf4f` | — |
| **Demo Campaign (via Factory)** | `CAH6UXB25MDGOZMXTPTCA3ABFHUMYWOKTXGXNEBF2PZNUYXJKADALTUD` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CAH6UXB25MDGOZMXTPTCA3ABFHUMYWOKTXGXNEBF2PZNUYXJKADALTUD) |


### Testnet deployment (Phase 4: policy account + backer agent)

| Step | Result |
|---|---|
| `policy_account` (owner `backer3`, any factory campaign) | [`CCVXSJD6…KCB7`](https://stellar.expert/explorer/testnet/contract/CCVXSJD6PUMWSVDUDHQ4O5Y3K7PB4RVRQAS2V76MDNXL2XLSAUSJKCB7) |
| Campaign | [`CAFUDY2H…VNFI`](https://stellar.expert/explorer/testnet/contract/CAFUDY2HQSJFJFVPWEYJIHC7ZFFNNAUDDONSEMPO5DTC3FDWVVAUVNFI) |
| `add_agent` signed by the owner key (50 XLM/tx, 100 XLM/day) | [`4e5437dd6a…`](https://stellar.expert/explorer/testnet/tx/4e5437dd6ab7d8c60ef15ea62f2b283662c4fd40cd971bf411a677678929a89d) |
| Agent session key donates 40 XLM ✅ | [`45952433ea…`](https://stellar.expert/explorer/testnet/tx/45952433ea1a05ddf7bef02f9d2c496f3c9e14002e6262bd68ee1f7b34a7cdfd) |
| Agent tries 55 XLM ❌ | refused by `__check_auth` (`Error(Auth, InvalidAction)`), never submitted |
| `revoke_agent` (kill switch) | [`83e560f498…`](https://stellar.expert/explorer/testnet/tx/83e560f498afa094ad0ae138d1f4983195a97b85a972ae32558af53ef5572b0d) |
| Revoked key tries 10 XLM ❌ | refused by `__check_auth` |

---

### 1. Contract Registry (`ProjectFactory`)
`ProjectFactory` maintains an on-chain registry of campaigns and their metadata (`register_campaign`, `get_all_campaigns`, `get_campaign_metadata`), allowing the frontend to discover registered campaigns. (Factory-driven WASM deployment is planned in [PLAN.md](PLAN.md) Phase 1; `RewardBadge` integration is planned.)

### 2. Hybrid Real-Time Event Indexing (Implemented)
Initially, the frontend queried the Stellar RPC directly to discover campaigns and poll for donation events. However, polling scales poorly with thousands of users.

To solve this, EscrowCrowd implements a **hybrid architecture**:
- **Centralized Speed (Node.js Backend):** A lightweight `backend/server.js` acts as an indexer, constantly tailing the Stellar ledger for contract events. When a donation occurs, it instantly pushes a `new_donation` event via **Socket.IO** to connected clients, resulting in snappy, zero-latency UI updates for the Activity Feed and Campaign Progress bars.
- **Decentralized Reliability (RPC Fallback):** The React frontend is built with graceful degradation. If the backend server goes down, the frontend automatically switches back to decentralized RPC polling. The UI never goes stale, prioritizing decentralization and reliability while optimizing for UX.

---

## ⚡ Gasless Donations (Fee-Bump Relayer)

To remove friction for new users who may not have enough XLM to cover transaction fees and the minimum account reserve, EscrowCrowd implements a **Gasless Donation Flow** utilizing Stellar's native `FeeBumpTransaction`.

This architecture allows the platform to sponsor transaction fees while maintaining a completely **trustless, non-custodial** guarantee for user funds.

### 1. Normal Donation Flow

In a standard transaction, the user pays both the donation amount and the network fee from their own wallet:

```mermaid
sequenceDiagram
    participant U as Browser (User Wallet)
    participant S as Stellar Network
    U->>U: 1. Build & Simulate Tx
    U->>U: 2. Sign Tx (User pays 10 XLM + Fee)
    U->>S: 3. Submit
    S->>S: Validates signature & fee
    S-->>U: confirms
```

### 2. Gasless Donation Flow (Fee Sponsorship)

In the gasless flow, the user still signs the core transaction (proving they authorized the transfer of their 10 XLM), but the backend wraps it in a fee-bump envelope signed by the platform's sponsor account. The platform pays the fee, but the backend never holds the user's funds.

```mermaid
sequenceDiagram
    participant U as Browser (User)
    participant B as Backend (Relayer)
    participant S as Stellar Network
    U->>U: 1. Build & Simulate
    U->>U: 2. Sign INNER Tx (Authorizes 10 XLM)
    U->>B: 3. POST /api/sponsor-tx
    B->>B: Decode & Validate XDR
    Note over B: Check whitelist & function
    Note over B: Verify fee ceiling
    Note over B: Confirm timebounds
    Note over B: Reject unexpected auth
    B->>B: Server-side Re-simulation (Guards against drain attacks)
    B->>B: Rate Limiting (IP + Wallet)
    B->>B: Wrap in FeeBumpTransaction
    B->>B: Sign OUTER Tx (Sponsor Key - Authorizes Fee Payment)
    B->>S: Submit
    S->>S: confirms
    S-->>B: confirms
    B-->>U: Returns { txHash }
```

### Security & Limits
- **Server-Side Re-Simulation:** The backend re-simulates the user's signed XDR before signing the fee-bump to ensure the transaction will succeed, preventing attackers from draining the sponsor's balance with failing transactions.
- **Strict Validation:** The backend enforces an 8-point validation checklist (e.g., exactly one operation, must be `invokeHostFunction`, contract must be registered in `FACTORY_CONTRACT_ID` (or be `FACTORY_CONTRACT_ID` for `create_campaign`), and function must be in `ALLOWED_FUNCTIONS`).
- **Sliding-Window Rate Limiting:** Enforced per IP address and per wallet address to prevent spam.

---

## 🛡️ Production Hardening & Reliability Features

1. **Transaction State Machine & In-Flight Click Guard:**
   - Centralized state machine (`idle` → `preparing` → `signing` → `confirming` → `success` / `error`).
   - `isSubmitting` click-guard with guaranteed `finally` release block to prevent accidental double-signing while ensuring buttons never remain locked after a rejection.
2. **Cursor-Based Event Pagination & Scoped Backoff:**
   - Event queries track `lastCheckedLedger + 1` to eliminate duplicate event fetching.
   - Background polling applies exponential backoff on network failures ($5\text{s} \to 10\text{s} \to 20\text{s} \to 30\text{s}$ ceiling) and resets immediately on recovery.
   - Financial transactions (`donate()`) are **never silently retried**.
3. **Comprehensive Client-Side Validation:**
   - Rejects non-numeric, zero, or negative inputs with inline feedback.
   - Real-time wallet balance validation disabling submission before any transaction is built.
4. **Mobile Responsive Layout:**
   - Stacking order optimized for mobile: Donate Form placed at the top (`order-first md:order-none`), 48px touch targets, mobile wallet pill, and responsive toasts down to 320px viewport width.

---

## ⚠️ Handled Error Scenarios

1. **Wallet Not Installed:** Detects missing extensions (Freighter, Albedo, xBull) and renders an actionable installation banner.
2. **Connection Rejected:** Catches user dismissal gracefully without crashing state and displays a non-blocking toast.
3. **Insufficient Balance:** Compares donation input against active account balance in real-time, blocking submission with a clear explanation.

---

## ⚙️ Continuous Integration (CI/CD)

The repository includes a GitHub Actions workflow (`.github/workflows/ci.yml`) validating every commit:
- **Rust Toolchain:** Stable toolchain with `wasm32v1-none` target (`cargo build --target wasm32v1-none --release` and `cargo test` in `contracts/`).
- **Frontend Quality Assurance:** `oxlint` linting, Vitest unit test suite, and Vite production bundle compilation in `frontend/`.
- **Backend Tests:** `npm test` (`node --test`) in `backend/`.

---

## 🚀 Local Development Setup

### 1. Prerequisites
- [Node.js](https://nodejs.org/) (v20+)
- [Rust](https://rustup.rs/) with `wasm32v1-none` target:
  ```bash
  rustup target add wasm32v1-none
  ```
- A Stellar wallet extension (e.g. [Freighter](https://www.freighter.app/)) set to **Stellar Testnet**.
- Testnet XLM funded via [Stellar Friendbot](https://laboratory.stellar.org/#account-creator).

### 2. Installation
```bash
git clone https://github.com/HarK-github/EscrowCrowd_App.git
cd EscrowCrowd_App/frontend
npm install
```

### 3. Environment Configuration
Copy the example environment file:
```bash
cp .env.example .env
```
Ensure `.env` contains the required testnet configurations:
```ini
VITE_CROWDFUND_CONTRACT_ID=CANOYAM53C5Q6DNECYVNIQAQN5VI4GMWRXPGQ6CDTHNZBWPBAJ3A7AYA
VITE_HORIZON_URL=https://horizon-testnet.stellar.org
VITE_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
VITE_STELLAR_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
```

### 4. Run Development Server
```bash
cd frontend
npm run dev
```
Navigate to `http://localhost:5173`.

---

## 🧪 Running Tests

### Smart Contract Unit Tests (Rust)
```bash
cd contracts
cargo test
```

### Frontend Unit & Component Tests (Vitest)
```bash
cd frontend
npm run test
```

### Backend Tests (Node)
```bash
cd backend
npm test
```

### Agent Tests (Node)
```bash
cd agent
npm test
```

The threat model ([docs/THREAT_MODEL.md](docs/THREAT_MODEL.md)) names a test for each threat; the Rust test functions and Node subtest titles use those names.

> `cargo test` for `factory` and `policy_account` imports `target/wasm32v1-none/release/crowdfund.wasm`, so build the WASM first: `cargo build --target wasm32v1-none --release`.

### Linting & Production Build
```bash
cd frontend
npm run lint
npm run build
```

---

## 📄 License
This project is licensed under the [MIT License](LICENSE).