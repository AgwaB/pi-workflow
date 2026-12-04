import { readFileSync } from 'node:fs';
import { MAIN_CATALOG, round } from './code-main-07h-cost.mjs';

// Numeric-only snapshot of the 18 settled B30 runs. Generation need not access their old workspace.
const observed = JSON.parse(readFileSync(new URL('./fixtures/code-main-07h-b30-usage.json', import.meta.url), 'utf8'));
const sum = (rows, fn) => rows.reduce((n, r) => n + fn(r), 0);
const modeKeys = ['fullUse', 'earlyStopAdjusted'];

export function b100CostEstimate(table, limits, orchestration, priceForShard, { stopLineUsd, driverMinutes, watchdogMinutes }) {
  const goalUsd = [Math.min(...observed.runs.map(r => r.goalMicros)), Math.max(...observed.runs.map(r => r.goalMicros))].map(n => n / 1e6);
  const source = (model, structure) => observed.runs.filter(r => r.model === model && r.structure === structure);
  const perShard = table.shards.map(shard => {
    const { structure, maxModelTurns: turns, roleFrames, toolSlots, repetition, index } = shard;
    const model = table.profiles.find(p => p.id === shard.profileId).model;
    const rates = MAIN_CATALOG[model], cohort = source(model, structure);
    const ref = cohort.find(r => r.repetition === repetition);
    if (cohort.length !== 3 || !ref || cohort.some(r => r.roles.length !== roleFrames)) throw new Error('B30 cohort geometry drift');
    const budgets = Array.from({ length: roleFrames }, (_, i) => Math.floor(toolSlots / roleFrames) + (i < toolSlots % roleFrames ? 1 : 0));
    const scenario = early => {
      let solver = 0, modelTurns = 0, expensiveTierTurns = 0;
      for (const [i, slots] of budgets.entries()) {
        const roles = cohort.map(r => r.roles[i]), count = sum(roles, r => r.turns);
        const input = sum(roles, r => r.input) / count, write = sum(roles, r => r.cacheWrite) / count;
        const output = Math.min(limits.maxOutputTokens, sum(roles, r => r.output) / count);
        // Estimate cache growth per prior turn by matching cumulative measured reads over all observed role lengths.
        const growth = sum(roles, r => r.cacheRead) / sum(roles, r => r.turns * (r.turns - 1) / 2);
        const tools = early ? Math.round(slots * (ref.roles[i].turns - 1) / (30 / roleFrames)) : slots;
        modelTurns += tools + 1;
        for (let t = 0; t <= tools; t++) {
          const read = Math.min(limits.maxContextTokens - input - write, growth * t);
          const tier = rates.tiers?.find(tier => input + write + read > tier.inputTokensAbove);
          if (tier) expensiveTierTurns++;
          const price = tier ?? rates;
          solver += (input * price.input + write * price.cacheWrite + output * price.output + read * price.cacheRead) / 1e6;
        }
      }
      const meanFullB30MinutesPerTurn = sum(cohort, r => r.minutes) / sum(cohort, r => sum(r.roles, role => role.turns));
      return { solverUsd: round(solver), lowUsd: round(solver + goalUsd[0]), highUsd: round(solver + goalUsd[1]), modelTurns, expensiveTierTurns,
        minutes: round(modelTurns * meanFullB30MinutesPerTurn) };
    };
    const price = priceForShard(shard);
    return { index, model, structure, repetition, turns, fullUse: scenario(false), earlyStopAdjusted: scenario(true),
      goalWorkWorstUsd: price.goalWorkWorstMicros / 1e6, worstUsd: price.runWorstMicros / 1e6 };
  });
  const totals = (rows, k) => ({ lowUsd: round(sum(rows, r => r[k].lowUsd)), highUsd: round(sum(rows, r => r[k].highUsd)),
    solverUsd: round(sum(rows, r => r[k].solverUsd)), turns: sum(rows, r => r[k].modelTurns), serialHours: round(sum(rows, r => r[k].minutes) / 60) });
  const scenarios = Object.fromEntries(modeKeys.map(k => [k, totals(perShard, k)]));
  const byCell = [...new Set(perShard.map(r => `${r.model}/${r.structure}`))].map(key => {
    const rows = perShard.filter(r => `${r.model}/${r.structure}` === key), { model, structure } = rows[0];
    return { model, structure, runs: rows.length, ...Object.fromEntries(modeKeys.map(k => [k, totals(rows, k)])), worstUsd: round(sum(rows, r => r.worstUsd)) };
  });
  return { schema: 'code-tools-main-b100-cost-v1', runs: perShard.length, billableRequestsSent: 0, currency: 'USD', notInvoice: true,
    perShard, byCell, source: observed.source, expected: {
      basis: `B30 main per-turn usage extrapolated by model, structure and role; cache reads grow with history, fresh input/write/output scale by turns, and Haiku tiers apply per turn. B30 Goal work $${goalUsd[0].toFixed(2)}–$${goalUsd[1].toFixed(2)}/run. Full use $${scenarios.fullUse.lowUsd.toFixed(2)}–$${scenarios.fullUse.highUsd.toFixed(2)}; historical early stops $${scenarios.earlyStopAdjusted.lowUsd.toFixed(2)}–$${scenarios.earlyStopAdjusted.highUsd.toFixed(2)}. Context, cache and latency may differ.`,
      lowUsd: scenarios.earlyStopAdjusted.lowUsd, totalUsd: scenarios.fullUse.highUsd, ...scenarios, goalWorkObservedUsdPerRun: goalUsd,
      assumptions: ['For each model/structure/role pool the three B30 repetitions. Fresh input, cache write and output per turn are pooled means; cache read on turn t is t times observed total cache reads / total triangular prior turns, capped to the input allowance.',
        'Full usage includes one terminal model turn per role. Early stop replay scales each B30 repetition’s command fraction by the corresponding B100 role slots (round to nearest) and still includes terminal turns; it is not a forecast of format failures or deadline stops.',
        'Goal work stays fixed at the across-run B30 range: settled ledger micros minus turn-by-turn SDK catalog cost at the applicable tier, including per-turn micro-dollar rounding. Not a billing quote.'] },
    worst: { basis: `Compiler turn cap × (${limits.maxContextTokens} input and ${limits.maxOutputTokens} output tokens) at highest tier, with effective input max(2 × input, cache write, cache read). Goal work uses unused Root slots × 3 × historical $${orchestration.measuredUsdPerRequest}/request; this is not a retry or billing cap.`,
      perRunUsd: Math.max(...perShard.map(r => r.worstUsd)), totalUsd: round(sum(perShard, r => r.worstUsd)) }, recommendedStopLineUsd: stopLineUsd,
    time: { observedB30Minutes: [Math.min(...observed.runs.map(r => r.minutes)), Math.max(...observed.runs.map(r => r.minutes))],
      basis: 'B30 elapsed minutes per solver turn pooled by model/structure (includes Goal time and tool time), multiplied by projected turns; no allowance for increased per-turn latency or scoring.',
      serialHours: Object.fromEntries(modeKeys.map(k => [k, scenarios[k].serialHours])), perRunDriverDeadlineMinutes: driverMinutes,
      perRunCampaignWatchdogMinutes: watchdogMinutes, serialWatchdogHours: perShard.length * watchdogMinutes / 60 } };
}
