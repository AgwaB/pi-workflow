/**
 * IH: one true per-request cost upper bound, shared by the consent line and the paid lane check.
 *
 * Per request, in list-price $ per million tokens (micros per token):
 * - input: every prompt byte may be one token (tokens <= UTF-8 bytes), plus a fixed allowance for the
 *   provider's own framing (system/identity block a provider extension prepends outside the prompt bound);
 *   each input token is priced at the most expensive way the provider may bill it: base input, cache
 *   write (catalogue value) or a one-hour cache write (2x input, not in catalogues), over every tier;
 * - output: maxTokens (thinking is inside maxTokens on the qualified wires) at the highest output tier.
 * Unknown or malformed prices fail closed (undefined): paid requests are then refused.
 */
export const GOAL_PROVIDER_FRAMING_TOKEN_ALLOWANCE = 8192;
/** One-hour prompt-cache writes are billed at up to 2x the base input price. */
export const GOAL_LONG_CACHE_WRITE_FACTOR = 2;

type Price = Record<string, unknown> | undefined;

export interface GoalTokenPriceBound { readonly input: number; readonly output: number }

/** Highest $/MTok an input or output token may cost, over the base price, cache writes and every tier. */
export function goalTokenPriceBound(cost: unknown): GoalTokenPriceBound | undefined {
  if (typeof cost !== "object" || cost === null || Array.isArray(cost)) return undefined;
  const base = cost as Record<string, unknown>;
  if (base.tiers !== undefined && !Array.isArray(base.tiers)) return undefined;
  const levels: Price[] = [base, ...((base.tiers as unknown[] | undefined) ?? []).map(t =>
    typeof t === "object" && t !== null && !Array.isArray(t) ? t as Record<string, unknown> : { input: Number.NaN })];
  const values = (key: string, required: boolean): number[] | undefined => {
    const out: number[] = [];
    for (const [index, level] of levels.entries()) {
      const value = level?.[key];
      if (value === undefined) { if (required && index === 0) return undefined; continue; }
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
      out.push(value);
    }
    return out;
  };
  const input = values("input", true), output = values("output", true), write = values("cacheWrite", false), read = values("cacheRead", false);
  if (!input || !output || !write || !read || !input.length || !output.length) return undefined;
  const inputBound = Math.max(...input.map(v => v * GOAL_LONG_CACHE_WRITE_FACTOR), ...write, ...read);
  const outputBound = Math.max(...output);
  return inputBound > 0 && outputBound > 0 ? Object.freeze({ input: inputBound, output: outputBound }) : undefined;
}

/** Upper bound (micros, fractional) of one request; undefined when unknown. */
export function goalRequestCostBoundMicros(cost: unknown, maxPromptBytes: number, maxOutputTokens: number): number | undefined {
  const price = goalTokenPriceBound(cost);
  if (!price || !Number.isSafeInteger(maxPromptBytes) || maxPromptBytes < 1 || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1)
    return undefined;
  return (maxPromptBytes + GOAL_PROVIDER_FRAMING_TOKEN_ALLOWANCE) * price.input + maxOutputTokens * price.output;
}
