#!/bin/zsh
# Runs the API locally against the dev database (port 54329) with the testnet
# signer keys from the stellar CLI keystore. No secret is stored in this file.
S=${STELLAR_BIN:-stellar}
export DATABASE_URL=${DATABASE_URL:-postgres://wd@127.0.0.1:54329/warrant_desk}
export PUBLIC_ORIGIN=${PUBLIC_ORIGIN:-http://localhost:5179}
export ADMIN_SECRET=$($S keys secret wd-admin)
export KYC_SERVICE_SECRET=$($S keys secret wd-kyc)
export OPERATOR_SECRET=$($S keys secret wd-operator)
export COMPLIANCE_DESK_SECRET=$($S keys secret wd-desk)
export RELAYER_SECRETS=$($S keys secret wd-relay-1),$($S keys secret wd-relay-2),$($S keys secret wd-relay-3)
cd "$(dirname "$0")/../apps/api" && exec npx tsx src/main.ts
