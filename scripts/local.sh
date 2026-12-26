#!/usr/bin/env bash
# Runs all of Warrant Desk on one machine, against Stellar testnet: your own
# set of contracts, the operator's API, three custodian nodes and the web app.
#
#   scripts/local.sh setup     once: packages, database, mail catcher, your own
#                              contracts and role keys, three node keys
#   scripts/local.sh start     pack the SDKs, then start the API, the three nodes and the web app
#   scripts/local.sh operator --email <you@example.org> [--name "Operator Ltd"] [--country GB]
#                              create the operator and print its first
#                              administrator's invitation link
#   scripts/local.sh demo --email <you@example.org> [--country GB]
#                              after start: one person plays every role. Creates
#                              the operator (waits while you join), seats three
#                              custodians and adds an authority, all yours, then
#                              lists the steps that need your passkey
#   scripts/local.sh status    check that everything is ready (changes nothing)
#   scripts/local.sh stop      stop what start started
#   scripts/local.sh down      stop, and stop the database and mail containers too
#
# Ports: web 5179 (or WEB_PORT, the same for every command), API 8080, nodes 8091-8093, Postgres 54329, mail 1025 and 8025.
# Keys live in the stellar CLI keystore (wd-admin, wd-kyc, wd-desk, wd-operator,
# wd-relay-1..3, wd-node-1..3) and node state under .council/ (gitignored).
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
RUN="$ROOT/.local"
STELLAR=${STELLAR:-$(command -v stellar || true)}
export STELLAR
. scripts/stellar-retry.sh
export DATABASE_URL=${DATABASE_URL:-postgres://wd@127.0.0.1:54329/warrant_desk}
# Passkeys are bound to this origin. Set WEB_PORT if 5179 is taken.
WEB_PORT=${WEB_PORT:-5179}
export PUBLIC_ORIGIN=http://localhost:$WEB_PORT
MAIL_UI=http://localhost:8025

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
compose() { docker compose -f "$ROOT/compose.yaml" "$@"; }
port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null || (exec 3<>"/dev/tcp/::1/$1") 2>/dev/null; }
# True when DATABASE_URL points at the database this script's containers serve.
default_db() { [ "$DATABASE_URL" = "postgres://wd@127.0.0.1:54329/warrant_desk" ]; }

prerequisites() {
  local missing=0
  if have node && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ]; then echo "  ok  Node $(node -v)"; else echo "  --  Node 22 or later: https://nodejs.org"; missing=1; fi
  if have pnpm; then echo "  ok  pnpm $(pnpm -v)"; else echo "  --  pnpm: run 'corepack enable' (comes with Node)"; missing=1; fi
  if [ -n "$STELLAR" ]; then echo "  ok  $("$STELLAR" --version | head -1)"; else echo "  --  Stellar CLI: 'brew install stellar-cli', or see https://developers.stellar.org/docs/tools/cli/install-cli"; missing=1; fi
  if have docker && docker info >/dev/null 2>&1; then echo "  ok  Docker (runs Postgres and the mail catcher)"
  elif default_db; then echo "  --  Docker, running. Or bring your own Postgres 14+ and set DATABASE_URL (see the README)"; missing=1
  else echo "  ok  Your own Postgres at DATABASE_URL"; fi
  have python3 || { echo "  --  python3 (used by the deploy script)"; missing=1; }
  have curl || { echo "  --  curl"; missing=1; }
  [ "$missing" = 0 ] || die "Install what is missing above, then run scripts/local.sh setup again."
}

services_up() {
  if default_db && have docker && docker info >/dev/null 2>&1; then
    # A Postgres already answering on 54329 that is not ours is used as it is.
    local which=""
    if port_open 54329 && [ -z "$(compose ps -q postgres 2>/dev/null)" ]; then
      which=mailpit
      echo "Using the Postgres already running on 54329"
      port_open 1025 && return 0
    fi
    compose up -d --wait --quiet-pull $which >/dev/null 2>"$RUN/compose.log" || { tail -20 "$RUN/compose.log"; die "Postgres or the mail catcher did not start."; }
    [ -n "$which" ] && { echo "The mail catcher on $MAIL_UI is running"; return 0; }
    echo "Postgres on 54329 and the mail catcher on $MAIL_UI are running"
    compose exec -T postgres psql -U wd -d warrant_desk -tAc "select 1 from pg_database where datname = 'warrant_desk_test'" | grep -q 1 \
      || compose exec -T postgres createdb -U wd warrant_desk_test
  fi
}

# Your own contracts. A deployment is yours when the keystore holds its admin
# key; otherwise (a fresh clone) a new set is deployed and replaces
# deployments/testnet.json in your copy of the repository.
contracts() {
  local mine theirs
  mine=$("$STELLAR" keys address wd-admin 2>/dev/null || true)
  theirs=$(node -p "require('./deployments/testnet.json').roles.admin")
  if [ -n "$mine" ] && [ "$mine" = "$theirs" ] && [ -z "${FRESH:-}" ]; then
    echo "Using your contracts in deployments/testnet.json"
    team_contract
  else
    local before s
    before=$(node -p "require('./deployments/testnet.json').contracts.registry")
    echo "Deploying your own contracts to testnet. This takes a few minutes (log: .local/deploy.log)"
    FRESH=1 scripts/deploy-testnet.sh > "$RUN/deploy.log" 2>&1 || { tail -30 "$RUN/deploy.log"; die "Deploying the contracts failed. The full log is .local/deploy.log"; }
    echo "Deployed. Addresses are in deployments/testnet.json"
    # A node's state (its key share and index) belongs to the contracts it was
    # made for; the new council starts from empty nodes. Kept, not deleted.
    for s in 1 2 3; do
      if [ -n "$(ls -A ".council/node-$s" 2>/dev/null)" ]; then
        mkdir -p ".council/before-$before"
        mv ".council/node-$s" ".council/before-$before/node-$s"
        echo "Node $s's state for the earlier contracts moved to .council/before-$before/node-$s"
      fi
    done
  fi
}

# Contracts deployed before the team policy existed lack it, and without it a
# business's officers cannot sign with their own accounts or approve payments.
# Adds just that contract to your own deployment; the rest stays as it is.
team_contract() {
  [ -n "$(node -p "require('./deployments/testnet.json').contracts.team || ''")" ] && return 0
  local mine team
  mine=$("$STELLAR" keys address wd-admin 2>/dev/null || true)
  [ -n "$mine" ] && [ "$mine" = "$(node -p "require('./deployments/testnet.json').roles.admin")" ] || return 0
  echo "Adding the team policy contract to your deployment"
  team=$(stellar_retry contract deploy --network testnet --source wd-admin --alias wd-team \
    --wasm contracts/wasm/wd_team.wasm 2>"$RUN/team.log" | tail -1) || { cat "$RUN/team.log"; die "Deploying the team policy failed."; }
  [[ "$team" =~ ^C[A-Z2-7]{55}$ ]] || { cat "$RUN/team.log"; die "Deploying the team policy failed."; }
  python3 - "$team" <<'PY'
import json, sys
p = 'deployments/testnet.json'
d = json.load(open(p))
d['contracts']['team'] = sys.argv[1]
open(p, 'w').write(json.dumps(d, indent=2) + '\n')
PY
  echo "Team policy: $team"
}

# The three nodes this machine runs, written into the deployment so that a
# custodian can switch one on from the web app.
nodes() {
  scripts/council-local.sh keys 2>"$RUN/keys.log" || { cat "$RUN/keys.log"; die "Creating the node keys failed."; }
  local a1 a2 a3
  a1=$("$STELLAR" keys address wd-node-1); a2=$("$STELLAR" keys address wd-node-2); a3=$("$STELLAR" keys address wd-node-3)
  python3 - "$a1" "$a2" "$a3" <<'PY'
import json, sys
p = 'deployments/testnet.json'
d = json.load(open(p))
d['nodes'] = [{'address': a, 'url': f'http://localhost:{8090 + i}'} for i, a in enumerate(sys.argv[1:], 1)]
open(p, 'w').write(json.dumps(d, indent=2) + '\n')
PY
}

setup() {
  mkdir -p "$RUN"
  say "Checking what is installed"
  prerequisites
  say "Installing packages"
  pnpm install --frozen-lockfile --reporter=silent
  say "Starting the database and the mail catcher"
  services_up
  say "Contracts"
  contracts
  say "Custodian node keys"
  nodes
  say "Database tables"
  (cd apps/api && npx tsx src/migrate.ts) >/dev/null
  say "Ready. Next: scripts/local.sh start"
}

# The API's environment: role keys from the keystore, email to the mail
# catcher unless you configured SMTP yourself (in the environment or apps/api/.env).
api_env() {
  export ADMIN_SECRET=${ADMIN_SECRET:-$("$STELLAR" keys secret wd-admin)}
  export KYC_SERVICE_SECRET=${KYC_SERVICE_SECRET:-$("$STELLAR" keys secret wd-kyc)}
  export OPERATOR_SECRET=${OPERATOR_SECRET:-$("$STELLAR" keys secret wd-operator)}
  export COMPLIANCE_DESK_SECRET=${COMPLIANCE_DESK_SECRET:-$("$STELLAR" keys secret wd-desk)}
  export RELAYER_SECRETS=${RELAYER_SECRETS:-$("$STELLAR" keys secret wd-relay-1),$("$STELLAR" keys secret wd-relay-2),$("$STELLAR" keys secret wd-relay-3)}
  if [ -z "${SMTP_URL:-}" ] && ! grep -qs '^SMTP_URL=.' apps/api/.env && port_open 1025; then
    export SMTP_URL=smtp://127.0.0.1:1025
    export MAIL_FROM=${MAIL_FROM:-'Warrant Desk <no-reply@warrant-desk.local>'}
  fi
}

running() { [ -f "$RUN/$1.pid" ] && kill -0 "$(cat "$RUN/$1.pid")" 2>/dev/null; }

kill_tree() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$child"; done
  kill "$1" 2>/dev/null || true
}

wait_for() { # url what log pid-name
  local i
  for i in $(seq 1 60); do
    running "$4" || break
    curl -fs -o /dev/null "$1" && return 0
    sleep 1
  done
  tail -15 "$3"
  die "$2 did not start. The full log is $3"
}

# A port held by some other program would make the web app or the API look
# started when it is not.
ports_free() {
  local busy=""
  running api || ! port_open 8080 || busy="$busy 8080"
  running web || ! port_open "$WEB_PORT" || busy="$busy $WEB_PORT"
  local s
  for s in 1 2 3; do
    { [ -f .council/node-$s.pid ] && kill -0 "$(cat .council/node-$s.pid)" 2>/dev/null; } || ! port_open $((8090 + s)) || busy="$busy $((8090 + s))"
  done
  [ -z "$busy" ] || die "Another program is using port(s)$busy. Stop it, then run scripts/local.sh start again."
}

start() {
  [ -n "$STELLAR" ] || die "The Stellar CLI is missing: run scripts/local.sh setup first."
  mkdir -p "$RUN"
  ports_free
  services_up
  team_contract
  api_env
  say "Packing the SDK packages"
  node scripts/pack-sdks.mjs || die "The SDK packages did not build. Fix the error above, then run scripts/local.sh start again."
  if running api; then echo "API already running"; else
    (cd apps/api; nohup npx tsx src/main.ts >> "$RUN/api.log" 2>&1 < /dev/null & echo $! > "$RUN/api.pid")
    wait_for http://localhost:8080/health API "$RUN/api.log" api
    echo "API on http://localhost:8080, log .local/api.log"
  fi
  scripts/council-local.sh start
  if running web; then echo "Web app already running"; else
    (cd apps/web; nohup npx vite --port "$WEB_PORT" --strictPort >> "$RUN/web.log" 2>&1 < /dev/null & echo $! > "$RUN/web.pid")
    wait_for "$PUBLIC_ORIGIN" "The web app" "$RUN/web.log" web
  fi
  say "Open $PUBLIC_ORIGIN (use localhost, not 127.0.0.1: passkeys are tied to it)"
  if [ -n "${SMTP_URL:-}" ] && [ "$SMTP_URL" = smtp://127.0.0.1:1025 ]; then echo "Emails, including sign-up codes, arrive at $MAIL_UI"; fi
}

stop() {
  for s in web api; do
    if [ -f "$RUN/$s.pid" ]; then kill_tree "$(cat "$RUN/$s.pid")"; rm -f "$RUN/$s.pid"; echo "$s stopped"; fi
  done
  scripts/council-local.sh stop
}

operator() {
  local email="" name="Operator Ltd" country="GB"
  while [ $# -gt 0 ]; do
    case "$1" in
      --email) email=$2; shift 2 ;;
      --name) name=$2; shift 2 ;;
      --country) country=$2; shift 2 ;;
      *) die "unknown option $1" ;;
    esac
  done
  [ -n "$email" ] || die "usage: scripts/local.sh operator --email <you@example.org> [--name \"Operator Ltd\"] [--country GB]"
  (cd apps/api && npx tsx src/bootstrap.ts --email "$email" --name "$name" --country "$country")
}

# Prints the first column of the first row of a query, or nothing.
db_value() { # sql [param...]
  (cd apps/api && node -e '
const { Client } = require("pg");
const c = new Client({ connectionString: process.env.DATABASE_URL });
c.connect()
  .then(() => c.query(process.argv[1], process.argv.slice(2)))
  .then((r) => { console.log(r.rows.length ? String(Object.values(r.rows[0])[0]) : ""); return c.end(); })
  .catch((e) => { console.error(e.message); process.exit(1); });
' "$@")
}

# One person plays every role, so the whole flow can be tried with one passkey
# and one browser. Everything here is what the operator could do by hand in the
# app; the steps that need a passkey (accounts, papers, votes, signing up a holder)
# are left to you and listed at the end. Running it again skips what is done.
demo() {
  local email="" country="GB"
  while [ $# -gt 0 ]; do
    case "$1" in
      --email) email=$2; shift 2 ;;
      --country) country=$2; shift 2 ;;
      *) die "unknown option $1" ;;
    esac
  done
  [ -n "$email" ] || die "usage: scripts/local.sh demo --email <you@example.org> [--country GB]"
  [[ "$country" =~ ^[A-Z]{2}$ ]] || die "--country takes a two-letter country code, such as GB"
  curl -fs -o /dev/null http://localhost:8080/health || die "Start everything first: scripts/local.sh start"
  local staff="select count(*) from users u join memberships m on m.user_id = u.id join organizations o on o.id = m.org_id where lower(u.email) = lower(\$1) and o.kind = 'operator'"

  say "1 of 3: the operator"
  if [ "$(db_value "$staff" "$email")" != 0 ]; then
    echo "$email is already on the operator's staff"
  else
    [ -z "$(db_value 'select id from users where lower(email) = lower($1)' "$email")" ] \
      || die "$email has signed up, but is not on the operator's staff. Use the operator administrator's email."
    operator --email "$email"
    echo
    echo "Open the link above (use localhost), enter your name and create a passkey."
    echo "Waiting for you to join, for up to 15 minutes..."
    local i
    for i in $(seq 1 300); do
      [ "$(db_value "$staff" "$email")" != 0 ] && break
      sleep 3
    done
    [ "$(db_value "$staff" "$email")" != 0 ] || die "Nobody joined. Run the same command again for a new link."
    echo "Joined."
  fi

  say "2 of 3: three custodians, seated on-chain"
  scripts/council-local.sh seat --owner "$email" --country "$country" \
    --names "Alder Custody Ltd|Birch Trustees Ltd|Cedar Keys Ltd" --independence "o,i,i"

  say "3 of 3: an authority"
  api_env
  (cd apps/api && npx tsx src/authorities.ts --owner "$email" --authority "Example Revenue Office;$country;tax_authority")

  say "The rest needs your passkey. Sign in at $PUBLIC_ORIGIN as $email"
  cat <<EOF
Switch between your organizations with the menu at the top left.

 1. Wait for the council: within a minute or two it is active
    (scripts/local.sh status shows it; for a minute after that the seats may
    still show FAIL while the nodes save their key shares).
 2. Accredit the authority. Open Example Revenue Office, create its account and
    add any PDF as its paper. As the operator, Organizations -> Propose to
    custodians. As Alder and as Birch, approve it on the Council page. As the
    operator, Council and rules -> Apply.
 3. In your personal account, turn on private payments on Home: 10 test USDC.
 4. Add an organization -> Set up a business, create its account and turn on
    its payments, then send it 1.50 from your personal account (its address
    is under Add money -> Someone who uses Warrant Desk).
 5. A minute or more later, as Example Revenue Office, file a warrant on your
    own personal account, dates ending today. As Alder and as Birch, approve it under Reviews. About
    three minutes later, open the records.
 You need no other email. The README, "The quickest way: one email, every
 role", has the rest: blocking, the bank and the developer example.
EOF
}

status() {
  WEB=$PUBLIC_ORIGIN node scripts/preflight.mjs || true
  if port_open 8025; then echo " ok   Mail catcher: $MAIL_UI"; fi
}

cmd=${1:-}; shift || true
case "$cmd" in
  setup) setup ;;
  start) start ;;
  stop) stop ;;
  down) stop; compose down ;;
  operator) operator "$@" ;;
  status) status ;;
  demo) demo "$@" ;;
  *) sed -n '2,22p' "$0"; exit 1 ;;
esac
