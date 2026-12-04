/**
 * Provider-agnostic Goal request ceiling: shared constants and the harness
 * budget note. The enforced ceiling is the parent Goal request ledger
 * (registerGoalRequestBudget in workflow-goal-workspace-tools.ts); the former
 * in-process ledger/fetch/stream wrappers had no production caller and were removed.
 *
 * The model decides how many requests it makes; the harness only (1) counts
 * every physical HTTP send (adapter-internal resends count once each), (2)
 * refuses to send once the ceiling is reached, (3) tells the model its ceiling
 * and usage through a separate harness message, and (4) records per-cell
 * request counts and tokens. Ambiguous sends are consumed/UNKNOWN; the harness
 * never retries. Counter discipline: lock -> reread -> count -> compare ->
 * append (GJC ultragoal ledger pattern).
 */
import { createHash } from "node:crypto";

export const GOAL_REQUEST_BUDGET_NOTE_TEMPLATE =
  "[Harness request budget] This run has a ceiling of {ceiling} model requests. " +
  "So far you have used {used} of {ceiling} ({remaining} remaining). " +
  "Every HTTP send counts, including provider retries. You decide how many to use; " +
  "once the ceiling is reached no further requests are sent.";
export const GOAL_REQUEST_BUDGET_NOTE_TEMPLATE_HASH =
  createHash("sha256").update(GOAL_REQUEST_BUDGET_NOTE_TEMPLATE, "utf8").digest("hex");

/** pi-ai adapters whose HTTP send goes through an injectable `options.fetch`
 * (verified in pi-ai dist: openai-*, anthropic-messages, google-generative-ai,
 * mistral-conversations). Adapters that bypass fetch (options.client, WebSocket)
 * cannot be counted and stay refused. */
export const GOAL_CEILING_FETCH_APIS: readonly string[] = Object.freeze(["openai-responses", "openai-completions",
  "openai-codex-responses", "anthropic-messages", "google-generative-ai", "mistral-conversations"]);
export const GOAL_CEILING_PROVIDERS: readonly string[] = Object.freeze(["openai", "openai-codex", "anthropic", "google", "mistral"]);
export function isGoalCeilingCountableModel(model: string | undefined): boolean {
  const match = typeof model === "string" ? /^([a-z0-9][a-z0-9-]*)\/(\S+)$/.exec(model) : null;
  return !!match && GOAL_CEILING_PROVIDERS.includes(match[1]!);
}

export function goalRequestBudgetNote(input: { ceiling: number; used: number }): string {
  const { ceiling, used } = input;
  if (!Number.isSafeInteger(ceiling) || ceiling < 0 || !Number.isSafeInteger(used) || used < 0)
    throw new Error("Invalid Goal request budget note values");
  const values: Record<string, number> = { ceiling, used, remaining: Math.max(0, ceiling - used) };
  return GOAL_REQUEST_BUDGET_NOTE_TEMPLATE.replace(/\{(ceiling|used|remaining)\}/g, (_m, key: string) => String(values[key]));
}

interface NoteContext { systemPrompt?: string; messages: readonly unknown[]; [key: string]: unknown }
/** New context with the note appended as a separate message; task bytes and the caller object are untouched. */
export function withGoalRequestBudgetNote<T extends NoteContext>(context: T, note: string): T {
  return { ...context, messages: [...context.messages,
    { role: "user", content: [{ type: "text", text: note }], timestamp: Date.now() }] };
}
