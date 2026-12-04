# Code API reference

`@agwab/pi-subagent/api` is the only public code entry point (ESM). Everything below is exported from it; `src/*` paths are internal. Narrative guidance and examples live in [`usage.md`](./usage.md#code-api).

Shared reference shape (`RunStatusRef`): `{ runId, cwd?, runsDir?, attemptId? }`. When `cwd` is omitted, helpers resolve the run through the global locator index first and fall back to the current cwd for legacy records. `runsDir` must stay inside `cwd`. `taskId` is a deprecated alias for `attemptId`.

## Local inactive candidate: headless bootstrap v1

This checkout is an uninstalled source candidate, NOT the installed 0.7.2 API or a Goal/credential/launch approval. `supportsHeadlessBootstrapV1()` reports this candidate contract only. Callers must require the probe before using the new code-API-only `headlessBootstrap` field.

`HeadlessBootstrapV1` is `{schema:"pi-subagent-headless-bootstrap-v1", sessionMode:"memory-only", node:{path,sha256,bytes,mode}, root, entry, files:[{path,sha256,bytes,mode}]}`. Node/root are canonical absolute paths; entry and sorted unique file paths are relative, entry is `.mjs`, source records include the entry. Bounds are 4096 files/128MiB declared source bytes, with separately committed Node executable. Credentials, functions, environment/PATH injection and extra fields are forbidden. This is DATA, not an issuer, complete import graph or OS-atomic source guarantee.

Only an explicit single `backend:"headless"` call supports it. `sessionMode:"memory-only"` is required, not a default: a supplied session ID remains an ephemeral SDK session ID, never an instruction to enumerate/resume the host session store. Parallel/task-level/inline/tmux/auto/private-piCommand combinations refuse, never silently fall back to stock Pi. Absence preserves legacy argv and execution-plan bytes. Validation snapshots the descriptor; private original preparation retains the snapshot, async worker payload preserves it, and READY execution-plan hashing includes it. The ordinary runner prepends fixed Node+entry to the ORIGINAL Pi arguments and re-observes declared source before an owned launch. The original spawn/process-group/parser/journal/release/stop paths remain in place.

The bootstrap argv builder is shared in a metadata-only module so isolated tests need not load the engine journal/lock library. Before Node startup, bootstrap worker and child environments exclude ambient credentials, proxy/preload/`NODE_OPTIONS` variables; only fixed inert environment and original durable-binding/tool-budget fields pass to the child. The durable worker uses a fresh private HOME under its original attempt, retained as runtime evidence. Session metadata remains ephemeral and never invokes the default SDK session-store enumeration.

The SDK memory entry, authenticated parent auth bridge, actual engine lifecycle qualification and workflow activation are still separate work. No new `runSubagent`/proper-lockfile/SDK/backend execution is authorized by this document.

## Runs

| Export | Signature | Returns / notes |
|---|---|---|
| `runSubagent` | `(options: RunSubagentOptions) => Promise<ResultEnvelope \| ParallelRunResult>` | Same options as the tool (`agent`/`task` or `tasks`, `backend`, `sandbox`, `worktree`, `model`, `async`, `onComplete`, `durableLaunchBarrier`, …) plus an optional `signal: AbortSignal`. `noExtensions: true` disables ambient discovery but retains explicit `extensions`; omitted/`false` is additive and `extensions: []` still disables all child extensions. Sync runs resolve with the terminal `ResultEnvelope`; `async: true` resolves once the durable worker is launched. Invalid input rejects with `SubagentValidationError` (`failureKind: "validation"`). |
| `supportsExplicitExtensionIsolation` | `() => boolean` | Returns `true` in engines that honor explicit-only extension loading. Callers can fail closed before passing `noExtensions` to older engines that may ignore unknown fields. |
| `getSubagentStatus` | `(ref: RunStatusRef) => Promise<RunStatusSnapshot \| null>` | `null` when the run is unknown. Snapshot carries `status`, `failureKind`, `backend`, timings, `logs[]`, `resultPath`, `metadata` (usage, model, stream errors), `attempts[]`, `childSummary`, and `eventTail`. |
| `getSubagentLogs` | `(ref: RunStatusRef) => Promise<RunStatusSnapshot \| null>` | Same snapshot with log contents (stdout/stderr/output tails) attached. |
| `waitForSubagent` | `(options: RunStatusRef & { timeoutMs?, pollIntervalMs? }) => Promise<{ status: "completed" \| "timeout"; outcome: "terminal" \| "timeout"; snapshot }>` | `status: "completed"` means the wait reached *any* terminal run status; check `snapshot.status` for the run outcome. |
| `interruptSubagent` | `(options: RunStatusRef & { reason?, signal?: NodeJS.Signals, escalateAfterMs?, killAfterMs? }) => Promise<InterruptRunResult>` | Sends `SIGTERM` (default; graceful stop for a headless Pi child, which also terminates its tool subprocesses) to verified process targets, re-sends `SIGTERM` after `escalateAfterMs` (1 s) and `SIGKILL` after `killAfterMs` (3 s). `status` is `interrupt-requested`, `not-found`, `already-terminal`, or `unsupported` (no interruptable process metadata). Async runs record `failureKind: "user_cancelled"`. |
| `reconcileSubagentRun` | `(options: RunStatusRef & { staleAfterMs?, expectedAttemptId? }) => Promise<ReconcileSubagentRunResult>` | Re-reads durable artifacts and repairs local metadata without relaunching. `status`: `running`, `already-terminal`, `committed-result`, `marked-stale`, `marked-cancelled`, `superseded` (another attempt is active; nothing mutated), `cleanup-blocked` (with `cleanupBlocked.reason` and attempt ids), or `not-found`. |
| `recordSubagentChildEvent` | `(options: RunStatusRef & { event, childRunId, workflowRunId?, childTaskId?, status?, failureKind?, message?, usage? }) => Promise<RunEvent>` | Appends a `child.started/updated/completed/failed/cancelled` event to the parent run for orchestrators; feeds `childSummary` in status and the panel. |
| `pruneSubagentRuns` | `(options?: { cwd?, runsDir?, keep?, olderThanDays?, yes?, now? }) => Promise<PruneSubagentRunsSummary>` | Selects fully terminal runs beyond the newest `keep` (default 50) and, when set, older than `olderThanDays`. Dry run unless `yes: true`. Never deletes runs with a non-terminal run/attempt/task status or unreadable/malformed records; refuses a runs dir that resolves outside the physical cwd and never follows symlinked entries; re-validates each run under its run lock with an exact `updatedAt` generation check and renames it away before removal, holding the lock through locator cleanup, so concurrent mutations serialize with the deletion and are never partially deleted; removes the run's global locator only when it points at the same cwd/runs dir. Ordering and `olderThanDays` use the record's `updatedAt`. Summary: `status` (`dry-run`/`pruned`), `selected[]` with bytes, `deletedRunIds`, `deletedBytes`, `skippedActive`, `skippedUnreadable`, `deleteErrors`. |
| `formatPruneSubagentRunsSummary` | `(summary) => string` | Human-readable rendering used by `/subagent prune`. |
| `SubagentValidationError` | `class extends Error { failureKind: "validation"; backend? }` | Thrown by `runSubagent` for invalid input or fail-closed backend resolution. |

`ResultEnvelope.metadata.outputPartial: true` marks retained assistant text from a failed/cancelled run. It is unverified recovery output, not proof of task completion; inspect `status` and `failureKind` before consuming `output.log`. Code API results and status/wait snapshots remain artifact-backed and do not include the model tool's bounded `answerPreview`. See [partial output and previews](./usage.md#partial-output-and-answer-previews).

Headless context-overflow recovery shares the original process execution deadline rather than receiving a fresh timeout; timed-out/cancelled execution is not retried. Run timeouts, caller wait deadlines, and best-effort parent completion monitoring have [separate scopes](./usage.md#model-controls).

## Durable launch barrier (v2)

Use v2 when a caller must decide, after the worker is ready, whether to release or revoke exactly once. All descriptors are plain JSON objects safe to persist. Directories must be absolute, owner-only, and private to one attempt.

| Export | Signature | Notes |
|---|---|---|
| `createDurableLaunchBarrierV2` | `({ directory, subjectSha256, authorityBindingSha256?, challenge?, decisionNonce?, timeoutMs?, pollIntervalMs? }) => Promise<DurableLaunchBarrierV2Descriptor>` | Pass the descriptor as `durableLaunchBarrier` to `runSubagent({ async: true, … })`. |
| `waitForDurableLaunchBarrierV2Ready` | `(descriptor) => Promise<DurableLaunchBarrierV2Ready>` | Resolves when the worker has bound its immutable execution plan. |
| `resolveDurableLaunchBarrierV2Release` | `(descriptor, ready, releasePayloadSha256) => Promise<DurableLaunchBarrierV2Resolution>` | Competes with revocation for the single decision file; `outcome` is `released` or `revoked`. |
| `revokeDurableLaunchBarrierV2` | `(descriptor, { cancellationId, reasonSha256 }) => Promise<DurableLaunchBarrierV2Resolution>` | If release already won, returns `outcome: "released"` instead of rewriting history. |
| `waitForDurableLaunchBarrierV2Ack` | `(descriptor, decision) => Promise<DurableLaunchBarrierV2Ack>` | Worker acknowledgement of a release decision. |
| `readDurableLaunchBarrierV2State` | `(descriptor) => Promise<DurableLaunchBarrierV2State>` | Read-only view of ready/decision/ack files for recovery. |
| `assertDurableLaunchBarrierV2ExecutionAuthorized` | `(descriptor, ack) => Promise<DurableLaunchBarrierV2ReleaseDecision>` | Fails closed unless the persisted decision authorizes exactly this ack. |
| `durableLaunchBarrierDigest` | `(value: unknown) => string` | Canonical SHA-256 over JSON for subject/authority/release payload digests. |
| `isDurableLaunchBarrierError`, `isDurableLaunchBarrierRevokedError` | `(error: unknown) => boolean` | Type guards for `DurableLaunchBarrierError` / `DurableLaunchBarrierRevokedError`. |
| `DurableLaunchBarrierError`, `DurableLaunchBarrierRevokedError` | classes | Thrown on timeout, identity drift, malformed records, or revocation. |

## Durable launch barrier (v1, compatibility)

`createDurableLaunchBarrier`, `waitForDurableLaunchBarrierReady`, `releaseDurableLaunchBarrier`, `waitForDurableLaunchBarrierAck`. v1 has no shared release-or-revoke decision object; do not use it to claim that a concurrent cancellation can prevent release.

## Types

Exported for TypeScript consumers: `RunSubagentOptions`, `SubagentTaskInput`, `RunSubagentResult`, `GetSubagentStatusOptions`, `GetSubagentLogsOptions`, `WaitForSubagentOptions`, `InterruptSubagentOptions`, `ReconcileSubagentOptions`, `RecordSubagentChildEventOptions`, `RunStatusSnapshot`, `WaitForRunResult`, `InterruptRunResult`, `ReconcileSubagentRunResult`, `ParallelRunResult`, `ResultEnvelope`, `PruneSubagentRunsOptions`, `PruneSubagentRunsSummary`, `PruneSubagentRunCandidate`, and the `DurableLaunchBarrier*` descriptor/decision/state types.
