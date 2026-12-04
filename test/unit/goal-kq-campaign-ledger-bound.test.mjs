// LD (parent decision after a8 run 240): these cases pin the SUPERSEDED KQ rule (legacyKq: every observed send counted, no
// per-run cap), still used to verify cells recorded under it; the corrected rule: goal-ld-campaign-bound-amendment.test.mjs.
// KQ (parent decision after a8 run 93): the bounded cost of a started UNKNOWN counts only the requests its own request-ceiling
// ledger actually opened whose outcome is not known (each at the worst catalogue price of one request) plus its known settled
// usage; requests never opened are not counted. An unreadable ledger falls back to the KP full bound. Offline fakes only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const U = process.env.KP_UNIT_DIR || new URL('../../.tmp/unit/', import.meta.url).pathname;
process.env.PI_CODING_AGENT_DIR ??= realpathSync(mkdtempSync(join(tmpdir(), 'kq-agent-')));
globalThis.fetch = async () => { throw new Error('KQ test: network refused'); };
const c = await import(U + 'goal-campaign.js');
const OPUS = { cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }, contextWindow: 1_000_000, maxTokens: 128_000 };
const W = 1_000_000 * 8 + 128_000 * 20; // $10.56: whole window at 2x input + maxTokens output
const ID = 'workflow_mwrzw46i_e6f1c0';
/** a8 run 93's own records (evidence shape, no content): root planner settled (2 sends, $0.045398 usage); goal.result failed
 * with one UNKNOWN receipt ('fetch failed', sentCount 2); task-2 (goal) skipped, never opened a request. */
function run93(extra = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kq-93-'))), dir = join(cwd, '.pi', 'workflows', ID);
  const rr = t => { const d = join(dir, 'tasks', t, 'artifacts', 'request-reservations'); mkdirSync(d, { recursive: true }); return d; };
  mkdirSync(join(dir, 'dynamic'), { recursive: true });
  const tasks = [{ taskId: 'task-1', specId: 'goal.$rootPlanner.main', stageId: 'goal.$rootPlanner', status: 'completed', usage: { costUsd: 0.045398 } },
    { taskId: 'task-2', specId: 'goal.main', kind: 'goal', status: 'skipped', statusDetail: 'skipped_after_dependency_failure' },
    { taskId: 'task-3', specId: 'goal.result', status: 'failed', statusDetail: 'launch_failed', goalRequestUsageIncomplete: true, usage: { attempts: [{ raw: { cost: {} } }] } }];
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ schemaVersion: 1, runId: ID, status: 'failed',
    usage: { source: 'task-rollup', taskCount: 3, tasksReporting: 1, costUsd: 0.045398 }, tasks }));
  writeFileSync(join(rr('task-1'), 'a'.repeat(64) + '.json'), JSON.stringify({ schema: 'goal-request-reservation-v1', phase: 'settled',
    countingLevel: 'stream-call', usage: { tokens: 4432, cacheRead: 2690 }, sentCount: 2 }));
  writeFileSync(join(rr('task-3'), 'b'.repeat(64) + '.json'), JSON.stringify({ schema: 'goal-request-reservation-v1', phase: 'unknown',
    countingLevel: 'stream-call', usage: { tokens: 0, cacheRead: 0 }, providerError: 'fetch failed', sentCount: 2 }));
  return { cwd, dir, rr };
}
const bound = (cwd, extra = {}) => c.goalCampaignStartedUnknownBoundMicros(cwd, ID, { perRunCeiling: 80, requestWorstMicros: W, legacyKq: true, ...extra });

test('KQ-1: run 93: known usage $0.045398 + its 2 opened-unknown sends x $10.56 = ~$21.17 (never-opened ceiling requests not counted)', async () => {
  const { cwd } = run93();
  assert.equal(await bound(cwd), 45_398 + 2 * W);
  assert.equal(45_398 + 2 * W, 21_165_398);
  const d = await c.goalCampaignStartedUnknownBound(cwd, ID, { perRunCeiling: 80, requestWorstMicros: W, legacyKq: true });
  assert.deepEqual(d, { micros: 45_398 + 2 * W, basis: 'ledger', unknownRequests: 2, knownMicros: 45_398 });
  assert.equal(await bound(cwd, { requestWorstMicros: undefined }), null);
});

test('KQ-2: unreadable ledger (damaged receipt, unreadable folder) falls back to the KP full bound (fail-safe)', async () => {
  const a = run93();
  writeFileSync(join(a.rr('task-3'), 'c'.repeat(64) + '.json'), '{not json');
  // KP full: 80 - 1 settled - 2 open + (2 + 1) sends = 80
  assert.deepEqual(await c.goalCampaignStartedUnknownBound(a.cwd, ID, { perRunCeiling: 80, requestWorstMicros: W, legacyKq: true }),
    { micros: 45_398 + 80 * W, basis: 'full', unknownRequests: 80, knownMicros: 45_398 });
  const b = run93();
  const d = b.rr('task-3');
  chmodSync(d, 0o000);
  try { const r = await c.goalCampaignStartedUnknownBound(b.cwd, ID, { perRunCeiling: 80, requestWorstMicros: W, legacyKq: true });
    assert.equal(r.basis, 'full'); assert.equal(r.micros, 45_398 + (80 - 1) * W); }
  finally { chmodSync(d, 0o755); }
  const e = run93();
  writeFileSync(join(e.rr('task-3'), 'd'.repeat(64) + '.json'), JSON.stringify({ schema: 'other', phase: 'settled' }));
  assert.equal((await c.goalCampaignStartedUnknownBound(e.cwd, ID, { perRunCeiling: 80, requestWorstMicros: W, legacyKq: true })).basis, 'full');
});

test('KQ-3: an observed sentCount 0 is not billed; a settled request of a task without known usage counts; no receipts = nothing opened', async () => {
  const a = run93();
  writeFileSync(join(a.rr('task-3'), 'e'.repeat(64) + '.json'), JSON.stringify({ schema: 'goal-request-reservation-v1', phase: 'unknown',
    countingLevel: 'stream-call', sentCount: 0 }));
  writeFileSync(join(a.rr('task-3'), 'f'.repeat(64) + '.json'), JSON.stringify({ schema: 'goal-request-reservation-v1', phase: 'settled',
    countingLevel: 'stream-call', sentCount: 1 }));
  assert.equal(await bound(a.cwd), 45_398 + 3 * W);
  const b = run93();
  const { rmSync } = await import('node:fs');
  rmSync(join(b.dir, 'tasks', 'task-3'), { recursive: true });
  assert.equal(await bound(b.cwd), 45_398);
});

test('KQ-4: paid-lane state: known paid frames priced, failed frames at the worst price; unreadable paid state -> full bound', async () => {
  const cost = OPUS.cost;
  const usage = { input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 };
  const frame = c.goalCampaignPaidFrameCostMicros(cost, usage);
  assert.ok(frame > 0);
  const a = run93();
  mkdirSync(join(a.dir, 'goal-native-x'));
  assert.equal((await c.goalCampaignStartedUnknownBound(a.cwd, ID, { perRunCeiling: 80, requestWorstMicros: W, legacyKq: true, paidCost: cost })).basis, 'full');
  const pu = join(a.dir, 'tasks', 'task-2', 'goal-paid-unknown'); mkdirSync(pu, { recursive: true });
  writeFileSync(join(pu, '1'.repeat(64) + '.json'), JSON.stringify({ schema: 'goal-paid-unknown-evidence-v1', frames: [
    { disposition: 'known', usage }, { disposition: 'failed', unbilled: false }] }));
  assert.equal(await bound(a.cwd, { paidCost: cost }), 45_398 + frame + 3 * W);
  assert.equal((await c.goalCampaignStartedUnknownBound(a.cwd, ID, { perRunCeiling: 80, requestWorstMicros: W, legacyKq: true })).basis, 'full'); // no price
  writeFileSync(join(pu, '2'.repeat(64) + '.json'), '{bad');
  assert.equal((await c.goalCampaignStartedUnknownBound(a.cwd, ID, { perRunCeiling: 80, requestWorstMicros: W, legacyKq: true, paidCost: cost })).basis, 'full');
});

test('KQ-5: the consent header states the ledger rule', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../../src/goal-campaign.ts', import.meta.url), 'utf8');
  assert.match(src, /request its request ledger actually opened whose outcome is not known/);
});
