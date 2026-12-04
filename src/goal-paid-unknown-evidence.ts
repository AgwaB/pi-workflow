import { goalExtensionWireFrameUnbilled } from "./goal-execution-extension-wire.js";

/** JV-C1: secret-free evidence of a paid operation that ended UNKNOWN (per-frame disposition, wire reason, transport
 * facts, completed-frame usage; the failed frame index). Never content. Kept per factory (the factory shape stays closed)
 * and persisted by the engine before the task settles (engine.ts persistWorkflowGoalPaidUnknownEvidence). */
export interface GoalPaidUnknownEvidence {
  readonly schema: "goal-paid-unknown-evidence-v1"; readonly operationId: string; readonly generation: number;
  readonly failedFrame: number | null; readonly cause: string | null; readonly stop: unknown; readonly progress: unknown;
  readonly frames: readonly unknown[];
  /** JV-C2: every non-known frame is provably unbilled (goalExtensionWireFrameUnbilled) and at least one frame failed. */
  readonly failedFramesUnbilled: boolean;
}
const paidUnknownEvidence = new WeakMap<object, Map<number, GoalPaidUnknownEvidence>>();
/** Read side (engine): the evidence the paid factory kept for a generation, or null. DATA only, never authority. */
export function goalPaidUnknownEvidence(factory: object, generation: number): GoalPaidUnknownEvidence | null {
  return paidUnknownEvidence.get(factory)?.get(generation) ?? null;
}
/** Write side (paid native factory only): first evidence per generation wins. */
export function recordGoalPaidUnknownEvidence(factory: object, value: GoalPaidUnknownEvidence): void {
  let byGeneration = paidUnknownEvidence.get(factory);
  if (!byGeneration) paidUnknownEvidence.set(factory, byGeneration = new Map());
  if (!byGeneration.has(value.generation)) byGeneration.set(value.generation, value);
}
/** JV-C1: builds the evidence from the frame loop result (or a driver exception after the loop started). Pure. */
export function goalPaidUnknownEvidenceOf(operationId: string, generation: number,
  frames: Readonly<{ records?: readonly unknown[]; stop?: unknown; progress?: unknown }> | null, cause: string | null): GoalPaidUnknownEvidence {
  const records = (frames?.records ?? []).map(value => {
    const r = value as { index?: unknown; role?: unknown; disposition?: unknown; finalBytes?: unknown; receipt?: unknown; outcome?: unknown };
    const o = r.outcome as { stopReason?: unknown; usage?: unknown } | undefined;
    return Object.freeze({ index: r.index, role: r.role, disposition: r.disposition, finalBytes: r.finalBytes,
      stopReason: o?.stopReason ?? null, usage: r.disposition === "known" ? o?.usage ?? null : null,
      wire: r.receipt && typeof r.receipt === "object" ? r.receipt : null,
      unbilled: r.disposition !== "known" && goalExtensionWireFrameUnbilled(r.receipt) });
  });
  const failed = records.filter(r => r.disposition !== "known");
  const stop = frames?.stop as { frame?: unknown } | undefined;
  return Object.freeze({ schema: "goal-paid-unknown-evidence-v1", operationId, generation,
    failedFrame: typeof stop?.frame === "number" ? stop.frame : (failed.at(-1)?.index as number | undefined) ?? null,
    cause, stop: frames?.stop ?? null, progress: frames?.progress ?? null, frames: Object.freeze(records),
    failedFramesUnbilled: failed.length > 0 && failed.every(r => r.unbilled) });
}
