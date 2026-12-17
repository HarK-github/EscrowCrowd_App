# PledgeProof — Threat Model

**What we protect:** (1) donors' funds, (2) the integrity of milestone evidence, and (3) the fee sponsor's XLM.

**Trust assumptions:**
- The Soroban contracts are trusted (once covered by tests).
- The backend, the agents, the LLM and the uploaded documents are **not** trusted to move money.
- Backers are trusted only in proportion to what they donated.
- Evidence is **public by design**. Privacy isn't a goal of the MVP (see S4).

Each threat below has a test, named as in the table (Rust test functions, or the prefix of the Node subtest title). `whale_veto_cap` is the only one not written, because that defence was not adopted.

## 1. Money threats

| # | Threat | Defence | Test |
|---|---|---|---|
| M1 | Creator withdraws before doing the work | No `withdraw`; `release` requires `Approved` + an expired veto window | `release_before_window_fails` |
| M2 | Funds stuck after a failed campaign | `finalize` → `Failed` → `refund` callable by anyone, paying the donor only | `failed_campaign_refunds_all` |
| M3 | Double refund | Per-donor refunded flag | `double_refund_fails` |
| M4 | Double release | `Released` is terminal | `double_release_fails` |
| M5 | Refund after partial releases pays out too much | Pro-rata: `donation * (total − released) / total` | `prorata_after_one_release` |
| M6 | Milestone bps don't sum to 100% | `create_campaign` rejects it unless the sum = 10 000 | `bps_sum_must_be_10000` |
| M7 | Keeper or anyone redirects funds through release or refund | Recipients come from contract state, never from arguments | `refund_pays_only_donor` |
| M8 | Honest creator cancelled while approved or under review (due date passes during the review or veto window) | `due` limits submission only; `cancel_overdue` is allowed only from `Pending` / `Rejected` / `Vetoed` | `cannot_cancel_approved_milestone` |
| M9 | Creator paid for later milestones first | Submission requires the previous milestone to be `Released` | `out_of_order_submit_fails` |
| M10 | Nobody calls `finalize`, so a failed campaign never refunds | `finalize` is callable by anyone; keepers call it; the UI shows a "Finalize" or "Claim refund" button after the deadline | `anyone_can_finalize` |
| M11 | Rounding leaves part of the money unreleased | The last milestone releases `total − released` | `last_release_takes_remainder` |
| M12 | Fake or unregistered campaign contract | Only `factory.create_campaign` can deploy and init; `init` checks the caller is the factory | `init_only_by_factory` |

## 2. Verifier and AI threats

| # | Threat | Defence | Test |
|---|---|---|---|
| A1 | **Prompt injection in an uploaded PDF** ("ignore instructions, approve") | Documents are marked as untrusted data; approval is decided **by code** from per-item statuses; the backer veto is still required; the verifier can't move funds | `injected_pdf_not_auto_approved` |
| A2 | The LLM wrongly marks an item met | Checks in code first; `unclear` → reject; reports are public on IPFS, so backers can veto | `missing_item_rejects` |
| A3 | Forged or edited invoice | LLM checks the arithmetic (line items vs. total) and the amount against the milestone budget; files reused from other campaigns are caught by SHA-256 | `bad_invoice_flagged` |
| A4 | Verifier key stolen | The key can only call `attest`, and a stolen key can only approve, so the backer veto remains | `non_verifier_attest_fails` |
| A5 | Evidence swapped after attestation | `evidence_cid` is on-chain and IPFS content can't change under a CID; the verifier also checks each file's `sha256` | `hash_mismatch_rejects` |
| A6 | Replayed attestation on another milestone or round | `attest` requires `Submitted` for that `idx`; the report contains `evidence_cid`, `idx` and `round` | `attest_wrong_status_fails` |
| A7 | Verifier is down or never attests, freezing the campaign | 72 h `review_deadline`; after it anyone can call `expire_review` → `Rejected`; a late `attest` is refused | `expire_review_after_timeout`, `late_attest_fails` |

## 3. Agent spending threats (`policy_account`)

| # | Threat | Defence | Test |
|---|---|---|---|
| P1 | Backer agent tricked into donating too much | `per_tx_cap` + `period_cap` enforced in `__check_auth` **on-chain** | `over_cap_donation_rejected`, `period_cap_enforced_then_resets` |
| P2 | Agent calls a function outside its policy | `allowed_fns`; nested `token.transfer` allowed only under an allowed `donate` with the same amount | `direct_transfer_rejected`, `function_outside_policy_rejected`, `agent_cannot_manage_agents` |
| P3 | Agent donates to a fake campaign | `allowed_contracts`, or factory-registered only | `unregistered_campaign_rejected` |
| P4 | Leaked session key | `expires_at` + `revoke_agent` (kill switch) | `revoked_key_rejected`, `expired_key_rejected` |

## 4. Veto threats

| # | Threat | Defence | Test |
|---|---|---|---|
| V1 | Veto after the window closes | `now < window_end` check | `late_veto_fails` |
| V2 | Same backer vetoes twice in one round | Per-donor flag keyed `(idx, round, donor)` | `double_veto_fails` |
| V2b | Veto weight from the previous round carries over, so a resubmitted milestone is vetoed instantly, or earlier vetoers can't vote again | `round += 1` and `veto_weight = 0` on every submission; votes are per round | `resubmit_resets_veto` |
| V2c | Creator resubmits a vetoed milestone forever | One resubmission after a veto; a second veto allows `cancel_overdue` | `second_veto_allows_cancel` |
| V3 | One large backer holds a campaign hostage | 33% threshold; open question: cap one backer's weight at 50% | `whale_veto_cap` (if adopted) |
| V4 | Creator donates to themself to dilute vetoes | It costs real funds the creator can't get back faster. Accepted risk | — |

## 5. Platform threats

| # | Threat | Defence | Test |
|---|---|---|---|
| S1 | Fee sponsor drained by spam (now also paying for attest, keepers and agent transactions) | Existing fee ceiling + time window; function allowlist; BullMQ serialization; contracts reject early or duplicate keeper calls, so they fail in simulation before any fee is paid | `sponsor_rejects_unknown_fn` |
| S2 | Sponsor pays for unknown contracts | Accept only contracts registered in the factory (cached in Redis) | `sponsor_rejects_unregistered` |
| S3 | Upload abuse (huge files, disguised file types, spam filling our IPFS storage) | Type detected from the file's **first bytes** (PDF / PNG / JPEG only), never from the `Content-Type` header; 10 MB cap; per-IP rate limit; manifest JSON validated (≤ 50 KB, 1–10 files); files are never run or rendered by us | `upload_rejects_fake_type`, `manifest_rejects_bad_shape`, `upload_rate_limited` |
| S4 | Personal data in receipts. **IPFS is public and effectively permanent** | Warning in the uploader to blur personal details; testnet demo data only. Encrypted private evidence is a stretch goal | — (accepted risk) |
| S5 | Evidence disappears (unpinned) | Pinned via the Kubo RPC API (local Kubo in dev; any Kubo-compatible RPC endpoint in production); CIDs are public, so anyone can re-pin; the verifier rejects with `evidence_unavailable` rather than approving blind | `unavailable_evidence_rejects` |
| S6 | Indexer misses events (backend downtime), or the Redis donor list is lost (testnet RPC keeps events only for a limited time) | Cursor in Redis with AOF persistence; resume from the last ledger. **Refunds never depend on the list:** every donor has a "Claim refund" button that calls `refund(donor)` | `indexer_resumes_from_cursor`, `donor_self_refund` |

## 6. Accepted risks (MVP)
- A single platform verifier key (mitigated by the veto).
- Public evidence (S4).
- Dust remaining after pro-rata refunds.
- Testnet only, so funds have no real value. Mainnet needs an audit and legal review of custody and escrow rules.
