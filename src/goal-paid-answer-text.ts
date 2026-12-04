import { createHash } from "node:crypto";

/** A9: the raw text of every known paid frame, kept so a sealed post-hoc scorer can grade it. Receipts
 * (goal-paid / goal-paid-unknown) stay text-free and reference this text only by size/hash. DATA only:
 * never authority, never a reservation, never read back into a request. */
export interface GoalPaidAnswerText {
  readonly schema: "goal-paid-answer-text-v1"; readonly operationId: string; readonly generation: number;
  readonly frame: number; readonly role: string; readonly trialId: string; readonly requestId: string;
  readonly stopReason: string | null; readonly textBytes: number; readonly textSha256: string; readonly text: string;
}
const paidAnswerTexts = new WeakMap<object, Map<number, readonly GoalPaidAnswerText[]>>();
/** Read side (engine): the answers the paid factory kept for a generation (empty when none). */
export function goalPaidAnswerTexts(factory: object, generation: number): readonly GoalPaidAnswerText[] {
  return paidAnswerTexts.get(factory)?.get(generation) ?? [];
}
/** Write side (paid native factory only): first record per generation wins, as for UNKNOWN evidence. */
export function recordGoalPaidAnswerTexts(factory: object, generation: number, value: readonly GoalPaidAnswerText[]): void {
  let byGeneration = paidAnswerTexts.get(factory);
  if (!byGeneration) paidAnswerTexts.set(factory, byGeneration = new Map());
  if (!byGeneration.has(generation)) byGeneration.set(generation, Object.freeze([...value]));
}
/** Pure: binds one frame's text to its exact size and hash. */
export function goalPaidAnswerTextOf(input: Readonly<{ operationId: string; generation: number; frame: number; role: string;
  trialId: string; requestId: string; stopReason: string | null; text: string }>): GoalPaidAnswerText {
  return Object.freeze({ schema: "goal-paid-answer-text-v1", operationId: input.operationId, generation: input.generation,
    frame: input.frame, role: input.role, trialId: input.trialId, requestId: input.requestId, stopReason: input.stopReason,
    textBytes: Buffer.byteLength(input.text, "utf8"), textSha256: createHash("sha256").update(input.text, "utf8").digest("hex"),
    text: input.text });
}
