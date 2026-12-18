#!/usr/bin/env bash
# Moves a deployment to a new registry contract while keeping its council key.
#
#   scripts/carry-over.sh production          keys wdp-*, authorities read from https://warrant-desk.fly.dev
#   scripts/carry-over.sh testnet [site]      keys wd-*, authorities read from the site (default http://localhost:5179)
#
# A contract here cannot be replaced in place, and the token reads the council
# key from the registry it was built with, for good. So a new registry is
# deployed and told to carry over the old one: it copies the three seats with
# their public key shares, the timelocks and the baseline rules, and refuses
# unless those shares make exactly the old key. Then every active authority is
# copied, with the date the custodians approved it. Balances, accounts and
# verifications are untouched: the token, the policy and the accounts stay.
#
# The deployment file then names the new registry, and the old one as
# `auditor` so the upkeep keeps the key the token reads alive. Redeploy the API
# and the three nodes afterwards. The nodes keep their key shares.
set -euo pipefail
cd "$(dirname "$0")/.."
NAME=${1:-}
case "$NAME" in
  production) P=wdp; SITE=${2:-https://warrant-desk.fly.dev} ;;
  testnet) P=wd; SITE=${2:-http://localhost:5179} ;;
  *) sed -n '4,5p' "$0"; exit 1 ;;
esac
STELLAR=${STELLAR:-$(command -v stellar)}
NET=testnet
FILE=deployments/$NAME.json
field() { node -e "const d=require('./$FILE'); const v=$1; console.log(typeof v === 'string' ? v : JSON.stringify(v))"; }
read_old() { "$STELLAR" contract invoke --network $NET --source $P-admin --id "$OLD" --send=no -- "$@" | tail -1; }

OLD=$(field 'd.contracts.registry')
ADMIN=$("$STELLAR" keys address $P-admin)
[ "$ADMIN" = "$(field 'd.roles.admin')" ] || { echo "$P-admin in this keystore is not the admin of $FILE" >&2; exit 1; }
[ "$(read_old phase)" = "1" ] || { echo "the registry $OLD is not active" >&2; exit 1; }

echo "Authorities to carry over (from $SITE)"
REQUESTERS=$(curl -fsS -m 20 "$SITE/api/public/requesters" | node -e '
  let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
    for (const r of JSON.parse(s).requesters) if (r.status === "active") console.log(r.account);
  })')
echo "${REQUESTERS:-none}"

echo "Deploying the new registry"
NEW=$("$STELLAR" contract deploy --network $NET --source $P-admin --wasm contracts/wasm/wd_registry.wasm -- \
  --admin "$ADMIN" --operator "$(field 'd.roles.operator')" --policy "$(field 'd.contracts.legacyPolicy ?? d.contracts.policy')" \
  --auditor_id "$(field 'd.auditorId')" --delays "$(read_old delays)" --baseline "$(read_old profile --name baseline)" | tail -1)
echo "$NEW"

echo "Carrying over the council of $OLD"
"$STELLAR" contract invoke --network $NET --source $P-admin --id "$NEW" -- carry_over --predecessor "$OLD" >/dev/null
for r in $REQUESTERS; do
  echo "Carrying over authority $r"
  "$STELLAR" contract invoke --network $NET --source $P-admin --id "$NEW" -- carry_over_requester --requester "$r" >/dev/null
done

node -e "
  const fs = require('fs');
  const d = JSON.parse(fs.readFileSync('$FILE', 'utf8'));
  // The token's key store is the first registry, however many times this runs.
  d.contracts.auditor = d.contracts.auditor ?? d.contracts.registry;
  d.contracts.registry = '$NEW';
  fs.writeFileSync('$FILE', JSON.stringify(d, null, 2) + '\n');
"
echo "Done. $FILE now names registry $NEW (the token still reads the key from $(field 'd.contracts.auditor'))."
echo "Next: redeploy the API and the three nodes so they use it."
