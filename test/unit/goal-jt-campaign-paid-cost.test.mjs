// JT (a4 live, 2026-11-22): the campaign's settled cost (goal-campaign.ts settle <- extension.ts outcomeOf <- policy.usage.costMicros)
// counted only Goal orchestration; the paid frames of each trial (the bulk of the cost, covered by the consent's stop line and
// "one run's worst case") were left out, so the shared stop line measured orchestration only. The fix adds each run's paid-frame
// cost from its own durable paid receipts (tasks/*/goal-paid/*.json) priced with the host catalogue; an unknown paid cost counts
// at the run's worst case. Fixtures are the six real a4 receipts (secret-free, model text redacted to sizes/hashes).
// JT_CAMPAIGN_MODULE may point at an older build (failing-first; offline).
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const c = await import(process.env.JT_CAMPAIGN_MODULE || '../../.tmp/unit/goal-campaign.js');
const FIX = new URL('./fixtures/jt-a4-paid/', import.meta.url).pathname;
// pi-ai dist/providers/data/anthropic.json ['anthropic-messages'] (the catalogue the a4 cost estimate and the consent bound use).
const OPUS = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
const HAIKU = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, tiers: [{ inputTokensAbove: 100000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }] };

function workspace(runs) {
  const ws = mkdtempSync(join(tmpdir(), 'jt-ws-'));
  for (const run of runs) {
    const dir = join(ws, '.pi', 'workflows', run, 'tasks', 'task-2', 'goal-paid');
    mkdirSync(dir, { recursive: true }); cpSync(join(FIX, run), dir, { recursive: true });
    mkdirSync(join(ws, '.pi', 'workflows', run, 'tasks', 'task-1'), { recursive: true });
  }
  return ws;
}

test('JT: one paid frame is priced like the SDK (tiers by total input; unknown cache-write kind at the dearer price)', () => {
  assert.equal(typeof c.goalCampaignPaidFrameCostMicros, 'function');
  // a4 run 1 (opus-xhigh): output 115113, cacheWrite 139318 -> 4*4 + 115113*20 + 139318*max(5, 2*4) micros.
  assert.equal(c.goalCampaignPaidFrameCostMicros(OPUS, { input: 4, output: 115113, cacheRead: 0, cacheWrite: 139318 }), 16 + 2302260 + 139318 * 8);
  // a recorded one-hour share prices exactly (short at cacheWrite, long at 2x input)
  assert.equal(c.goalCampaignPaidFrameCostMicros(OPUS, { input: 0, output: 0, cacheRead: 0, cacheWrite: 100, cacheWrite1h: 40 }), 60 * 5 + 40 * 8);
  // haiku above 100k input tokens takes the tier price
  assert.equal(c.goalCampaignPaidFrameCostMicros(HAIKU, { input: 4, output: 128000, cacheRead: 0, cacheWrite: 139318 }), Math.ceil(4 * 0.5 + 128000 * 2.5 + 139318 * 1.0));
  assert.equal(c.goalCampaignPaidFrameCostMicros(HAIKU, { input: 4, output: 1000, cacheRead: 0, cacheWrite: 1000 }), Math.ceil(0.4 + 500 + 200));
  for (const bad of [undefined, {}, { input: 1, output: 1, cacheRead: 0 }, { input: -1, output: 1, cacheRead: 0, cacheWrite: 0 }])
    assert.equal(c.goalCampaignPaidFrameCostMicros(OPUS, bad), undefined);
  assert.equal(c.goalCampaignPaidFrameCostMicros(undefined, { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }), undefined);
  assert.equal(c.goalCampaignPaidFrameCostMicros({ input: 1, output: 1 }, { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }), undefined);
});

test('JT: a run\'s paid cost comes from its own receipts (real a4 runs 1-3, 4, 6, 8)', async () => {
  const runs = readdirSync(FIX);
  const ws = workspace(runs);
  const opus1 = await c.goalCampaignRunPaidCost(ws, 'workflow_mwqnjv6g_433874', OPUS, 1);
  assert.deepEqual(opus1, { known: true, micros: 16 + 2302260 + 139318 * 8, frames: 1 });
  const opus2 = await c.goalCampaignRunPaidCost(ws, 'workflow_mwqnjwg3_d1aab5', OPUS, 1);
  assert.deepEqual(opus2, { known: true, micros: 16 + 46953 * 20 + Math.ceil(139318 * 0.2), frames: 1 });
  const fr = await c.goalCampaignRunPaidCost(ws, 'workflow_mwqo00f1_f9eaed', HAIKU, 4);
  assert.equal(fr.known, true); assert.equal(fr.frames, 4);
  assert.ok(Math.abs(fr.micros - 656347) <= 4, String(fr.micros));
  // no receipt although the shard has paid frames: unknown; none needed: known 0
  assert.equal((await c.goalCampaignRunPaidCost(ws, 'workflow_absent_000000', OPUS, 1)).known, false);
  mkdirSync(join(ws, '.pi', 'workflows', 'workflow_nopaid_000000', 'tasks', 'task-1'), { recursive: true });
  assert.equal((await c.goalCampaignRunPaidCost(ws, 'workflow_nopaid_000000', OPUS, 1)).known, false);
  assert.deepEqual(await c.goalCampaignRunPaidCost(ws, 'workflow_nopaid_000000', OPUS, 1, true), { known: true, micros: 0, frames: 0 });
  assert.equal((await c.goalCampaignRunPaidCost(ws, '../escape', OPUS, 1)).known, false);
  // unknown price -> unknown
  assert.equal((await c.goalCampaignRunPaidCost(ws, 'workflow_mwqnjv6g_433874', undefined, 1)).known, false);
});

test('JT: unknown / unsettled / partial receipts are not known; a later generation replaces an earlier one', async () => {
  const run = 'workflow_mwqnjv6g_433874';
  const ws = workspace([run]);
  const dir = join(ws, '.pi', 'workflows', run, 'tasks', 'task-2', 'goal-paid');
  const [name] = readdirSync(dir);
  const base = JSON.parse(readFileSync(join(dir, name), 'utf8'));
  const write = (n, mutate) => { const v = structuredClone(base); mutate(v); writeFileSync(join(dir, n), JSON.stringify(v)); };
  write('later.json', v => { v.generation = 1; v.sources[0].control.outcome = 'unknown'; });
  assert.equal((await c.goalCampaignRunPaidCost(ws, run, OPUS, 1)).known, false);
  write('later.json', v => { v.generation = 1; delete v.sources[0].control.extensionLane.ledger.records[0].usage; delete v.sources[0].control.summary.records[0].outcome.usage; });
  assert.equal((await c.goalCampaignRunPaidCost(ws, run, OPUS, 1)).known, false);
  write('later.json', v => { v.generation = 1; v.sources[0].control.extensionLane.ledger.records.push({ frame: 2, status: 'completed',
    usage: { input: 0, output: 1000, cacheRead: 0, cacheWrite: 0 } }); });
  assert.deepEqual(await c.goalCampaignRunPaidCost(ws, run, OPUS, 1), { known: true, micros: 16 + 2302260 + 139318 * 8 + 20000, frames: 2 });
  writeFileSync(join(dir, 'later.json'), '{not json');
  assert.equal((await c.goalCampaignRunPaidCost(ws, run, OPUS, 1)).known, false);
});

test('JT: settled cost = orchestration + paid; unknown paid counts at the run worst case; unknown orchestration stays unknown', () => {
  const o = { status: 'achieved', requests: 4, settledCostMicros: 202682 };
  assert.equal(c.goalCampaignOutcomeWithPaidCost(o, { known: true, micros: 3416820 }, 48980000).settledCostMicros, 202682 + 3416820);
  assert.equal(c.goalCampaignOutcomeWithPaidCost(o, { known: false, micros: 100 }, 48980000).settledCostMicros, 202682 + 48980000);
  assert.equal(c.goalCampaignOutcomeWithPaidCost(o, { known: false, micros: 0 }, 0).settledCostMicros, 202682);
  const u = { status: 'unknown', requests: null, settledCostMicros: null };
  assert.equal(c.goalCampaignOutcomeWithPaidCost(u, { known: true, micros: 5 }, 1).settledCostMicros, null);
  assert.equal(c.goalCampaignOutcomeWithPaidCost(o, { known: true, micros: 0 }, 1).status, 'achieved');
});

test('JT: the campaign runner settles with the paid cost (extension outcomeOf wiring)', () => {
  const src = readFileSync(new URL('../../src/extension.ts', import.meta.url), 'utf8');
  const start = src.indexOf('const outcomeOf = async (runId: string) => {');
  assert.ok(start > 0);
  const body = src.slice(start, src.indexOf('\n\t};\n', start));
  assert.match(body, /goalCampaignRunPaidCost\(/u);
  assert.match(body, /goalCampaignOutcomeWithPaidCost\(/u);
  assert.match(body, /goalHostModelCost\(/u);
});
