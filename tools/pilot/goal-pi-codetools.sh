#!/bin/bash
# Owner launcher for the code-tools v2 07h pilot (~/goal-code-pilot-06; tables 01-05 in ~/goal-code-pilot-01..05 are consumed records). Never reads credential files.
#   goal-pi-codetools.sh --check          offline checks only (no model, no network; Docker rehearsal with --network none)
#   goal-pi-codetools.sh [pi args...]     the same checks, then the CT Pi host with an exclusive extension set
#                                         (--no-extensions -e <pinned sign-in entry> -e <this checkout src/extension.ts>)
# Paid model turns start only after the campaign consent screen (Run) inside Pi.
set -euo pipefail
ROOT=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
NODE=/Users/toby/.nvm/versions/node/v24.22.2/bin/node
DOCKER=/opt/homebrew/bin/docker
WS="$HOME/goal-code-pilot-06"
CHECK=0
if [[ "${1:-}" == --check ]]; then
  CHECK=1; shift
  [[ "$#" == 0 ]] || { printf '%s\n' 'usage: goal-pi-codetools.sh --check | goal-pi-codetools.sh [pi args...]' >&2; exit 64; }
fi
[[ -x "$NODE" && -x "$DOCKER" && -S "$HOME/.docker/run/docker.sock" && -f "$ROOT/src/extension.ts" && -d "$WS" ]] || {
  printf '%s\n' 'Missing fixed Node, local Docker CLI/socket, checkout entry or the pilot workspace.' >&2
  exit 1
}
[[ -f "$ROOT/.tmp/unit/goal-execution-code-tools-live.js" ]] || { printf '%s\n' 'Run `npm run test:build` in the checkout first.' >&2; exit 1; }
clean=(/usr/bin/env -i "HOME=$HOME" PATH=/usr/bin:/bin TMPDIR=/private/tmp LANG=C)
echo "== 1/3 pilot table (real 07h, sonnet-5-5 high, S0 x2, B30): byte-exact re-derivation, admission, consent preview =="
"${clean[@]}" "$NODE" "$ROOT/tools/pilot/prepare-goal-codetools.mjs" --verify "$WS"
echo "== 2/3 qualification, pinned sign-in identity, CT Pi host, Docker presence =="
FACTS=$("${clean[@]}" "$NODE" "$ROOT/tools/pilot/check-goal-codetools.mjs" "$WS") || { printf '%s\n' "$FACTS" >&2; echo 'Check failed: do not start.' >&2; exit 1; }
"${clean[@]}" "$NODE" -e 'for (const c of JSON.parse(process.argv[1]).checks) console.log(`  [${c.ok ? "v" : "x"}] ${c.label}${c.detail ? ` (${c.detail})` : ""}`)' "$FACTS"
echo "== 3/3 pinned converter tool surface + fixed Docker rehearsal (no provider request) =="
"${clean[@]}" "$NODE" "$ROOT/tools/release/qualify-code-tools-binding.mjs" --docker-rehearsal "$DOCKER" "unix://$HOME/.docker/run/docker.sock" >/dev/null
echo "  [v] --network none, read-only /src, UID 65534, resource limits; own nonce containers removed"
if [[ $CHECK == 1 ]]; then
  printf 'Offline check passed (%s). Paid turns need the campaign consent inside Pi.\n' "$WS"
  exit 0
fi
fact() { "${clean[@]}" "$NODE" -e 'process.stdout.write(String(JSON.parse(process.argv[1]).launch[process.argv[2]] ?? ""))' "$FACTS" "$1"; }
AUTH=$(fact authEntry); WF=$(fact workflowEntry); HOST=$(fact ctHost); CLI=$(fact ctCli); CONFIG=$(fact initialSdkConfig)
for p in "$AUTH" "$WF" "$HOST" "$CLI" "$CONFIG"; do [[ -n "$p" ]] || { echo 'launch path missing' >&2; exit 1; }; done
# Child pi workers resolve the CT bundle first (same node), as in the a9r launches.
BIN="$ROOT/.tmp/pilot-bin"; mkdir -p "$BIN"
ln -sfn "$CLI" "$BIN/pi"; ln -sfn "$NODE" "$BIN/node"
export PATH="$BIN:$PATH" PI_CODING_AGENT_DIR="$HOME/.pi/agent" PI_WORKFLOW_GOAL_INITIAL_SDK_CONFIG="$CONFIG"
[[ "$(command -v pi)" == "$BIN/pi" ]] || { echo 'PATH setup failed' >&2; exit 1; }
echo "== start: CT Pi host (exclusive launch) in $WS =="
echo "  next: /workflow goal campaign SHARD-PLAN.json --stop-line 30   -> read the consent screen -> Run"
cd "$WS"
exec "$NODE" "$HOST" --no-extensions -e "$AUTH" -e "$WF" "$@"
