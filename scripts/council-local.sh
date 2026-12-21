#!/usr/bin/env bash
# Runs the three custodian nodes on this machine, for a council whose seats
# are all held by one party for now. Each node keeps its own key, state key
# and data directory under .council/ (gitignored); its Stellar key lives in
# the stellar CLI keystore as wd-node-<seat>.
#
#   scripts/council-local.sh keys                 create and fund the node keys
#   scripts/council-local.sh seat --owner <email> --country <CC> \
#        --names "<seat 1>|<seat 2>|<seat 3>" --independence "<i|o>,<i|o>,<i|o>"
#                                                 create the custodian organizations and seat them
#   scripts/council-local.sh start | stop | status
#
# The registry activates only with at least two seats marked independent.
# Mark a seat independent only if the organization holding it is
# independent of the operator: the flag is public and permanent.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
DIR="$ROOT/.council"
STELLAR=${STELLAR:-$(command -v stellar || echo stellar)}
. "$ROOT/scripts/stellar-retry.sh"
PORT_BASE=8090
mkdir -p "$DIR" && chmod 700 "$DIR"

node_addr() { "$STELLAR" keys address "wd-node-$1"; }
url() { echo "http://localhost:$((PORT_BASE + $1))"; }

keys() {
  for s in 1 2 3; do
    if ! "$STELLAR" keys address "wd-node-$s" >/dev/null 2>&1; then
      stellar_retry keys generate "wd-node-$s" --network testnet --fund --overwrite >/dev/null
    fi
    [ -f "$DIR/node-$s.state-key" ] || { umask 077; openssl rand -hex 32 > "$DIR/node-$s.state-key"; }
    mkdir -p "$DIR/node-$s"
    echo "seat $s  node $(node_addr $s)  $(url $s)"
  done
}

api_env() {
  export DATABASE_URL=${DATABASE_URL:-postgres://wd@127.0.0.1:54329/warrant_desk}
  export PUBLIC_ORIGIN=${PUBLIC_ORIGIN:-http://localhost:5179}
  export ADMIN_SECRET=${ADMIN_SECRET:-$("$STELLAR" keys secret wd-admin)}
  export OPERATOR_SECRET=${OPERATOR_SECRET:-$("$STELLAR" keys secret wd-operator)}
  export KYC_SERVICE_SECRET=${KYC_SERVICE_SECRET:-$("$STELLAR" keys secret wd-kyc)}
  export RELAYER_SECRETS=${RELAYER_SECRETS:-$("$STELLAR" keys secret wd-relay-1),$("$STELLAR" keys secret wd-relay-2),$("$STELLAR" keys secret wd-relay-3)}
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
  [ -n "$owner" ] && [ -n "$country" ] && [ ${#N[@]} -eq 3 ] && [ ${#I[@]} -eq 3 ] || { sed -n '9,11p' "$0"; exit 1; }
  local args=()
  for s in 1 2 3; do
    local ind=operator; [ "${I[$((s - 1))]}" = "i" ] && ind=independent
    args+=(--custodian "$s;${N[$((s - 1))]};$ind;$(node_addr $s);$(url $s)")
  done
  api_env
  (cd apps/api && npx tsx src/council.ts --owner "$owner" --country "$country" "${args[@]}")
}

peers_for() {
  local json="{" sep=""
  for s in 1 2 3; do [ "$s" = "$1" ] && continue; json+="$sep\"$s\":\"$(url $s)\""; sep=","; done
  echo "$json}"
}

start() {
  for s in 1 2 3; do
    if [ -f "$DIR/node-$s.pid" ] && kill -0 "$(cat "$DIR/node-$s.pid")" 2>/dev/null; then echo "seat $s already running"; continue; fi
    (
      cd apps/node
      SEAT=$s NODE_SECRET=$("$STELLAR" keys secret "wd-node-$s") STATE_KEY=$(cat "$DIR/node-$s.state-key") \
      DATA_DIR="$DIR/node-$s" PEERS=$(peers_for $s) PORT=$((PORT_BASE + s)) \
      nohup npx tsx src/main.ts >> "$DIR/node-$s.log" 2>&1 < /dev/null &
      echo $! > "$DIR/node-$s.pid"
    )
    echo "seat $s started on $(url $s), log .council/node-$s.log"
  done
}

kill_tree() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$child"; done
  kill "$1" 2>/dev/null || true
}

stop() {
  for s in 1 2 3; do
    if [ -f "$DIR/node-$s.pid" ]; then kill_tree "$(cat "$DIR/node-$s.pid")"; rm -f "$DIR/node-$s.pid"; echo "seat $s stopped"; fi
  done
}

status() {
  for s in 1 2 3; do
    printf "seat %s  " "$s"; curl -s -m 3 "$(url $s)/status" || printf "not reachable"; echo
  done
}

cmd=${1:-}; shift || true
case "$cmd" in
  keys) keys ;;
  seat) seat "$@" ;;
  start) start ;;
  stop) stop ;;
  status) status ;;
  *) sed -n '2,15p' "$0"; exit 1 ;;
esac
