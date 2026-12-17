# PledgeProof — Architecture

## 1. System overview

```mermaid
flowchart LR
    subgraph Users["Users & External Clients"]
        Browser["Browser (React + Vite + Freighter)"]
        ExtAgent["External AI Agents"]
    end

    subgraph OffChain["Off-Chain Backend (backend/)"]
        API["Express API + Fee Sponsor + Socket.IO"]
        Indexer["Chain Indexer (getEvents)"]
        Queue["Redis (Cursors, Donors, Rate Limits, BullMQ)"]
        IPFS["IPFS via Kubo RPC API (Public CIDs)"]
    end

    subgraph Agents["Autonomous Agents (agent/, JS)"]
        MCP["MCP Server (Read + Unsigned XDR)"]
        Copilot["Creator Copilot"]
        Verifier["Verifier Agent (Checks + LLM)"]
        Keepers["Keepers (finalize / cancel / release / refund)"]
        BackerAgent["Backer Agent"]
    end

    subgraph Chain["Stellar Testnet (Soroban)"]
        Factory["factory (Creates + Registers)"]
        Escrow["crowdfund (Holds Funds)"]
        Policy["policy_account (__check_auth Caps)"]
    end

    Browser -->|"POST /api/upload + /manifest"| API
    API -->|"Pin & return CID"| IPFS
    Browser -->|"Signed XDR (create / donate / submit / veto / claim refund)"| API
    API -->|"Fee-bumped tx"| Escrow
    API -->|"Fee-bumped create_campaign"| Factory
    Factory -->|"Deploy + init + register (one call)"| Escrow

    ExtAgent -->|"MCP tools"| MCP
    MCP -->|"Read state"| Escrow
    MCP -->|"Fetch reports"| IPFS

    Indexer -->|"Poll events"| Escrow
    Indexer -->|"Live updates"| API
    Indexer -->|"Enqueue jobs"| Queue

    Queue -->|"ms_sub job"| Verifier
    Verifier -->|"Fetch evidence & pin report"| IPFS
    Verifier -->|"Signed attest tx, via Sponsor"| API

    Queue -->|"deadline / due / window_end / review timeout"| Keepers
    Keepers -->|"finalize · cancel_overdue · expire_review · release · refund, via Sponsor"| API

    BackerAgent -->|"Tx signed with session key, via Sponsor"| API
    Policy -->|"__check_auth enforces caps on donate / veto"| Escrow

    Copilot -->|"Unsigned create_campaign XDR"| Browser
```

**Rules that never bend:**
1. Only the `crowdfund` contract moves funds.
2. Agents hold **no keys that move funds**. The verifier key can only call `attest`, and the backer agent's session key is limited by `policy_account`.
3. Everything off-chain is on IPFS, and its **CID is stored on-chain**. IPFS content can't change without its CID changing, so evidence can't be swapped.
4. Every state change that depends on time (deadline, due date, review timeout, veto window) has a function **anyone** can call. Keepers call them automatically, but nothing depends on keepers being alive.

**Where data lives:**

| Data | Where |
|---|---|
| Funds, campaign and milestone state, veto weights | Contract storage |
| Campaign title, description, milestone checklists | IPFS JSON, `meta_cid` on-chain |
| Evidence files + manifest | IPFS, `evidence_cid` on-chain |
| Verifier reports | IPFS, `report_cid` on-chain |
| Indexer cursor, donor list per campaign, upload rate limits, file-hash index | Redis with AOF persistence on. Donors can always refund themselves from the UI, so a lost donor list never locks funds |

---

## 2. Contracts

### 2.1 `crowdfund` (extended)

```rust
#[contracttype] pub struct MilestoneSpec {
    pub amount_bps: u32,   // share of total_raised; all milestones sum to 10_000
    pub due: u64,          // last moment the creator may SUBMIT this milestone
}

#[contracttype] pub enum MsStatus { Pending, Submitted, Rejected, Approved, Vetoed, Released }

#[contracttype] pub struct MilestoneState {
    pub status: MsStatus,
    pub evidence_cid: Option<String>,
    pub report_cid: Option<String>,
    pub review_deadline: u64,   // set on submit: now + REVIEW_TIMEOUT (72 h; demo: 5 min)
    pub window_end: u64,        // set on approve: now + veto_window_secs
    pub round: u32,             // +1 on every submission; veto votes are per round
    pub veto_weight: i128,      // reset to 0 on every submission
    pub resubmits_after_veto: u32, // max 1
}

#[contracttype] pub enum Phase { Funding, Active, Completed, Cancelled, Failed }

// Storage keys added:
//   Veto(idx, round, donor) -> bool     one vote per donor per round
//   Refunded(donor)         -> bool
//   Released                -> i128      running total paid to the creator
```
CID strings are capped at 100 bytes, which rejects anything longer.

**Functions**

| Function | Who (auth) | Allowed when | Effect |
|---|---|---|---|
| `init(creator, token, goal, deadline, milestones, verifiers, veto_window_secs, meta_cid)` | **factory only** (called inside `factory.create_campaign`) | once | validates bps sum = 10 000, dues increasing and after the deadline, ≥ 1 verifier, `meta_cid` ≤ 100 bytes |
| `donate(donor, amount)` | donor | `Funding`, before the deadline | as today |
| `finalize()` | anyone | `Funding`, `now ≥ deadline` | → `Active` if `total ≥ goal`, else `Failed`; emits `final` |
| `submit_milestone(creator, idx, evidence_cid)` | creator | `Active`; `now ≤ due[idx]`; `idx == 0` or milestone `idx−1` is `Released`; status `Pending` / `Rejected` / `Vetoed` (a `Vetoed` milestone only if `resubmits_after_veto == 0`) | → `Submitted`; `round += 1`, `veto_weight = 0`, `review_deadline = now + REVIEW_TIMEOUT`; if it was `Vetoed`, `resubmits_after_veto += 1` |
| `attest(verifier, idx, approve, report_cid)` | a registered verifier | `Submitted`, `now ≤ review_deadline` | approve → `Approved`, `window_end = now + veto_window_secs`; else → `Rejected` |
| `expire_review(idx)` | anyone | `Submitted`, `now > review_deadline` | → `Rejected` (the creator may resubmit if still before `due`) |
| `veto(donor, idx)` | donor with donation > 0 | `Approved`, `now < window_end`, no `Veto(idx, round, donor)` yet | `veto_weight += donation`; ≥ 33% of total → `Vetoed` |
| `release(idx)` | **anyone** | `Approved`, `now ≥ window_end` | pays `total * bps / 10000`, or **`total − released` for the last milestone** → `Released`; last one → `Completed` |
| `cancel_overdue(idx)` | anyone | `Active`, and either: status ∈ {`Pending`, `Rejected`, `Vetoed`} and `now > due[idx]`, **or** status `Vetoed` with `resubmits_after_veto == 1` | → campaign `Cancelled`; emits `cancel` |
| `refund(donor)` | **anyone** (funds go to the donor only) | `Failed` or `Cancelled`; `Refunded(donor)` not set | pays `donation * (total − released) / total`; sets `Refunded(donor)` |
| `get_campaign_state()`, `get_milestone(idx)`, `get_donation(donor)` | — | always | read-only |

Notes:
- **The due date limits submission, not approval.** Once a milestone is `Submitted` or `Approved`, a slow verifier or an open veto window can't get an honest creator cancelled.
- **A stuck review ends on its own.** If the verifier never answers, `expire_review` moves the milestone to `Rejected` after 72 hours, and the creator can resubmit before `due`.
- **Veto votes are per round.** Each submission starts with zero veto weight, and every backer can vote again.
- **Milestones are released in order**, so the creator can't be paid for later work first.
- `release`, `refund`, `finalize`, `cancel_overdue` and `expire_review` are callable by anyone. Keepers run them, but they can't redirect money: every recipient comes from contract state.
- `withdraw` is **removed** and replaced by `release`.
- `shortcut: pro-rata refund rounding can leave a few stroops in the contract; add sweep_dust if it matters.`
- Events: `final`, `ms_sub`, `ms_att`, `ms_exp`, `ms_veto`, `ms_rel`, `cancel`, `refund`.

### 2.2 `factory`
- `create_campaign(creator, token, goal, deadline, milestones, verifiers, veto_window_secs, meta_cid)` **deploys** a new `crowdfund` instance from the stored WASM hash, calls its `init`, and **registers** it, all in one transaction.
- A campaign can't exist without being registered, and nothing can be registered that the factory didn't deploy.
- It stores `meta_cid` and `milestone_count` in `CampaignSummary`, so lists need no extra RPC calls.
- `crowdfund.init` checks that the caller is the factory.

### 2.3 `policy_account` (Phase 4, `contracts/contracts/policy_account`)
A Soroban custom account. `__check_auth` approves a payload when:
- it's signed by the **owner key**, or
- it's signed by an **agent session key** whose policy allows it:

```rust
#[contracttype] pub struct AgentPolicy {
    pub allowed_fns: Vec<Symbol>,          // e.g. [donate, veto]
    pub allowed_contracts: Option<Vec<Address>>,
    pub per_tx_cap: i128,
    pub period_cap: i128,
    pub period_secs: u64,
    pub expires_at: u64,
}
```
- Constructor: `(owner: BytesN<32>, factory: Option<Address>)`. The signature is `AccSignature { public_key: BytesN<32>, signature: BytesN<64> }` (ed25519 over the auth payload).
- Spend per period is tracked inside `__check_auth`. For `donate`, `args[0]` must be this account and `amount` (`args[1]`) is checked against `per_tx_cap`, then added to the period total and checked against `period_cap`; the total resets once `period_secs` have passed. A nested `token.transfer` is allowed only as the transfer of a `donate` in the same authorisation: from this account, to that campaign, for the same amount.
- `allowed_contracts: None` means "any campaign registered in the factory": `__check_auth` calls `factory.get_campaign_metadata(campaign)`, which fails for unknown campaigns.
- `add_agent(key, policy)` and `revoke_agent(key)` require the account itself to authorise (`current_contract_address().require_auth()`), which only the owner key can do: an agent key can never call this contract. Revocation is the **kill switch**.
- Agent keys cannot deploy contracts or call anything outside the policy; the owner key is unrestricted.
- Transactions signed by a session key are submitted through the fee sponsor like any other, so the agent needs no XLM. The sponsor accepts an address-credential auth entry only for `donate`/`veto`, and only when the credential is a contract account equal to the donor named in `args[0]`.

> Riskiest part of the project. Spike it first; if it slips, enforce limits in the backend and have the user sign.

---

## 3. State machines

### Campaign lifecycle
```mermaid
stateDiagram-v2
    [*] --> Funding: factory.create_campaign
    Funding --> Active: finalize() after deadline, total >= goal
    Funding --> Failed: finalize() after deadline, total < goal
    Active --> Completed: last milestone Released
    Active --> Cancelled: cancel_overdue() (missed due, or vetoed after its one resubmit)
    Failed --> [*]: refund(donor) for each donor
    Cancelled --> [*]: refund(donor) pro-rata
```

### Per-milestone lifecycle
```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Submitted: submit_milestone (previous Released, now <= due)
    Submitted --> Approved: attest(true)
    Submitted --> Rejected: attest(false)
    Submitted --> Rejected: expire_review() after 72 h
    Rejected --> Submitted: resubmit (now <= due)
    Approved --> Vetoed: veto weight >= 33% (this round)
    Approved --> Released: release() after veto window
    Vetoed --> Submitted: resubmit once (new round, weight reset)
    Released --> [*]
```
A milestone left in `Pending`, `Rejected` or `Vetoed` past its `due`, or `Vetoed` after its one resubmission, lets anyone call `cancel_overdue`, which cancels the **campaign**.

---

## 4. Upload flow (plain IPFS)

1. The creator opens a milestone. The UI shows its checklist (from `meta_cid`) and a warning: **"Files are public on IPFS forever. Blur personal details first."**
2. Each file is sent as `POST /api/upload` with the raw file as the body (filename in an `X-Filename` header). The backend:
   1. reads at most 10 MB (`express.raw({ limit: '10mb', type: '*/*' })`)
   2. **detects the type from the first bytes, ignoring the `Content-Type` header**: `%PDF-` → PDF, `89 50 4E 47 0D 0A 1A 0A` → PNG, `FF D8 FF` → JPEG; anything else is rejected
   3. rate-limits per IP (Redis `INCR` + expiry)
   4. computes `sha256` with Node `crypto`
   5. uploads to IPFS via the Kubo RPC API (local Kubo in dev; any Kubo-compatible RPC endpoint in production: `POST /api/v0/add?cid-version=1&pin=true` using built-in `fetch` + `FormData`, multipart field `"file"`)
   6. returns `{ cid, sha256, mime }`
3. The creator ties each file to a checklist item and clicks Submit. `POST /api/upload/manifest`:
   - **validates** the body: max 50 KB, exactly the fields below, 1–10 files, every `cid` a CID string, every `sha256` 64 hex characters, `mime` one of the three allowed
   - pins:
   ```json
   {"campaign":"C...","milestone":0,"files":[{"cid":"bafy…","sha256":"…","name":"invoice.pdf","mime":"application/pdf","checklist_item":"invoice"}]}
   ```
   - returns `evidence_cid`. The same endpoint (with its own schema) pins campaign metadata for `meta_cid`.
4. The frontend builds `submit_milestone(creator, idx, evidence_cid)`. Freighter signs it and the sponsor fee-bumps it.
5. The indexer sees `ms_sub` and enqueues a `verify` job.

**Anyone can check:** read `evidence_cid` on-chain, then open the manifest and the files from any IPFS gateway. The CIDs guarantee the content is exactly what was submitted.

Uploads aren't tied to a wallet. An upload means nothing until the creator signs `submit_milestone` with its CID, so no login is needed. `shortcut: unauthenticated uploads consume IPFS storage/pinning quota; if abused, require a signed nonce from the creator's wallet.`

---

## 5. Agents (`agent/`, plain JS)

All workers consume BullMQ queues fed by the indexer. Every transaction they send goes through the fee sponsor, so no agent account needs XLM.

### 5.1 Verifier
**Trigger:** `ms_sub` event. It must attest before `review_deadline` (72 h); otherwise anyone can call `expire_review`.

1. Fetch the manifest from IPFS by `evidence_cid`, then fetch each file and check its `sha256`. On a mismatch, reject with `hash_mismatch`. If the content can't be fetched within 2 minutes, reject with `evidence_unavailable`.
2. **Checks in code, before the LLM:**
   - every checklist item has at least one file
   - no file's `sha256` was already used in another campaign (Redis set)
3. **LLM call:** send the PDFs and images **directly** (the provider reads them natively) together with the milestone checklist and budget. Instructions say the documents are untrusted data. The model returns structured JSON:
   ```json
   {"items":[{"item":"invoice","status":"met|not_met|unclear","reason":"…","file":"bafy…"}],
    "fraud_signals":["line items sum to 9,400 but the total says 14,000"],
    "confidence":0.82}
   ```
4. **Decision rule, in code:** approve only if every item is `met`, there are no fraud signals and `confidence ≥ 0.7`. Anything else → reject.
5. Pin the report JSON (it includes `evidence_cid`, `idx`, `round`, the model name and the prompt version) to IPFS. Then sign `attest(verifier, idx, approve, report_cid)` with the verifier key and send it through the sponsor.

The verifier key can only call `attest`. A fully compromised verifier can only approve, and backers can still veto.

### 5.2 Keepers (one worker, runs every minute)

| When | Call |
|---|---|
| Campaign in `Funding` and `now ≥ deadline` | `finalize()` |
| Milestone `Submitted` and `now > review_deadline` | `expire_review(idx)` |
| Milestone `Approved` and `now ≥ window_end` | `release(idx)` |
| `cancel_overdue` conditions met (§2.1) | `cancel_overdue(idx)` |
| Campaign `Failed` or `Cancelled` | `refund(donor)` for every donor in the Redis donor set |

- Everything is safe to retry: the contract rejects a duplicate or early call.
- **Backup:** every donor sees a **"Claim refund"** button (via `prepare_refund`) on a failed or cancelled campaign. Refunds never depend on keepers or on Redis.

### 5.3 Creator copilot
In chat, the creator describes the project. The copilot proposes milestones (%, due date, checklist) and a goal, pins the metadata JSON, and returns an **unsigned** `factory.create_campaign` XDR.

### 5.4 Backer agent (Phase 4, `agent/backer.js`)
The user sets preferences and a budget. The agent reads campaigns and verifier reports, then donates with its `policy_account` session key. Optionally, it vetoes when a report shows red flags.
- Preferences come from env: `BACKER_KEYWORDS`, `BACKER_PER_CAMPAIGN_XLM`, `BACKER_BUDGET_XLM`, `BACKER_MIN_CONFIDENCE`, `BACKER_AUTO_VETO`.
- Donates once per matching campaign in `Funding`, capped by the per-campaign amount, the remaining budget and what the campaign still needs.
- Vetoes an `Approved` milestone inside its window if it is a donor and the verifier report has fraud signals, confidence below the threshold, or is unavailable.
- Decisions are pure (`decideBackerActions`); the chain caps in `policy_account` are the real limit, so a misbehaving agent is refused on-chain and the tick carries on.
- Signing: `lib/stellar.js` `signAndSponsorAsPolicyAccount` simulates, signs each auth entry for the account with the session key (`signPolicyAuthEntries`), re-simulates so the footprint covers `__check_auth`, and sends through `/api/sponsor-tx`.

---

## 6. MCP server (`agent/mcp`)

| Tool | Returns |
|---|---|
| `list_campaigns(filter?)` | summaries from the factory + `meta_cid` |
| `get_campaign(id)` | state + milestones + report CIDs |
| `get_report(cid)` | verifier report from IPFS |
| `prepare_donation(campaign, donor, amount)` | unsigned XDR |
| `prepare_veto(campaign, donor, idx)` | unsigned XDR |
| `prepare_refund(campaign, donor)` | unsigned XDR |

The MCP server never holds user keys.

---

## 7. Backend API (additions)

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/upload` | one raw file → `{cid, sha256, mime}` |
| `POST` | `/api/upload/manifest` | validate + pin manifest or metadata JSON → `{cid}` |
| `POST` | `/api/sponsor-tx` | existing, extended (below) |

**Fee sponsor changes:**
- Accepts any contract **registered in the factory** (looked up and cached in Redis), plus the factory itself for `create_campaign`. The static `WHITELISTED_CONTRACTS` list is removed.
- `ALLOWED_FUNCTIONS`: `create_campaign` (factory), `donate`, `finalize`, `submit_milestone`, `attest`, `expire_review`, `veto`, `release`, `cancel_overdue`, `refund`.
- Keeps the existing fee ceiling, time window and BullMQ serialization.

New Socket.IO events: `campaign_finalized`, `milestone_submitted`, `verdict_posted`, `review_expired`, `vetoed`, `released`, `cancelled`, `refunded`.

---

## 8. Configuration (new env vars)

```
IPFS_API_URL=               # Kubo RPC API (e.g. http://127.0.0.1:5001)
IPFS_GATEWAY_URL=           # gateway URL (e.g. http://127.0.0.1:8080/ipfs)
VERIFIER_SECRET_KEY=S...    # only ever used to sign attest(); fees paid by the sponsor
LLM_API_KEY=  LLM_MODEL=
FACTORY_CONTRACT_ID=
REDIS_URL=                  # existing; run Redis with appendonly yes
```
