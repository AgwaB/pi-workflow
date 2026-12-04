# Main-prep review r3 (aae5740→bad05f1) — parent disposition (2026-12-03)

Verdict BLOCKED (ultrafast sol high, read-only, 113 tool calls, $0.124). Resolved: S2, S3. Partly resolved: S1, S5.

Parent verification: build 0, related 262/262, `--check ~/goal-code-smoke-01` exit 0 (4 shards, W/R observation, Docker rehearsal).

## Smoke run (owner-approved: 4 trials, expected $5–15)

| id | class | disposition for the 4-trial smoke |
|---|---|---|
| S1 rest | integrity (major) | Not a spend path: model, effort and turn caps come from the consented definition and are not bypassed. The gap is that the approval hash does not bind the native plan/oracle path actually used. Mitigations: the kit files are not touched, and the Goal objective is zero writes. **After each run the parent compares the captured W inputs with the SHARD-PLAN pins**; a mismatch invalidates that run. **Must be fixed before the main measurement.** |
| S5 rest | integrity (moderate) | Rare paths (consent-record read failure right after ID handoff; cancel of a paused detached run). No cancel is planned. Open before main. |
| CANCEL-DRIFT | spend-risk (moderate) | Needs a plan file to change or vanish during the run. The parent does not modify the workspace. Open before main. |
| CTX | halt-only | This is what the smoke tests. A context-cap stop ends that trial without retry. |
| COST | spend-risk (estimate) | **Stop line set to $15** (the owner's expected upper range), so no next shard starts once settled cost reaches it. A running shard is bounded by its own caps. |
| CONSENT | display-only | The parent reads the real dialog before Run. |

## Before the main measurement

Fix S1 (bind the approved path and digest of native plan, oracle and verifier inputs; recheck them at native release and in the verifier), S5 rest, CANCEL-DRIFT and the consent wording.
