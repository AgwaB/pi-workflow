#!/bin/bash
# Offline check for this checkout. Do not start a Pi session while the paid v2 gate is closed.
set -euo pipefail
ROOT=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
NODE=/Users/toby/.nvm/versions/node/v24.22.2/bin/node
DOCKER=/opt/homebrew/bin/docker
if [[ "$#" != 1 || "$1" != --check ]]; then
  printf '%s\n' 'Pi launch refused: no live code-tools binding is qualified. Use --check for an offline rehearsal.' >&2
  exit 64
fi
[[ -x "$NODE" && -x "$DOCKER" && -S "$HOME/.docker/run/docker.sock" && -f "$ROOT/src/extension.ts" ]] || {
  printf '%s\n' 'Missing fixed Node, local Docker socket, or checkout entry.' >&2
  exit 1
}
# No auth extension entry is executed. The converter child has OS network denial; Docker uses this one
# Unix socket, a private empty config, the pinned local image (--pull never), and --network none.
clean=(/usr/bin/env -i "HOME=$HOME" PATH=/usr/bin:/bin TMPDIR=/private/tmp LANG=C)
"${clean[@]}" "$NODE" "$ROOT/tools/pilot/prepare-goal-codetools.mjs" --verify
"${clean[@]}" "$NODE" "$ROOT/tools/release/qualify-code-tools-binding.mjs" --docker-rehearsal "$DOCKER" "unix://$HOME/.docker/run/docker.sock" >/dev/null
printf 'Offline check passed. Workflow entry checked: %s\nLive binding/Pi launch: blocked.\n' "$ROOT/src/extension.ts"
