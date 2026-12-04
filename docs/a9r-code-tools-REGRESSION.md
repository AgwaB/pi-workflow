# Code-tools v2 regression triage

The eight reported tests were selected by name from the same six unit entrypoints (`goal-hx-canonical-launch`, `goal-hz-pin-closure`, and the four public-runtime shards). Run each selection with Node v24.22.2, `--test-concurrency=2`, `TMPDIR=/private/tmp`, and an empty test home/agent directory. Baselines `9b8287e` and `03b1894` used separate `git archive` extracts under this repository, the existing dependency setup, and fresh `test:build` and `build` outputs. No stash, worktree, dependency relinking or pin-policy changes were used. SDK-model tests here use fixture transport, not a live provider.

| Reported case | `9b8287e` | `03b1894` | Current, selected | Interpretation |
|---|---|---|---|---|
| HX F2: pin identity covers runtime dependency closure | Fail | Fail | Fail | Environment; `@earendil-works/pi-ai` is rejected as a symlink before the intended closure-mutation check. |
| HZ: unresolvable non-SDK peer is refused | Fail | Fail | Fail | Same pre-existing symlink refusal, before the test installs its missing-peer scenario. |
| NONAUTHORITY three-level cold closure: `recursive-marker` | Pass | Pass | Pass | Parent failure not reproduced in selection. |
| NONAUTHORITY three-level cold closure: `recursive-purge-after-delete` | Pass | Pass | Pass | Parent failure not reproduced in selection. |
| SDK rubric: `human-acceptance multiple reject` | Pass | Pass | Pass | Parent failure not reproduced in selection. |
| SDK rubric: `native source-complete verifier profile exception duplicate generated history` | Pass | Pass | Pass | Parent failure not reproduced in selection. |
| Three-level completed grandchild omitted executable inventory | Pass | Pass | Pass | Parent failure not reproduced in selection. |
| Three-level mutant two-planner readiness barrier | Pass | Pass | Pass | Parent failure not reproduced in selection. The negative-control timer itself is expected. |

The pin-closure implementation and all eight test definitions are unchanged from `9b8287e`. The two symlink refusals are not a reason to weaken the pin policy or change this checkout's dependency link. For the other six, passing selected runs on both baselines and the current tree does not prove the precise cause of the parent failures.

The final full run (`node --test --test-concurrency=2 test/unit/*.test.mjs`, `TMPDIR=/private/tmp`) finished once: **4,243 passed, 376 failed, 10 skipped**, no cancellations. That invocation ran with `umask 077` to protect test diagnostics, unlike the selected comparisons (`022`). This changed modes of implicitly created fixtures (`0600` instead of `0644`) and confounds the full run. Both reported SDK rubric failures recurred immediately before consent with `Goal path mode is unsupported: a.txt`; the unchanged source-mode check requires `0644` or `0755`. Both pin tests failed again; the two cold-closure and two three-level cases passed. The wider failure set was not individually triaged. Use the ambient `umask 022` for a future full run while creating any diagnostic file privately in advance.
