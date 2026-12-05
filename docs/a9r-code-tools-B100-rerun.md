# 07h B100 rerun (`code-main-07h-b100-02`) — parent procedure

**Pending until the owner confirms the cost.** Generating the workspace does not allow any model call.

## Why

In `code-main-07h-b100-01`, three S0 trials ended as `format-failure` with cause `context-cap`: shard 4 (Opus 5.5 high, 100 turns), shard 5 (Sonnet 5.5 high, 66 turns) and shard 8 (Sonnet 5.5 high, 63 turns).

The pre-dispatch guard counted the whole wire as 1 byte = 1 token, plus the 16 KiB framing reserve, against 936,000 input tokens. The provider had reported only 271k–283k prompt tokens (input + cacheRead + cacheWrite) for the last request of each run. So the stops came from our guard, not from the model window.

No other b100-01 trial reached the guard, so the fixed guard would not have changed them. The owner approved fixing the guard and re-measuring only these three trials. The b100-01 results stay as recorded; reports show both the original and the result with the reruns substituted.

> **Update after the run (review r1 BLOCKED):** `usage-delta-v1`, described below, is retired. New campaigns and live runs refuse it. Its successor `usage-delta-v2` checks a byte/usage estimate for each rebuilt provider body in the lane hook, and is kept for tests only. Review r2 found that this is still not a verified provider-token count, so paid campaigns refuse both estimators and use the default whole-body guard. See `docs/integration/B100-RERUN-20261205.md`. This kit was consumed with v1 and still verifies.

## Guard change (plan-bound, opt-in)

- New B100-only limit `contextEstimate: 'usage-delta-v1'`. When it is absent, every existing plan keeps its bytes, hash and behaviour (b100-01 still verifies as `ab2d0f2e…`).
- For each role, the first request uses the old figure. After a known reply, the figure checked before the next request is:

  `min(byte figure, provider input+cacheRead+cacheWrite+output of the previous request + bytes added since (1 byte = 1 token) + 32,768)`.

- The frame passes this figure to the live lane, and the payload hook checks the same figure. Without that, a valid request would fail the hook and surface as UNKNOWN; a test shows this would happen at request 67.
- Unchanged:
  - the 16 MiB byte cap and the framing reserve on bytes
  - the 936k/64k limits
  - the worst-case per-turn reservation
  - the post-reply real-overflow check
- The consent screen names the guard for plans that opt in.

## Table

| Item | Value |
|---|---|
| Workspace | `~/goal-code-main-b100-02` (create-only) |
| Shards | 3 serial S0 trials: `opus55-high`, `sonnet55-high`, `sonnet55-high-2`. Distinct profile ids give exactly one shard per replaced trial; model and effort are the same as b100-01. |
| Limits | Same as b100-01 plus `contextEstimate`: 100 slots, 101 turns, Root 150 / headroom 16, job 240 min, watchdog 255 min, 16 MiB, 936k/64k, evidence 2 GiB |
| Inputs | Byte-identical `07h/` packet, schema, manifest and 90 candidate files. Same qualification pins, image, sandbox and scorer. |
| Stop line | $40 (campaign refuses more) |
| Table / shard list | `9bfd7de9…36195` / `cea2d9e3…fce92` |

## Cost (scenario, not a quote or payment cap)

Each rerun extends the observed b100-01 trajectory of the run it replaces. The numbers come from `tools/release/fixtures/code-main-07h-b100-rerun-usage.json`: observed per-turn usage, then a least-squares context growth per turn up to 101 turns. Goal work uses the b100-01 range of $0.36–1.46 per run.

| Shard | Replaces | Observed (turns, context at stop) | Growth/turn | Stop near old point | Full 101 turns |
|---|---|---|---|---|---|
| opus55-high | b100-01 #4 | 100, 271,557 | 2,810 | $5.22–6.32 | $5.22–6.32 |
| sonnet55-high | #5 | 66, 280,650 | 4,675 | $3.69–4.79 | $6.98–8.08 (≈467k at the last turn) |
| sonnet55-high-2 | #8 | 63, 283,068 | 4,782 | $3.76–4.87 | $7.52–8.62 (≈496k) |
| **Total** | | | | **$12.67–15.97** | **$19.72–23.03** |

- Expected range: **$12.67–23.03**. Estimated serial time 2.0–2.6 h, with a watchdog bound of 12.75 h.
- The worst scenario is $1,813.10 ($899.56 for the largest shard). It assumes every turn uses 936k input and 64k output at bound rates. It is not a billing cap.

## Parent steps

1. `npm run test:build`, then `node tools/release/prepare-goal-codetools.mjs --create "$HOME/goal-code-main-b100-02"`. Done; the workspace exists, so do not create it again.
2. After the owner confirms the cost and the stop line:

   ```sh
   WS="$HOME/goal-code-main-b100-02"; T=$(mktemp -d)
   node tools/release/prepare-goal-codetools.mjs --approval-candidate "$WS" 'owner YYYY-MM-DD (decision and stop line)' > "$T/a.json" &&
     install -m 0644 "$T/a.json" docs/approvals/code-main-07h-b100-02.json
   ```

   Commit only that file and record its SHA-256.
3. `bash tools/release/goal-pi-codetools.sh --check "$WS"`. All three stages must pass (pending stops at 1/3 with `GOAL_CODE_TOOLS_APPROVAL_REQUIRED`).
4. `bash tools/release/goal-pi-codetools.sh "$WS"`, then `/workflow goal campaign SHARD-PLAN.json --stop-line 40`. Compare the screen with the table SHA, shard list SHA, stop line and approval SHA, then press Run.
5. Score: `node tools/release/score-code-tools-07h.mjs --campaign "$WS" <campaign-id>`, then `--review-export` / `--rescore-run` as for b100-01.
