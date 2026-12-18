#!/usr/bin/env bash
# Operator tasks against the live site (warrant-desk.fly.dev, deployment
# "production", keys wdp-* in the stellar CLI keystore). Commands run inside
# the API machine, which holds the secrets and reaches the database.
#
#   scripts/production.sh bootstrap --email <you> --name "<operator org>" --country <CC>
#                                   operator organization + admin invitation
#   scripts/production.sh seat --owner <email> --country <CC> \
#        --names "<seat 1>|<seat 2>|<seat 3>" --independence "<i|o>,<i|o>,<i|o>"
#                                   create the custodian organizations and seat the Fly nodes
#   scripts/production.sh authorities --owner <email> --authority "<name>;<CC>;<kind>" [...]
#                                   create authority organizations owned by <email>
#                                   (kind: tax_authority|financial_regulator|court|law_enforcement)
#   scripts/production.sh status    health of the site and the three nodes
#
# The owner of the custodian organizations must have signed up on the live
# site first. Mark a seat independent (i) only if the organization holding it
# is independent of the operator: the flag is public and permanent.
set -euo pipefail
cd "$(dirname "$0")/.."
STELLAR=${STELLAR:-/usr/local/bin/stellar}
APP=${APP:-warrant-desk}
SITE=https://$APP.fly.dev
node_app() { echo "$APP-node-$1"; }
node_url() { echo "https://$(node_app "$1").fly.dev"; }

# Runs an API script on the machine. Arguments travel NUL-separated and
# base64-encoded, so names with spaces or quotes arrive intact.
remote() {
  local script=$1; shift
  local args; args=$(printf '%s\0' "$@" | base64 | tr -d '\n')
  fly ssh console -a "$APP" -C "sh -c 'cd /app/apps/api && echo $args | base64 -d | xargs -0 node_modules/.bin/tsx src/$script.ts'"
}

seat() {
  local owner="" country="" names="" independence=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --owner) owner=$2; shift 2 ;;
      --country) country=$2; shift 2 ;;
      --names) names=$2; shift 2 ;;
      --independence) independence=$2; shift 2 ;;
      *) echo "unknown option $1" >&2; exit 1 ;;
    esac
  done
  IFS='|' read -r -a N <<< "$names"
  IFS=',' read -r -a I <<< "$independence"
  [ -n "$owner" ] && [ -n "$country" ] && [ ${#N[@]} -eq 3 ] && [ ${#I[@]} -eq 3 ] || { sed -n '8,9p' "$0"; exit 1; }
  local args=(--owner "$owner" --country "$country")
  for s in 1 2 3; do
    local ind=operator; [ "${I[$((s - 1))]}" = "i" ] && ind=independent
    args+=(--custodian "$s;${N[$((s - 1))]};$ind;$("$STELLAR" keys address "wdp-node-$s");$(node_url $s)")
  done
  remote council "${args[@]}"
}

status() {
  printf "site    "; curl -s -m 10 "$SITE/api/health" || printf "not reachable"; echo
  for s in 1 2 3; do printf "seat %s  " "$s"; curl -s -m 10 "$(node_url $s)/status" || printf "not reachable"; echo; done
}

cmd=${1:-}; shift || true
case "$cmd" in
  bootstrap) remote bootstrap "$@" ;;
  seat) seat "$@" ;;
  authorities) remote authorities "$@" ;;
  status) status ;;
  *) sed -n '2,18p' "$0"; exit 1 ;;
esac
