#!/usr/bin/env bash
set -euo pipefail

NETWORK="${NETWORK:-testnet}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

for id in creator backer1 backer2 verifier; do
  if ! stellar keys address "$id" >/dev/null 2>&1; then
    echo "Missing stellar identity '$id'. Please configure funded testnet identities before running." >&2
    exit 1
  fi
done

CREATOR_ADDR="$(stellar keys address creator)"
BACKER1_ADDR="$(stellar keys address backer1)"
BACKER2_ADDR="$(stellar keys address backer2)"
VERIFIER_ADDR="$(stellar keys address verifier)"
XLM_ID="$(stellar contract id asset --asset native --network "$NETWORK")"

MS_FILE=".phase1_milestones.tmp.json"
VER_FILE=".phase1_verifiers.tmp.json"
cleanup() {
  rm -f "$MS_FILE" "$VER_FILE"
}
trap cleanup EXIT

echo "=== 1. Building contracts ==="
(cd contracts && cargo build --target wasm32v1-none --release)

echo "=== 2. Uploading crowdfund WASM & deploying factory ($NETWORK) ==="
CROWDFUND_WASM_HASH="$(stellar contract upload \
  --wasm contracts/target/wasm32v1-none/release/crowdfund.wasm \
  --source creator \
  --network "$NETWORK" | tail -n 1 | tr -d '\r')"

FACTORY_ID="$(stellar contract deploy \
  --wasm contracts/target/wasm32v1-none/release/factory.wasm \
  --source creator \
  --network "$NETWORK" \
  -- --admin "$CREATOR_ADDR" --wasm_hash "$CROWDFUND_WASM_HASH" | tail -n 1 | tr -d '\r')"

echo "FACTORY_ID=$FACTORY_ID"
echo "CROWDFUND_WASM_HASH=$CROWDFUND_WASM_HASH"

NOW="$(date -u +%s)"
DEADLINE=$((NOW + 30))
DUE1=$((NOW + 240))
DUE2=$((NOW + 360))
VETO_WINDOW=15
GOAL=100000000 # 10 XLM
META_CID="bafybeiphase1demometacid000000000000000000000000000000001"

cat > "$MS_FILE" <<EOF
[{"amount_bps":4000,"due":$DUE1},{"amount_bps":6000,"due":$DUE2}]
EOF
cat > "$VER_FILE" <<EOF
["$VERIFIER_ADDR"]
EOF

echo "=== 3. Creating campaign via factory.create_campaign ==="
CAMPAIGN_RAW="$(stellar contract invoke \
  --id "$FACTORY_ID" \
  --source creator \
  --network "$NETWORK" \
  -- create_campaign \
  --creator "$CREATOR_ADDR" \
  --token "$XLM_ID" \
  --goal "$GOAL" \
  --deadline "$DEADLINE" \
  --milestones-file-path "$MS_FILE" \
  --verifiers-file-path "$VER_FILE" \
  --veto_window_secs "$VETO_WINDOW" \
  --meta_cid "$META_CID" | tail -n 1 | tr -d '\r')"
CAMPAIGN_ID="${CAMPAIGN_RAW//\"/}"
echo "CAMPAIGN_ID=$CAMPAIGN_ID"

echo "=== 4. Funding campaign (backer1: 6 XLM, backer2: 4 XLM) ==="
stellar contract invoke --id "$CAMPAIGN_ID" --source backer1 --network "$NETWORK" -- \
  donate --donor "$BACKER1_ADDR" --amount 60000000
stellar contract invoke --id "$CAMPAIGN_ID" --source backer2 --network "$NETWORK" -- \
  donate --donor "$BACKER2_ADDR" --amount 40000000

WAIT_DEADLINE=$((DEADLINE - $(date -u +%s) + 5))
if [ "$WAIT_DEADLINE" -gt 0 ]; then
  echo "Waiting ${WAIT_DEADLINE}s for funding deadline..."
  sleep "$WAIT_DEADLINE"
fi

echo "=== 5. Finalizing campaign -> Active ==="
stellar contract invoke --id "$CAMPAIGN_ID" --source backer1 --network "$NETWORK" -- finalize

echo "=== 6. Milestone 0: submit -> attest(true) -> wait veto window -> release ==="
stellar contract invoke --id "$CAMPAIGN_ID" --source creator --network "$NETWORK" -- \
  submit_milestone --creator "$CREATOR_ADDR" --idx 0 --evidence_cid "bafybeievidence0000000000000000000000000000000000000001"
stellar contract invoke --id "$CAMPAIGN_ID" --source verifier --network "$NETWORK" -- \
  attest --verifier "$VERIFIER_ADDR" --idx 0 --approve true --report_cid "bafybeireport000000000000000000000000000000000000000001"

echo "Waiting $((VETO_WINDOW + 5))s for milestone 0 veto window..."
sleep $((VETO_WINDOW + 5))
stellar contract invoke --id "$CAMPAIGN_ID" --source backer1 --network "$NETWORK" -- release --idx 0

echo "=== 7. Milestone 1 Round 1: submit -> attest(true) -> veto (>= 33%) ==="
stellar contract invoke --id "$CAMPAIGN_ID" --source creator --network "$NETWORK" -- \
  submit_milestone --creator "$CREATOR_ADDR" --idx 1 --evidence_cid "bafybeievidence1000000000000000000000000000000000000001"
stellar contract invoke --id "$CAMPAIGN_ID" --source verifier --network "$NETWORK" -- \
  attest --verifier "$VERIFIER_ADDR" --idx 1 --approve true --report_cid "bafybeireport100000000000000000000000000000000000000001"
stellar contract invoke --id "$CAMPAIGN_ID" --source backer1 --network "$NETWORK" -- \
  veto --donor "$BACKER1_ADDR" --idx 1

echo "=== 8. Milestone 1 Round 2: resubmit -> attest(true) -> veto again -> cancel ==="
stellar contract invoke --id "$CAMPAIGN_ID" --source creator --network "$NETWORK" -- \
  submit_milestone --creator "$CREATOR_ADDR" --idx 1 --evidence_cid "bafybeievidence1000000000000000000000000000000000000002"
stellar contract invoke --id "$CAMPAIGN_ID" --source verifier --network "$NETWORK" -- \
  attest --verifier "$VERIFIER_ADDR" --idx 1 --approve true --report_cid "bafybeireport100000000000000000000000000000000000000002"
stellar contract invoke --id "$CAMPAIGN_ID" --source backer1 --network "$NETWORK" -- \
  veto --donor "$BACKER1_ADDR" --idx 1
stellar contract invoke --id "$CAMPAIGN_ID" --source backer2 --network "$NETWORK" -- \
  cancel_overdue --idx 1

echo "=== 9. Pro-rata refunds ==="
stellar contract invoke --id "$CAMPAIGN_ID" --source backer1 --network "$NETWORK" -- refund --donor "$BACKER1_ADDR"
stellar contract invoke --id "$CAMPAIGN_ID" --source backer2 --network "$NETWORK" -- refund --donor "$BACKER2_ADDR"

echo "=== 10. Final contract state & remaining balance ==="
stellar contract invoke --id "$CAMPAIGN_ID" --source creator --network "$NETWORK" -- get_campaign_state
stellar contract invoke --id "$XLM_ID" --source creator --network "$NETWORK" -- balance --id "$CAMPAIGN_ID"
