#!/usr/bin/env bash
# Compiles the confidential-token circuits with the pinned nargo and copies the
# artifacts the SDK proves with into packages/sdk/circuits.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PWD/tools/bin:$PATH"
[ "$(nargo --version | head -1)" = "nargo version = 1.0.0-beta.11" ] || { echo "need nargo 1.0.0-beta.11 in tools/bin" >&2; exit 1; }
(cd circuits/oz && nargo compile --workspace)
mkdir -p packages/sdk/circuits
for c in register withdraw transfer; do
  cp "circuits/oz/target/circuit_$c.json" "packages/sdk/circuits/$c.json"
done
ls -la packages/sdk/circuits
