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
  - R5-02: partly resolved.

## Open (listed only, not fixed)

| id | class | summary |
|---|---|---|
| R5-02 rest / R6-02 | minor halt-only | An independent Goal started with `/workflow goal run <saved definition>` can still be refused in-place resume because of one unrelated damaged campaign record (its launch hash is not the fixed `/workflow goal` hash). |
| R6-01 | minor halt-only | In a campaign without a cost estimate, the observer's own `refreshRun` heartbeat can count as live supervision, so a real orphan may wait indefinitely. The user cancel path remains. |

Earlier rounds r1–r4 are resolved (r4 entry-point audit: 8 ordinary Goal entry points refuse campaign shards).
