#!/usr/bin/env bash
# Deploys the four Elyf contracts to Base mainnet and switches the server over to them.
#
#   export PK=0x...            # deployer private key (needs ~0.002 ETH on Base for gas)
#   bash /opt/elyf/deploy/deploy-base.sh
#
# What it does:
#   1. deploys ElyfIdentityRegistry, ElyfReputationRegistry, ElyfCredit and ElyfPayments to Base (chain 8453)
#   2. writes CHAIN_ID, RPC_URL, EXPLORER_URL, the four addresses and START_BLOCK into /opt/elyf/.env
#      (a backup of the old .env is kept next to it)
#   3. moves the old index database aside, because it was built from another chain, and restarts Elyf
set -euo pipefail

ENV_FILE="${ENV_FILE:-/opt/elyf/.env}"
RPC="${RPC:-https://mainnet.base.org}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="$(mktemp -d)"
: "${PK:?Set PK first: export PK=0x... (the deployer private key)}"
command -v forge >/dev/null || { echo "forge not found. Run: export PATH=\"\$PATH:\$HOME/.foundry/bin\""; exit 1; }
command -v cast  >/dev/null || { echo "cast not found. Run: export PATH=\"\$PATH:\$HOME/.foundry/bin\""; exit 1; }

CHAIN=$(cast chain-id --rpc-url "$RPC")
[ "$CHAIN" = "8453" ] || { echo "RPC $RPC is chain $CHAIN, not Base (8453). Stopping."; exit 1; }
DEPLOYER=$(cast wallet address --private-key "$PK")
BAL=$(cast balance "$DEPLOYER" --rpc-url "$RPC" --ether)
echo "Deployer $DEPLOYER has $BAL ETH on Base"

cd "$REPO"
deploy() {
  local out
  out=$(forge create "$1" --root "$REPO" --out "$BUILD/out" --cache-path "$BUILD/cache" \
        --rpc-url "$RPC" --private-key "$PK" --broadcast --json "${@:2}")
  ADDR=$(printf '%s' "$out" | grep -o '"deployedTo": *"0x[0-9a-fA-F]\{40\}"' | grep -o '0x[0-9a-fA-F]\{40\}')
  TX=$(printf '%s' "$out" | grep -o '"transactionHash": *"0x[0-9a-fA-F]\{64\}"' | grep -o '0x[0-9a-fA-F]\{64\}')
  [ -n "$ADDR" ] || { echo "Deploy of $1 failed:"; echo "$out"; exit 1; }
}

echo "1/4 ElyfIdentityRegistry";   deploy contracts/ElyfIdentityRegistry.sol:ElyfIdentityRegistry
IDENTITY=$ADDR
START_BLOCK=$(cast receipt "$TX" blockNumber --rpc-url "$RPC")
echo "    $IDENTITY (block $START_BLOCK)"
echo "2/4 ElyfReputationRegistry"; deploy contracts/ElyfReputationRegistry.sol:ElyfReputationRegistry --constructor-args "$IDENTITY"
REPUTATION=$ADDR; echo "    $REPUTATION"
echo "3/4 ElyfCredit";             deploy contracts/ElyfCredit.sol:ElyfCredit --constructor-args "$IDENTITY"
CREDIT=$ADDR; echo "    $CREDIT"
echo "4/4 ElyfPayments";           deploy contracts/ElyfPayments.sol:ElyfPayments
PAYMENTS=$ADDR; echo "    $PAYMENTS"

echo "Updating $ENV_FILE"
sudo cp "$ENV_FILE" "$ENV_FILE.backup-$(date +%Y%m%d-%H%M%S)"
setenv() {
  if sudo grep -q "^$1=" "$ENV_FILE"; then sudo sed -i "s#^$1=.*#$1=$2#" "$ENV_FILE"
  else echo "$1=$2" | sudo tee -a "$ENV_FILE" >/dev/null; fi
}
setenv CHAIN_ID 8453
setenv RPC_URL "$RPC"
setenv EXPLORER_URL https://basescan.org
setenv IDENTITY_ADDRESS "$IDENTITY"
setenv REPUTATION_ADDRESS "$REPUTATION"
setenv CREDIT_ADDRESS "$CREDIT"
setenv PAYMENTS_ADDRESS "$PAYMENTS"
setenv START_BLOCK "$START_BLOCK"
# HYPE-era overrides would be wrong on Base; drop them so the ETH defaults apply.
sudo sed -i '/^REPORT_PRICE_HYPE=/d;/^SCORE_BACKING_FULL_HYPE=/d;/^SCORE_INCOME_FULL_HYPE=/d;/^SCORE_COVERED_FULL_HYPE=/d' "$ENV_FILE"

echo "Resetting the index (it was built from another chain)"
sudo systemctl stop elyf
DATA_DIR="$REPO/data"
for f in "$DATA_DIR"/elyf.db "$DATA_DIR"/elyf.db-wal "$DATA_DIR"/elyf.db-shm; do
  [ -f "$f" ] && sudo mv "$f" "$f.elysium-$(date +%Y%m%d-%H%M%S)"
done
sudo systemctl start elyf
rm -rf "$BUILD"

cat <<EOF

Done. Elyf now runs on Base mainnet.
  Identity    $IDENTITY
  Reputation  $REPUTATION
  Credit      $CREDIT
  Payments    $PAYMENTS
  Start block $START_BLOCK

Check:  cd /opt/elyf && sudo -u elyf node scripts/check.mjs
Then:   unset PK
EOF
