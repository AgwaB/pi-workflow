# Pilot gate review r1 — parent disposition (2026-12-02)

Reviewer verdict BLOCKED (ultrafast sol high, read-only, 117 tool calls, $0.125). Parent judgment for the user-approved scope only (one qualification + the 07h Sonnet-5.5-high / S0 / 2 trials / B30 pilot, run by the parent with the exact approved table):

| id | class | parent disposition for this pilot |
|---|---|---|
| S1 gate not bound to the approved table | spend-risk (policy) | Not reachable in this pilot: the parent submits only `SHARD-PLAN.json` (table sha ae43c591…) and reads the real consent screen. Must be closed before any other table/main run. |
| S2 cancel while a shard is `starting` | spend-risk (race) | Only on cancel. Operational rule: do not cancel during start; if a stop is needed, stop the Goal run by id. Open item. |
| S3 Docker cleanup unconfirmed does not stop the campaign | spend-risk (local) | Run 2 is approved anyway. Mitigation: parent checks run 1 cleanup/cost before letting run 2 start (campaign pause after run 1 starts). Open item. |
| S4 401 rotation / relay fallback inside one stream call | spend-risk (counting) | Same accepted v1 criterion as a9r (stream-call ceiling + sentCount diagnostics; a9r sentCount 1–11 per request). Not a new risk class. |
| S5 UNKNOWN/blocked settlement not always the sealed worst | accounting | Any UNKNOWN still blocks the next shard. Parent will report billed/observed cost separately. Open item. |
| S6 signed thinking may grow the real payload beyond the byte check | spend-risk (estimate) | Bounded by the provider context window; expected scale unchanged. Open item. |
| H1–H3 | halt-only | Pilot purpose is to observe these; failures seal as format-failure/UNKNOWN without retry. Scorer image is id-checked at preflight (original 07h scorer unchanged by rule). |
| D1 preview ≠ real dialog | display-only | Parent reads the real dialog before Run. |

Parent-verified before launch: build 0; qualification+live tests 15/15 (after parent fix 6d1b6d4 of its own 47f0284 regression); launcher `--check` exit 0; offline rescore of c07hc1-B30-sonnet-xhigh-r1 matches parent-review-3 (25 metrics, credited, 194 docker runs, primary 0.25; compared in-code against SCORES.json).

## Delta review r2 (191e2e4→30e0759, ultrafast, 64 tool calls, $0.09) — BLOCKED

- The reviewer found that the multiple-onPayload change adds no new resend or double-billing path.
- D1 (major, spend-risk / approval unit): tables 04 and 05 each started one paid trial: table 04 stopped UNKNOWN after turn 0, and table 05 ended format-failure after 31 turns. Running table 06 would exceed the owner's "2 trials" unit. Parent disposition: **do not start table 06 without the owner's explicit OK**; ask.
- D2 (moderate, integrity): the auto-confirm did not compare the executable bit with the sealed manifest. Fixed: the same 0555/0444 rule as the capture check, plus a test.
- D3 (moderate, halt-only): the table 05 run 1 custody (old context-format sha) cannot be re-read by the current codec. It has no final answer (format-failure), so it is not scored. Recorded and left as is; no re-seal.
