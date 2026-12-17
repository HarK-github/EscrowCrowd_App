#!/usr/bin/env bash
# Phase 4 demo on testnet: a backer's policy_account and an AI agent session key.
#   1. deploy policy_account (owner key = backer3, campaigns = anything registered in the factory)
#   2. create a fresh campaign in the factory and fund the policy account with 100 XLM
#   3. agent/demo-phase4.js: add_agent (50 XLM/tx, 100 XLM/day), donate 40 (ok), donate 55 (refused by the cap),
#      revoke_agent, donate 10 (refused)
set -euo pipefail

NETWORK="${NETWORK:-testnet}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
FACTORY_ID="${FACTORY_ID:-CB7IL2VZYRPTFF5QPKIS6RP6FG7U2GX64JFRDTVUJGVJ5673NCD2KB6R}"

for id in creator backer3 verifier; do
  if ! stellar keys address "$id" >/dev/null 2>&1; then
    echo "Missing stellar identity '$id'. Please configure funded testnet identities before running." >&2
    exit 1
  fi
done

CREATOR_ADDR="$(stellar keys address creator)"
OWNER_ADDR="$(stellar keys address backer3)"
VERIFIER_ADDR="$(stellar keys address verifier)"
XLM_ID="$(stellar contract id asset --asset native --network "$NETWORK")"
OWNER_HEX="$(cd agent && node -e 'const {StrKey}=require("@stellar/stellar-sdk");process.stdout.write(Buffer.from(StrKey.decodeEd25519PublicKey(process.argv[1])).toString("hex"))' "$OWNER_ADDR")"

echo "=== 1. Building contracts ==="
(cd contracts && cargo build --target wasm32v1-none --release)

echo "=== 2. Deploying policy_account (owner backer3, factory $FACTORY_ID) ==="
POLICY_ACCOUNT="$(stellar contract deploy \
  --wasm contracts/target/wasm32v1-none/release/policy_account.wasm \
  --source backer3 \
  --network "$NETWORK" \
  -- --owner "$OWNER_HEX" --factory "\"$FACTORY_ID\"" | tail -n 1 | tr -d '\r')"
echo "POLICY_ACCOUNT=$POLICY_ACCOUNT"

echo "=== 3. Creating a campaign in the factory ==="
NOW="$(date -u +%s)"
CAMPAIGN_RAW="$(stellar contract invoke \
  --id "$FACTORY_ID" \
  --source creator \
  --network "$NETWORK" \
  -- create_campaign \
  --creator "$CREATOR_ADDR" \
  --token "$XLM_ID" \
  --goal 10000000000 \
  --deadline $((NOW + 3600)) \
  --milestones "[{\"amount_bps\":10000,\"due\":$((NOW + 7200))}]" \
  --verifiers "[\"$VERIFIER_ADDR\"]" \
  --veto_window_secs 60 \
  --meta_cid "bafybeiphase4demometacid00000000000000000000000000000000001" | tail -n 1 | tr -d '\r')"
CAMPAIGN_ID="${CAMPAIGN_RAW//\"/}"
echo "CAMPAIGN_ID=$CAMPAIGN_ID"

echo "=== 4. Funding the policy account with 100 XLM from backer3 ==="
stellar contract invoke --id "$XLM_ID" --source backer3 --network "$NETWORK" -- \
  transfer --from "$OWNER_ADDR" --to "$POLICY_ACCOUNT" --amount 1000000000

echo "=== 5. Agent session key: add_agent, donate 40, donate 55, revoke, donate 10 ==="
(cd agent && POLICY_ACCOUNT="$POLICY_ACCOUNT" CAMPAIGN_ID="$CAMPAIGN_ID" \
  OWNER_SECRET="$(stellar keys show backer3)" node demo-phase4.js)

echo "=== 6. On-chain result ==="
echo -n "donation recorded for the policy account (stroops): "
stellar contract invoke --id "$CAMPAIGN_ID" --source backer3 --network "$NETWORK" --send=no -- \
  get_donation --donor "$POLICY_ACCOUNT"
