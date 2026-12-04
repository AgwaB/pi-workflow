# Goal CI portability (2026-12-04)

Baseline: `7b8e6f3`, Actions run `47338735974`. Read the final failure report for Node 24 **and** the TAP records for Node 22.19.0. The short summary missed the Node 22.19.0 module-mock failure on both OSes and the watcher cancellation chain on macOS. The three macOS failures common to both Node versions were **path canonicality**, not time budgets.

The changes are test-only. They do not change sandbox admission, filesystem ownership checks, campaign policy, watcher timing, or the reference batch hard deadline.

## Failure mapping

Files are relative to `test/unit/`. For fixture-driven failures, each bullet is a failing test (or the complete set of values of one parameterized test).

### Linux: hard-coded fixture paths (38 failures, counting the two failing lifetime subtests)

All four fixtures passed `/private/tmp/...` to `mkdtemp`, which failed with `ENOENT` on Ubuntu before the assertions. They now use `join(tmpdir(), prefix)` and `realpath` of the new directory, retaining the physical-path requirement on both hosts. Default macOS `TMPDIR` can be under `/var/folders` (canonical `/private/var/folders`); with `TMPDIR` unset, `/tmp` resolves to `/private/tmp` as before. Socket-bearing fixtures keep short prefixes.

`goal-execution-controller.test.mjs` (`g-native-`):

- native coordinator uses real submission ACK, original capture and durable exactly-once result
- original driver grant is exact owner/operation/snapshot-bound, offline only, and retired after driver exit
- original stop revokes a pending driver grant without joining that driver continuation
- T03 owned retirement preserves every cleanup failure without joining a pending driver
- native lifetime does not grant offline authority
- native coordinator refuses a copied/different-owner capture before driver launch
- capture custody requires the exact original owner and coordinator epoch
- native paid operation releases only through the consent check; absence or refusal sends nothing, nothing is asked
- retirement joins journal/channel, not an arbitrary capture or driver promise
- UNKNOWN fences the original lifetime and cannot be replayed with another operation ID
- one original controller serializes queued jobs and reserves before yielding
- stop during original capture does not join it or let its late bytes launch
- collision fences before a reserved first operation can start
- queued original operation capacity is bounded before submission/capture
- asynchronous offline assertion is refused rather than treated as permission
- asynchronous paid consent check is refused rather than treated as permission
- original source drift after capture cannot release an offline driver
- F1 capture for operation A cannot authorize or launch operation B
- F2 late source uncertainty after paid release fences the lifetime before launch
- F2 stop during paid release revokes before launch and does not join the pending check
- thrown driver error stays UNKNOWN/no-replay but its sanitized cause reaches the host-work error

`goal-host-execution-inputs.test.mjs` (`goal-native-input-`):

- original host captures actual large W/R bytes and original reference mode after actor retires
- original host input capture refuses P-only/outside/duplicate/absent paths and wrong commitment
- host byte buffers are copies and cannot change original artifact or subsequent capture
- original host capture still rejects protected reference mode drift after actor retirement
- original host capture snapshots data without invoking array accessors

`goal-native-paid-runner.test.mjs` (`dr13-`):

- T13 one frozen NONSECRET cell traverses SAME bridge/controller/ledger/evidence twice, no replay
- T13 `<case>` fails closed without fallback/new-operation replay: `malformed`, `overflow`, `step`, `foreign`, `trial`, `tool`, `cap`, `usage`, `ack`

`goal-workflow-host-lifetime.test.mjs` (`g-life-`):

- T03 original owner drift retires one controller while paid-release/source continuations remain pending: `session`, `profile` (the parent failure reports both subtests)

### Linux: real command criterion admission

`prepareWorkflowGoalPolicy` refuses `command-exit-v1` on non-macOS before run consent or publication. For real campaign tests that require an **already admitted** shard, it is not possible to test its running/terminal state on Linux without bypassing the product admission policy. Skip only those integrations on non-darwin (`realCommandVerifierOnly`, with reason); a broken macOS sandbox remains a failure. Keep portable campaign tests (single consent on Cancel, run binding and budget, human shard rejection, exact prepublication ID veto, detached-run exclusion and pause copy/stop-fence checks). Where the original admission path can terminate cleanly on Linux, assert fail-closed instead of skipping. Recovery publication does not need to exercise a command criterion at all. In the JD and KI fixtures, clear the test-side race timers once the awaited action settles so a completed test does not leave 60- or 90-second timers in the event loop. Timeout bounds and assertions are unchanged.

| File | Failing test | Cause → fix |
| --- | --- | --- |
| `goal-draft.test.mjs` | a read-only protected file reaches human consent unchanged and cancellation starts no Goal | Command preflight rejects before consent. Assert rejection/no consent off macOS, retain consent/Cancel assertions on macOS, and verify bytes, file mode, saved protection and no run on both. |
| `goal-iz-campaign-real-start.test.mjs` | IZ-RT: the real start path (startWorkflowRunFromRequest + Goal policy host) gets the campaign yes for the exact submitted task | Campaign prompt succeeds but shard preflight rejects. Assert exactly one prompt and no fetch on both hosts; on non-darwin assert specific stop detail, no per-run consent and no shard publication; on macOS retain exact request hash and run ID checks. |
| `goal-iu-campaign-runtime.test.mjs` | R4-01/03/04: cancelled real campaign Goal rejects both resume commands, continue, recover and judge without changes | Real stopped-shard fixture cannot admit a command criterion → skip this test only off macOS. |
| same | R4-02: committed reset hands a thrown first schedule to the same admitted watcher | Same real admission prerequisite → skip only off macOS; see watcher fix below. |
| same | R4-01: legacy consent without run ID is found through journal and then through pre-publication claim | Same real admission prerequisite for creating the journal and proving independent scheduling → skip only off macOS. |
| same | R5-02: damaged unrelated campaigns do not veto a known ordinary launch or hide an exact shard ID | Same real admission prerequisite for ordinary and shard identities → skip only off macOS. |
| `goal-jb-campaign-host-wait.test.mjs` | JB-RT: the real campaign start+wait keeps the Goal host bound: run 1 reaches its own terminal state, no goal_host_resume_required | No per-run consent since command preflight fails → skip only off macOS. |
| same | R5-01: the real serial port bypasses extra running reads, retries outcome reads, and cancels the same ID | Preflight prevents the watcher and running record from being created → skip only off macOS. |
| same | R5-01: exhausted observations hold the unreadable Goal as an exact cancellation target | Same running-record prerequisite → skip only off macOS. |
| same | R5-03: a no-estimate campaign keeps a live watcher past one hour | Same watcher prerequisite → skip only off macOS. |
| same | R6-01: real-time observer refresh does not keep a no-estimate orphan alive | Same running-record prerequisite → skip only off macOS. |
| `goal-jd-campaign-detached.test.mjs` | JD-F1: the campaign command returns right after the consent while run 1 is in progress; status and pause act during the run | Real run never enters running after failed preflight → skip only off macOS. |
| same | JD-F1: Pi session shutdown while a run is in progress holds the campaign as paused (run kept for resume), never UNKNOWN | Same running-record prerequisite → skip only off macOS. |
| same | JD-TUI: a campaign run's completion notice never starts a session-model turn | No admitted run, hence no run-completion notice → skip only off macOS. |
| `goal-ki-campaign-pause-inflight.test.mjs` | KI-1: campaign pause (one run at a time) lets the Goal run in flight finish by itself; it is never stopped/paused | Real run never enters running after failed preflight → skip only off macOS; KI-2 and KI-3 remain portable. |
| `goal-workflow-recovery.test.mjs` | R3-02: crash after durable winner, reject dirty staging, then replay exactly that ID after fresh consent | Cut subprocess refused command preflight instead of exiting at the durable-winner boundary. Use a valid human criterion only for the receipt-free publication fixtures (these stop before scheduling), keeping the exact cut status and replay assertions on both OSes. |
| same | R3-04: ordinary Goal recovery resolves dotted source IDs by prefix and cannot reinitialize | Same preflight refusal before launch → same test-only human criterion; prefix resolution and duplicate veto still checked on both OSes. |

### macOS: physically canonical fixture roots

| File | Failing test | Cause → fix |
| --- | --- | --- |
| `goal-native-paid-factory.test.mjs` | original lifetime and fixture capture without a paid Core grant cannot open native driver | `Goal capture directory is not canonical physical owner storage`: Runner `TMPDIR` traverses `/var` alias; use `realpath` of the new root before constructing capture path. |
| `goal-reference-batch-budget.test.mjs` | reference batches yield acknowledged progress before the unchanged hard deadline | `Goal artifact root must be physically canonical`: same alias; use `realpath` before constructing workspace/artifact paths. Retain mocked monotonic clock, exact page count, ACK/coverage and continuation assertions. |
| same | reference batch budget does not hide an aborted sent operation as normal partial progress | Same canonical-root rejection before batch execution; same fix. Retain cancellation at the second page and historical `UNKNOWN` assertions. |

### Node 22.19.0-specific results

| File | Failing or cancelled test | Cause → fix |
| --- | --- | --- |
| `goal-initial-native-settlement-ack.test.mjs` / `helpers/goal-initial-settlement-ack-ssh.mjs` | initial settlement ACK: original ledger and authenticated callback regressions (both OSes) | Child import fails: mocked bootstrap module does not export `prepareInitialSdkBootstrap` with the newer `exports` option. Use `namedExports`, supported by 22.19 and Node 24 (deprecated on 24). Keeps ledger and real local Unix-socket SSH callbacks unchanged. The wrapper now also uses a canonical `tmpdir()` fixture instead of a `/private/tmp` branch. |
| `goal-iu-campaign-runtime.test.mjs` | R4-02: committed reset hands a thrown first schedule to the same admitted watcher (macOS) | `Promise resolution is still pending but the event loop has already resolved`: the only timer for retry is the engine's unref'ed watcher. Add a cleared, ref'ed 10-second test-side deadline for observing the existing retry. Still requires the same watcher/ID and exactly one eligible dispatch; does not change the production timer. |
| same | R4-04: campaign per-shard consent refuses a human criterion before publication; R4-01: exact new run-consent ID is a veto even before the runner can publish its Goal ID; R4-01: legacy consent without run ID is found through journal and then through pre-publication claim; R5-02: damaged unrelated campaigns do not veto a known ordinary launch or hide an exact shard ID | Cancelled behind the unresolved previous test, not four independently observed failures. Same R4-02 fix; the first two remain unconditionally portable. |

### Additional failure on the configured macOS lane (not in public CI)

In `goal-initial-native-ancestor-release.test.mjs`, all four `T06 child release/lineage JSON grants no initial auth` cases (`ancestor-held`, `ancestor-release-failed`, `foreign-root`, `both-released`) and `T06 actual supplier after controlled child release refuses before SDK import/auth` reached the real bootstrap materializer but failed with `Goal initial SDK source unavailable or changed`. The stack led to the materialized bootstrap file check (`safePath`), not to unavailable SDK assets: the lease fixture passed a temp directory through the macOS `/var` alias. Resolve `leaseFixture` with `realpath`; retain all real lease, SSH, and negative assertions. The other T06 tests did not need a change.

## Verification and remaining risks

Local macOS verification:

| Check | Result |
| --- | --- |
| Node 24.22.2: `check:scripts`, `check:release-workflow`, `check:public-surface`, `typecheck`, `build`, `test:build` | Passed. Non-build checks were also rerun after the T06 fixture fix. |
| Node 24.22.2: `npm run e2e` | Passed. |
| Full `node --test --test-concurrency=2 test/unit/*.test.mjs`, CT SDK configured | 4,863 passed, 0 failed or cancelled, 13 skipped. The final rerun used the same ignored SDK config through the supported explicit-path override. |
| Same full suite without CT SDK configuration | 4,744 passed, 0 failed or cancelled, 132 skipped. The default file was temporarily renamed with the override unset, then restored and verified present. |
| Seven changed path-fixture test files with `TMPDIR` unset and with an alternate `/tmp/x.*` directory | 66 passed, 0 failed in each run. |
| Node 22.23.4: settlement ACK, IU watcher, recovery, native factory and reference batch tests | 45 passed, 0 failed. |
| Targeted macOS campaign/draft regression and configured T06 rerun | 37 and 10 passed, respectively, 0 failed. |
| Focused non-darwin branches on macOS (test-only `process.platform` override) | 5 passed, 5 explicit platform skips, 0 failed. A broader synthetic run also showed three unrelated draft failures; those exact tests passed on both Ubuntu jobs in run `47338735974`. |

Ubuntu was not run locally; a platform-branch check on macOS is not a Linux kernel or filesystem test.

- `goal-execution-controller`, `goal-native-paid-runner`, `goal-workflow-host-lifetime`, `goal-reference-batch-budget`, `goal-initial-native-settlement-ack`: use real Unix-domain sockets and filesystem modes. The Ubuntu default `/tmp` makes the socket paths shorter than the tested macOS paths; exceptionally long or unsuitable `TMPDIR` (socket limits, ownership, unsupported filesystem) remains outside this fix.
- `goal-jb-campaign-host-wait`, `goal-jd-campaign-detached`, `goal-ki-campaign-pause-inflight`: remaining macOS end-to-end cases include watcher and UI timing. Those with an admitted real command-verifier run are intentionally not exercised on Ubuntu; portable campaign orchestration coverage remains in `goal-iu-campaign-runtime` and other campaign tests.
- `goal-initial-native-settlement-ack`: exact CI Node 22.19.0 unavailable locally; the test-module-mock API is experimental. Node 24 emits a deprecation warning but still accepts `namedExports`; future versions may require changing the mock API once 22.19 is retired.
- `goal-code-tools-live.test.mjs`: the offline 07h child still has a `/private/tmp` `TMPDIR` fallback if the variable is absent. It passed both Ubuntu jobs in the baseline; if the child starts relying on that directory for IO, it will need a host-derived fallback.
- CT SDK-local fixtures cannot be verified by the public CI lane without the ignored owner-local configuration; absence should skip only those fixtures that explicitly depend on it.
