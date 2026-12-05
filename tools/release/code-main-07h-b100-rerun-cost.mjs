import { readFileSync } from 'node:fs';
import { MAIN_CATALOG, round } from './code-main-07h-cost.mjs';

// Numeric-only snapshot of the three B100 S0 runs that the old byte guard stopped (shards 4, 5, 8), plus the B100 Goal-work range.
const observed = JSON.parse(readFileSync(new URL('./fixtures/code-main-07h-b100-rerun-usage.json', import.meta.url), 'utf8'));
const sum = (xs, fn) => xs.reduce((n, x) => n + fn(x), 0);

function turnUsd(model, [input, cacheRead, cacheWrite, output]) {
  const rates = MAIN_CATALOG[model], tier = rates.tiers?.find(t => input + cacheRead + cacheWrite > t.inputTokensAbove), p = tier ?? rates;
  return (input * p.input + cacheRead * p.cacheRead + cacheWrite * p.cacheWrite + output * p.output) / 1e6;
}

/** sourceFor(shard) -> the b100-01 shard index whose observed trajectory is extended (4, 5 or 8). */
export function b100RerunCostEstimate(table, limits, orchestration, priceForShard, sourceFor, { stopLineUsd, driverMinutes, watchdogMinutes }) {
  const goalUsd = [observed.goalMicros.min / 1e6, observed.goalMicros.max / 1e6];
  const perShard = table.shards.map(shard => {
    const model = table.profiles.find(p => p.id === shard.profileId).model, src = observed.runs.find(r => r.b100Shard === sourceFor(shard));
    if (!src || src.model !== model || src.structure !== shard.structure || shard.structure !== 'S0') throw new Error('B100 rerun source drift');
    const rows = src.turns, n = rows.length, ctx = rows.map(([i, r, w]) => i + r + w);
    // Least-squares context growth per turn over the observed trajectory; fresh input/write and output are observed means.
    const meanT = (n - 1) / 2, meanC = sum(ctx, c => c) / n;
    const slope = ctx.reduce((s, c, t) => s + (t - meanT) * (c - meanC), 0) / ctx.reduce((s, _c, t) => s + (t - meanT) ** 2, 0);
    const intercept = meanC - slope * meanT;
    const fresh = sum(rows, ([i, , w]) => i + w) / n, output = Math.min(limits.maxOutputTokens, sum(rows, r => r[3]) / n);
    const projected = t => { const c = Math.min(limits.maxContextTokens, intercept + slope * t); return [0, Math.max(0, c - fresh), fresh, output]; };
    const observedUsd = sum(rows, r => turnUsd(model, r));
    const finalUsd = turnUsd(model, projected(n)); // one terminal answer turn where the old guard stopped
    let fullUsd = observedUsd;
    for (let t = n; t < shard.maxModelTurns; t++) fullUsd += turnUsd(model, projected(t));
    const minutesPerTurn = src.minutes / n, price = priceForShard(shard);
    return { index: shard.index, profileId: shard.profileId, model, structure: shard.structure, b100Shard: src.b100Shard, observedTurns: n,
      observedContextTokensAtStop: ctx.at(-1), fittedContextGrowthPerTurn: round(slope),
      stopNearOldPoint: { modelTurns: n + 1, solverUsd: round(observedUsd + finalUsd), lowUsd: round(observedUsd + finalUsd + goalUsd[0]),
        highUsd: round(observedUsd + finalUsd + goalUsd[1]), minutes: round((n + 1) * minutesPerTurn) },
      fullUse: { modelTurns: shard.maxModelTurns, solverUsd: round(fullUsd), lowUsd: round(fullUsd + goalUsd[0]), highUsd: round(fullUsd + goalUsd[1]),
        contextTokensAtLastTurn: Math.round(Math.min(limits.maxContextTokens, intercept + slope * (shard.maxModelTurns - 1))),
        minutes: round(shard.maxModelTurns * minutesPerTurn) },
      goalWorkWorstUsd: price.goalWorkWorstMicros / 1e6, worstUsd: price.runWorstMicros / 1e6 };
  });
  const total = k => ({ lowUsd: round(sum(perShard, r => r[k].lowUsd)), highUsd: round(sum(perShard, r => r[k].highUsd)),
    solverUsd: round(sum(perShard, r => r[k].solverUsd)), turns: sum(perShard, r => r[k].modelTurns), serialHours: round(sum(perShard, r => r[k].minutes) / 60) });
  const stopNear = total('stopNearOldPoint'), full = total('fullUse');
  return { schema: 'code-tools-main-b100-rerun-cost-v1', runs: perShard.length, billableRequestsSent: 0, currency: 'USD', notInvoice: true,
    perShard, source: observed.source, expected: {
      basis: `Each rerun extends the observed B100 trajectory of the run it replaces: observed per-turn usage at SDK catalog prices, then a least-squares context growth per turn (cache read), observed mean fresh input/write and output, up to the compiler turn cap. B100 Goal work $${goalUsd[0].toFixed(2)}–$${goalUsd[1].toFixed(2)}/run. Not a quote or payment cap.`,
      lowUsd: stopNear.lowUsd, totalUsd: full.highUsd, stopNearOldPoint: stopNear, fullUse: full, goalWorkObservedUsdPerRun: goalUsd },
    worst: { basis: `Compiler turn cap × (${limits.maxContextTokens} input and ${limits.maxOutputTokens} output tokens) at the bound rates; Goal work uses unused Root slots × 3 × historical $${orchestration.measuredUsdPerRequest}/request. Physical retries are not counted.`,
      perRunUsd: Math.max(...perShard.map(r => r.worstUsd)), totalUsd: round(sum(perShard, r => r.worstUsd)) },
    recommendedStopLineUsd: stopLineUsd,
    time: { basis: 'Observed B100 minutes per model turn of the replaced run times projected turns.', serialHours: { stopNearOldPoint: stopNear.serialHours, fullUse: full.serialHours },
      perRunDriverDeadlineMinutes: driverMinutes, perRunCampaignWatchdogMinutes: watchdogMinutes, serialWatchdogHours: perShard.length * watchdogMinutes / 60 } };
}
