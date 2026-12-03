#!/bin/bash
# Owner launcher for a locally approved code-tools v2 workspace. Never reads credentials during --check.
#   goal-pi-codetools.sh --check WORKSPACE        offline checks only (no model/network; local Docker rehearsal)
#   goal-pi-codetools.sh WORKSPACE [pi args...]   same checks, then the CT Pi host with an exclusive extension set
#                                         (--no-extensions -e <pinned sign-in entry> -e <this checkout src/extension.ts>)
# Paid model turns start only after the campaign consent screen (Run) inside Pi.
set -euo pipefail
ROOT=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
NODE=/Users/toby/.nvm/versions/node/v24.22.2/bin/node
DOCKER=/opt/homebrew/bin/docker
CHECK=0
if [[ "${1:-}" == --check ]]; then CHECK=1; shift; fi
if [[ "$#" == 0 || "${1:-}" != /* || ( $CHECK == 1 && "$#" != 1 ) ]]; then
  printf '%s\n' 'usage: goal-pi-codetools.sh --check /absolute/workspace | goal-pi-codetools.sh /absolute/workspace [pi args...]' >&2
  exit 64
fi
WS="$1"; shift
[[ -x "$NODE" && -f "$ROOT/src/extension.ts" ]] || {
  printf '%s\n' 'Missing fixed Node or checkout entry.' >&2
  exit 1
}
[[ -f "$ROOT/.tmp/unit/goal-execution-code-tools-live.js" ]] || { printf '%s\n' 'Run `npm run test:build` in the checkout first.' >&2; exit 1; }
clean=(/usr/bin/env -i "HOME=$HOME" PATH=/usr/bin:/bin TMPDIR=/private/tmp LANG=C)
echo "== 1/3 code-tools table: byte-exact re-derivation, admission, owner approval, consent preview =="
"${clean[@]}" "$NODE" "$ROOT/tools/pilot/prepare-goal-codetools.mjs" --verify "$WS"
[[ -x "$DOCKER" && -S "$HOME/.docker/run/docker.sock" ]] || { echo 'Missing local Docker CLI/socket.' >&2; exit 1; }
echo "== 2/3 qualification, pinned sign-in identity, CT Pi host, Docker presence =="
FACT_POLICY='(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (literal "/dev/null"))(deny file-read-data (regex #"/(auth[.]json|anthropic-auth-[^/]*[.]json|[.]env[^/]*|[Mm][Cc][Pp][^/]*[.]json|[^/]+[.](pem|key|p12))$"))'
FACTS=$("${clean[@]}" /usr/bin/sandbox-exec -p "$FACT_POLICY" "$NODE" "$ROOT/tools/pilot/check-goal-codetools.mjs" "$WS") || { printf '%s\n' "$FACTS" >&2; echo 'Check failed: do not start.' >&2; exit 1; }
"${clean[@]}" "$NODE" -e 'for (const c of JSON.parse(process.argv[1]).checks) console.log(`  [${c.ok ? "v" : "x"}] ${c.label}${c.detail ? ` (${c.detail})` : ""}`)' "$FACTS"
echo "== 3/3 pinned converter tool surface + fixed Docker rehearsal (no provider request) =="
MODELS=$("${clean[@]}" "$NODE" -e 'console.log(JSON.parse(process.argv[1]).launch.models.join(" "))' "$FACTS")
for model in $MODELS; do
  "${clean[@]}" "$NODE" "$ROOT/tools/release/qualify-code-tools-binding.mjs" --model "$model" --docker-rehearsal "$DOCKER" "unix://$HOME/.docker/run/docker.sock" >/dev/null
done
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
echo "  next: /workflow goal campaign SHARD-PLAN.json --stop-line $(fact stopLine)   -> read the consent screen -> Run"
cd "$WS"
exec "$NODE" "$HOST" --no-extensions -e "$AUTH" -e "$WF" "$@"
