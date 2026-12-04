// Public SDK catalog snapshot: @earendil-works/pi-ai/dist/providers/data/anthropic.json,
// anthropic-messages chat entries. USD per 1M tokens, not subscription prices.
export const MAIN_CATALOG = Object.freeze({
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125,
    tiers: [{ inputTokensAbove: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }] },
});
// Aggregated from smoke run 1 (M0) and run 2 (S0), $paid lane records. Partition turns by
// input+cacheRead+cacheWrite >100k, not by total over the run. No model content is copied.
export const SMOKE_USAGE = Object.freeze({
  M0: [{ calls: 33, input: 78, output: 21696, cacheRead: 352722, cacheWrite: 175746 },
    { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }],
  S0: [{ calls: 19, input: 40, output: 12046, cacheRead: 797428, cacheWrite: 93423 },
    { calls: 12, input: 26, output: 16750, cacheRead: 1337911, cacheWrite: 180602 }],
});
const fields = ['input', 'output', 'cacheRead', 'cacheWrite'];
export const round = n => Math.round(n * 1e6) / 1e6;
export function mainBoundRates(model) {
  const base = MAIN_CATALOG[model], prices = [base, ...(base.tiers ?? [])];
  return { inputNanoUsd: Math.round(Math.max(...prices.flatMap(r => [2 * r.input, r.cacheRead, r.cacheWrite])) * 1000),
    outputNanoUsd: Math.round(Math.max(...prices.map(r => r.output)) * 1000) };
}
export function mainSolverScenarioUsd(structure, model) {
  const base = MAIN_CATALOG[model];
  return SMOKE_USAGE[structure].reduce((total, row, i) => {
    const rates = i ? base.tiers?.[0] ?? base : base;
    return total + fields.reduce((n, k) => n + row[k] * rates[k], 0) / 1e6;
  }, 0);
}
export function mainCostEstimate(table, limits, orchestration, priceForShard) {
  const perShard = table.shards.map(shard => {
    const { structure, maxModelTurns: turns, index } = shard;
    const model = table.profiles.find(p => p.id === shard.profileId).model;
    const solver = mainSolverScenarioUsd(structure, model);
    const price = priceForShard(shard);
    return { index, model, structure, turns, solverScenarioUsd: round(solver), expectedLowUsd: round(solver + 0.56),
      expectedHighUsd: round(solver + 0.75), goalWorkWorstUsd: price.goalWorkWorstMicros / 1e6, worstUsd: price.runWorstMicros / 1e6 };
  });
  const sum = field => round(perShard.reduce((n, row) => n + row[field], 0));
  return { schema: 'code-tools-main-cost-v1', runs: perShard.length, billableRequestsSent: 0, currency: 'USD', notInvoice: true,
    perShard, expected: { basis: 'Scenario: Sonnet high smoke observed tokens by structure and per-turn input tier, repriced at each model’s SDK catalog rates, plus observed Goal work $0.56–$0.75 per run. Same token/cache usage assumed, not predicted. Owner planning range $30–$50.',
      lowUsd: sum('expectedLowUsd'), totalUsd: sum('expectedHighUsd'), ownerPlanningRangeUsd: [30, 50], goalWorkObservedUsdPerRun: [0.56, 0.75], smokeUsage: SMOKE_USAGE },
    worst: { basis: `Model turn cap × (${limits.maxContextTokens} input and ${limits.maxOutputTokens} output tokens). Worst catalog tier at max(2 × input price, cache write, cache read) and max output price; Goal portion uses unused Root slots × 3 × past $${orchestration.measuredUsdPerRequest}/request as a conservative scenario. Not a physical-retry or payment cap.`,
      perRunUsd: Math.max(...perShard.map(row => row.worstUsd)), totalUsd: sum('worstUsd') }, recommendedStopLineUsd: 60,
    time: { smokeObservedMinutes: [21.0, 23.2], perRunDriverDeadlineMinutes: 60, perRunCampaignWatchdogMinutes: 75 } };
}
