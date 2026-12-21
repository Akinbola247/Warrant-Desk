#!/usr/bin/env bash
# Deploys Warrant Desk to Stellar testnet and writes deployments/<name>.json.
#
#   scripts/deploy-testnet.sh                       # "testnet": development, keys wd-*
#   DEPLOYMENT=production scripts/deploy-testnet.sh # "production": the live site, keys wdp-*
#
# Each deployment has its own contracts, role keys and council, so tests and
# development never touch the live instance.
#
# Order: verifier → policy → registry (the token's auditor) → token, then the
# passkey account stack: WebAuthn verifier → account wasm → account factory,
# and the team policy organizations' accounts install for their officers.
# Roles are separate testnet identities (stellar keys): <p>-admin, <p>-kyc,
# <p>-desk, <p>-operator. On mainnet each belongs behind a multisig.
set -euo pipefail
cd "$(dirname "$0")/.."

STELLAR=${STELLAR:-$(command -v stellar || echo stellar)}
. scripts/stellar-retry.sh
NET=testnet
DEPLOYMENT=${DEPLOYMENT:-testnet}
case "$DEPLOYMENT" in
  testnet) P=wd ;;
  production) P=wdp ;;
  *) echo "unknown DEPLOYMENT $DEPLOYMENT" >&2; exit 1 ;;
esac
OUT=deployments/$DEPLOYMENT.json
WASM=contracts/target/wasm32v1-none/release
# Built contracts are kept in contracts/wasm, so deploying needs no Rust.
# With Rust and the wasm32v1-none target installed, they are rebuilt first.
PREBUILT=contracts/wasm
VKS=circuits/oz/vks
USDC=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA   # Circle testnet USDC (SAC)
AUDITOR_ID=1
DAY=86400

addr() { "$STELLAR" keys address "$1"; }
key() { "$STELLAR" keys address "$1" >/dev/null 2>&1 || stellar_retry keys generate "$1" --network $NET --fund --overwrite >/dev/null; }
for r in admin kyc desk operator; do key "$P-$r"; done
ADMIN=$(addr $P-admin); KYC=$(addr $P-kyc); DESK=$(addr $P-desk); OPERATOR=$(addr $P-operator)

# Relayer channels: fee-paying source accounts, one transaction in flight each.
RELAYERS=()
for i in 1 2 3; do
  key "$P-relay-$i"
  RELAYERS+=("\"$(addr $P-relay-$i)\"")
done

# Reuses a contract already deployed under the alias; FRESH=1 redeploys all.
if [ -n "${FRESH:-}" ]; then
  for a in verifier policy registry token webauthn account-factory team; do
    "$STELLAR" contract alias rm "$P-$a" --network $NET >/dev/null 2>&1 || true
  done
fi
deploy() { # alias wasm -- args...
  local alias=${1/#wd-/$P-} wasm=$2; shift 2
  if [ -z "${FRESH:-}" ] && "$STELLAR" contract alias show "$alias" --network $NET >/dev/null 2>&1; then
    "$STELLAR" contract alias show "$alias" --network $NET; return
  fi
  stellar_retry contract deploy --network $NET --source $P-admin --alias "$alias" --wasm "$WASM/$wasm.wasm" "$@" | tail -1
}

if [ -z "${PREBUILT_ONLY:-}" ] && PATH="$HOME/.cargo/bin:$PATH" command -v cargo >/dev/null 2>&1 \
  && PATH="$HOME/.cargo/bin:$PATH" rustup target list --installed 2>/dev/null | grep -q wasm32v1-none; then
  echo "Building contracts"
  (cd contracts && PATH="$HOME/.cargo/bin:$PATH" "$STELLAR" contract build >/dev/null)
  mkdir -p "$PREBUILT" && cp "$WASM"/wd_*.wasm "$PREBUILT"/
else
  echo "Using the built contracts in $PREBUILT (install Rust with the wasm32v1-none target to rebuild them)"
fi
WASM=$PREBUILT

echo "Deploying verifier"
VERIFIER=$(deploy wd-verifier wd_verifier -- \
  --register-file-path $VKS/register.vk.bin \
  --withdraw-file-path $VKS/withdraw.vk.bin \
  --transfer-file-path $VKS/transfer.vk.bin)

echo "Deploying policy"
# Basic tier: 1,000 USDC a month in and out. Full tier: no limit.
POLICY=$(deploy wd-policy wd_policy -- \
  --admin "$ADMIN" --kyc_service "$KYC" --compliance_desk "$DESK" \
  --limits '{"basic_monthly":"10000000000","full_monthly":null}')

echo "Deploying registry"
# Baseline scope rules. Law enforcement is deliberately absent: police reach
# an account through a court, which files as Court.
# Keys are RequesterKind values: 0 TaxAuthority, 1 FinancialRegulator, 2 Court.
# Accreditation delay is 0 for the demo, so an approved authority can be
# executed at once. Restore it to 2*DAY before offering this to users.
# Scope and custodian changes stay at 7 days.
BASELINE='{"0":{"max_window_days":366,"max_embargo_days":0,"expiry_days":30},"1":{"max_window_days":366,"max_embargo_days":90,"expiry_days":30},"2":{"max_window_days":1830,"max_embargo_days":180,"expiry_days":60}}'
REGISTRY=$(deploy wd-registry wd_registry -- \
  --admin "$ADMIN" --operator "$OPERATOR" --policy "$POLICY" --auditor_id $AUDITOR_ID \
  --delays "{\"scope_change\":$((7*DAY)),\"accreditation\":0,\"custodian_change\":$((7*DAY))}" \
  --baseline "$BASELINE")

echo "Deploying token"
TOKEN=$(deploy wd-token wd_token -- \
  --admin "$ADMIN" --underlying_asset "$USDC" --verifier "$VERIFIER" --auditor "$REGISTRY" \
  --auditor_id $AUDITOR_ID --policy "$POLICY" --compliance_desk "$DESK")

echo "Deploying passkey accounts"
WEBAUTHN=$(deploy wd-webauthn wd_webauthn)
ACCOUNT_WASM=$(stellar_retry contract upload --network $NET --source $P-admin --wasm "$WASM/wd_account.wasm" | tail -1)
FACTORY=$(deploy wd-account-factory wd_account_factory -- --account_wasm "$ACCOUNT_WASM" --verifier "$WEBAUTHN")
echo "Deploying team policy"
TEAM=$(deploy wd-team wd_team)

# The archive starts at the first deployment's ledger: kept across redeploys.
# Prepared custodian nodes stay with the deployment across redeploys.
NODES=$(python3 -c "import json
try: print(json.dumps(json.load(open('$OUT')).get('nodes') or []))
except Exception: print('[]')")
# A fresh set has a new council: nodes prepared for the old one are not carried over.
[ -n "${FRESH:-}" ] && NODES='[]'
START=$(python3 -c "import json,sys
try: print(json.load(open('$OUT')).get('startLedger') or '')
except Exception: print('')")
if [ -z "$START" ] || [ -n "${FRESH:-}" ]; then
  START=$(curl -s -X POST https://soroban-testnet.stellar.org -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['sequence'] - 100)")
fi

cat > "$OUT" <<JSON
{
  "network": "testnet",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "rpcUrl": "https://soroban-testnet.stellar.org",
  "deployedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "startLedger": $START,
  "auditorId": $AUDITOR_ID,
  "contracts": {
    "usdc": "$USDC",
    "verifier": "$VERIFIER",
    "policy": "$POLICY",
    "registry": "$REGISTRY",
    "token": "$TOKEN",
    "webauthnVerifier": "$WEBAUTHN",
    "accountFactory": "$FACTORY",
    "team": "$TEAM"
  },
  "accountWasm": "$ACCOUNT_WASM",
  "roles": {
    "admin": "$ADMIN",
    "kycService": "$KYC",
    "complianceDesk": "$DESK",
    "operator": "$OPERATOR",
    "relayers": [$(IFS=,; echo "${RELAYERS[*]}")]
  },
  "nodes": $NODES
}
JSON
cat "$OUT"
