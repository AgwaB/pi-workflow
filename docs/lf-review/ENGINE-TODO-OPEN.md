# Engine TODO — wrap-up and open items (2026-12-03)

Owner decision: after r5, fix only the three r5 regressions, review only the fix, and list any new finding here instead of another round.

- **Final HEAD:** `1a9b23a` (6th fix: `58bc852`, `1a9b23a`). Dev copy only; no main/O deployment.
- **Parent verification:**
  - `npm run test:build` exit 0.
  - Related tests: 527 / 520 pass / 0 fail / 7 skip.
  - Full unit suite (parent env, concurrency 2): 4766 / 4757 pass / 2 fail / 7 skip. The two failures are the known environment failures HX F2 and HZ (SDK symlink).
  - Sealed scorer `capture-check` on the completed a9r workspace, with this engine as reader: OK.
- **Review r6** (fix-scoped, ultrafast): CLEAR_WITH_NOTES, no spend-risk.
  - R5-01: resolved.
  - R5-03: resolved.
  - R5-02: partly resolved at r6; the remaining case is resolved post-merge.

## Resolved after merge (2026-12-04)

See [post-merge fixes](../integration/POSTMERGE-FIXES-20261204.md).

| id | class | resolution |
|---|---|---|
| R5-02 rest / R6-02 | minor halt-only | Verified named-run launch evidence distinguishes an independent saved Goal from a campaign launch despite unrelated damage. Exact shard IDs and legacy ownership still take priority. |
| R6-01 | minor halt-only | An observer-only refresh heartbeat no longer counts as supervision once its lease is released. A current watcher, real supervisor evidence, or a live task still prevents orphan settlement. |

Earlier rounds r1–r4 are resolved (r4 entry-point audit: 8 ordinary Goal entry points refuse campaign shards).
