import { bool, digest, id, nullable, obj, one, parse, str } from "./goal-json.js";
import type { GoalExecutionPhase, GoalExecutionStatus } from "./goal-execution-session.js";

/** Secret-free Core observation DATA only. Core phase is NOT provider request or
 * usage evidence. Never infer send0, zero cost, refund or successful usage from
 * waiting/settled/UNKNOWN; a qualified original evidence port is still needed. */
export interface GoalPaidExecutionProgress {
  readonly operationId: string;
  readonly requestFingerprint: string;
  readonly phase: GoalExecutionPhase;
  readonly acknowledged: boolean;
  readonly snapshotHash: string | null;
  readonly requests: "not-observed";
  readonly usage: "not-observed";
}
// Old journals may still carry "waiting-approval"/"denied" (never written now).
const phase = one("requested", "capturing", "waiting-approval", "approved", "running", "settled", "denied", "revoked", "unknown");
const progressFields = { operationId: id, requestFingerprint: digest, phase, acknowledged: bool, snapshotHash: nullable(digest) };

/** Pure bounded projection, not a Core read port, capability or source proof.
 * Raw reasons are deliberately excluded: they can contain arbitrary error text. */
export function goalPaidExecutionProgress(value: unknown): GoalPaidExecutionProgress {
  const status = parse<GoalExecutionStatus>(value, obj({ ...progressFields, reason: nullable(str) }));
  return Object.freeze({ operationId: status.operationId, requestFingerprint: status.requestFingerprint,
    phase: status.phase, acknowledged: status.acknowledged, snapshotHash: status.snapshotHash,
    requests: "not-observed", usage: "not-observed" });
}
