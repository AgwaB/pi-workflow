// JP (parent decision: PROCESS-level parallelism). n separate Pi processes each run a campaign with in-process concurrency 1
// over a SEALED DISJOINT partition of one table (worker k owns sealed positions i, 0-based, with i mod n == k-1). The stop line
// is SHARED through the per-table journal: before every start a worker sums the table-wide settled cost and the start bound of
// every run still going in ANY worker. An UNKNOWN / drift / tamper in one worker writes a table stop; every other worker then
// starts nothing new. The infra-restart campaign cap counts table-wide. Fake models only (no network); 3 workers = 3 stores
// sharing one journal directory, plus a real cross-process run (3 child Node processes). JP_CAMPAIGN_MODULE may point at an
// older build (failing-first).
import baseTest from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileScienceShardTableV1 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { collectWorkflowProfileStageSlots, workflowDefinitionFingerprint } from '../../.tmp/unit/execution-profile.js';
import { goalInvocationRequest } from '../../.tmp/unit/goal-workflow-generated-template.js';
process.env.PI_CODING_AGENT_DIR ??= realpathSync(mkdtempSync(join(tmpdir(), 'jp-agent-')));
globalThis.fetch = async () => { throw new Error('JP test: network refused'); };

// The child processes of JP-6 import this file for its helpers only: no test is registered there.
const test = process.env.JP_CHILD ? () => undefined : baseTest;
const MODULE = process.env.JP_CAMPAIGN_MODULE || fileURLToPath(new URL('../../.tmp/unit/goal-campaign.js', import.meta.url));
const c = await import(MODULE);
const UNIT = resolve(fileURLToPath(new URL('../../.tmp/unit/', import.meta.url)));
const sha = b => createHash('sha256').update(b).digest('hex');
const SLOTS = ['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge'];
const profiles = [{ id: 'sonnet-low', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'low' }];
export const definitionFor = index => ({ schemaVersion: 1, name: `jp-shard-${index}`,
  executionProfiles: { sci: Object.fromEntries(SLOTS.map(slot => [slot, { model: 'anthropic/claude-sonnet-5-5', thinking: 'medium' }])) },
  defaultExecutionProfile: 'sci', goal: { objective: `Shard ${index}.`,
  criteria: [{ id: 'oracle', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
    subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', 'work/test.py'], timeoutMs: 60000 } } }],
  authority: { allowedPaths: ['work/run.py', 'work/test.py'], protectedPaths: [], allowedEffects: ['read', 'candidate-write', 'verify'] },
  limits: { requests: 80, generations: 3 } } });
function makePlan(runs, { concurrency } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'jp-plan-')));
  const table = compileScienceShardTableV1({ tableId: 'jp-t', profiles, taskIds: ['code-a'], structures: ['S0'], repetitions: runs,
    seed: 11, perRunRequestCeiling: 80, orchestrationReserve: 16, outputTokensByProfile: { 'sonnet-low': 128000 },
    formatOutcomeRule: 'trial-format-failure-v1', runUnit: 'trial' });
  assert.equal(table.ok, true);
  mkdirSync(join(dir, 'shards'));
  const shards = table.shards.map(s => {
    const name = `jp-s${s.index}`, files = {};
    for (const [k, ext, bytes] of [['goalDefinition', '.json', JSON.stringify(definitionFor(s.index))], ['nativePlan', '.PLAN.json', `plan${s.index}`],
      ['oracleTest', '.test.py', `oracle${s.index}`]]) {
      const path = `shards/${name}${ext}`; writeFileSync(join(dir, path), bytes); files[k] = { path, sha256: sha(bytes) };
    }
    return { index: s.index, repetition: s.repetition, profile: profiles[0], seed: s.seed, approvalId: s.approvalId,
      paidFrames: s.plannedPaidRequests, planSha256: sha(`plan${s.index}`), taskId: s.taskId, structure: s.structure, ...files };
  });
  writeFileSync(join(dir, 'SHARD-PLAN.json'), JSON.stringify({ schema: 'science-shard-plan-v1', table: { ...table, shards: undefined },
    tableSha256: table.tableSha256, tableShards: table.shards,
    parameters: { perRunRequestCeiling: 80, ...(concurrency !== undefined ? { campaignConcurrency: concurrency } : {}) }, shards }));
  const paidFrames = table.shards.reduce((n, s) => n + s.plannedPaidRequests, 0);
  writeFileSync(join(dir, 'COST-ESTIMATE.json'), JSON.stringify({ schema: 'science-cost-estimate-v1', runs,
    paid: { byModel: { 'claude-sonnet-5-5': { paidFrames, consentBoundUsd: 0.5 * paidFrames } } }, orchestration: { worstUsd: 0.25 * runs },
    total: { expectedUsd: 0.4 * runs, realisticWorstUsd: 0.75 * runs }, time: { expectedSerialHours: 0.2 * runs, worstSerialHours: 0.3 * runs } }));
  return join(dir, 'SHARD-PLAN.json');
}
const baseTerms = { stopLineMicros: 1_000_000_000, perRunCeiling: 80, pin: 'anthropic/claude-sonnet-5-5', launchFactsSha256: 'c'.repeat(64) };
export function envelope(definition, request) {
  const mapping = definition.executionProfiles[definition.defaultExecutionProfile], roles = new Map();
  for (const slot of collectWorkflowProfileStageSlots(definition)) roles.set(slot.profileRole, { role: slot.profileRole, ...mapping[slot.id], origin: { model: 'fixed', thinking: 'fixed' } });
  return { executionFoundation: 'workflow-engine', request, definition,
    profile: { schemaVersion: 1, name: 'sci', source: 'builtin', templateFingerprint: workflowDefinitionFingerprint(definition), environmentDigest: 'e'.repeat(64), roles: [...roles.values()] },
    profileProposal: { schemaVersion: 1, captureRevision: 1, previousCaptureHash: null, rootProfileHash: 'f'.repeat(64), initialBase: { model: baseTerms.pin }, exceptions: [] },
    workflows: [], remainingDepth: 3, exclusions: ['deployment'], generationLimit: 3 };
}
const ORCH = { status: 'unknown', requests: null, settledCostMicros: null, orchestrationOnly: true };
const PAID_UNKNOWN = { status: 'unknown', requests: null, settledCostMicros: null };
const OK = { status: 'achieved', requests: 5, settledCostMicros: 100 };
/** 3 workers = 3 campaigns (stores) in ONE project folder, sharing the per-table journal directory. */
async function workers(runs, { n = 3, stopLineMicros, rule = true } = {}) {
  const planPath = makePlan(runs), plan = await c.readGoalCampaignPlan(planPath);
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'jp-cwd-')));
  const infraRestart = rule ? c.goalCampaignInfraRestartRule(plan) : null;
  const ws = [];
  for (let k = 1; k <= n; k++) {
    const terms = { ...baseTerms, ...(stopLineMicros ? { stopLineMicros } : {}), ...(infraRestart ? { infraRestart } : {}), partition: c.goalCampaignPartition(k, n) };
    const store = await c.createGoalCampaign(cwd, plan, terms, 1);
    ws.push({ k, terms, store, live: () => c.goalCampaignBindingNow(plan.planPath, terms) });
  }
  return { plan, planPath, cwd, ws };
}
/** Fake runtime port with held waits; every start goes through the real one-use campaign confirm. */
function heldPort(w, plan, outcomeOf = () => null) {
  const waits = new Map(), started = [];
  return { started, waits, currentBindingSha256: w.live,
    async start(shard, authority) {
      const d = parseGoalWorkflowSpec(definitionFor(shard.index));
      if (!await c.goalCampaignRunConfirm(w.store, shard, plan.tableId, w.live)(envelope(d, goalInvocationRequest(d, c.goalCampaignShardRequest(plan.tableId, shard)))))
        throw new Error('consent not given');
      if (!await c.goalCampaignRunConsented(w.store, shard)) throw new Error('not consented');
      const id = `wf-${shard.index}-${authority.attempt ?? 0}`;
      let resolve_; const promise = new Promise(r => { resolve_ = r; });
      waits.set(id, { resolve: resolve_, promise }); started.push(`${shard.index}:${authority.attempt ?? 0}`);
      const auto = outcomeOf(shard.index, authority.attempt ?? 0);
      if (auto) resolve_(auto);
      return id;
    },
    wait: async id => await waits.get(id).promise,
    observe: async () => null, resumeInPlace: async () => false,
    finish(id, outcome = OK) { waits.get(id).resolve(outcome); } };
}
const journalOf = (cwd, plan) => {
  const dir = join(cwd, '.pi', 'workflow-campaign-journal', `table-${plan.tableSha256}`);
  return readdirSync(join(dir, 'entries')).sort().map(n => JSON.parse(readFileSync(join(dir, 'entries', n), 'utf8')));
};
const ledgerOf = store => JSON.parse(readFileSync(join(store.dir, 'ledger.json'), 'utf8'));
const tick = () => new Promise(r => setImmediate(r));
async function until(cond, what, ms = 4000) {
  const end = Date.now() + ms;
  while (!await cond()) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await tick(); }
}

test('JP-1: partition sealed in the binding and consent; disjoint and complete over 3 workers; in-process concurrency > 1 refused', async () => {
  await assert.rejects(c.readGoalCampaignPlan(makePlan(3, { concurrency: 3 })), /concurrency above 1 is disabled/);
  assert.throws(() => c.goalCampaignPartition(4, 3), /worker must be k\/n/);
  const { plan, cwd, ws } = await workers(7);
  const bindings = ws.map(w => w.store.consent.binding);
  assert.deepEqual(bindings.map(b => [b.partition.worker, b.partition.workers]), [[1, 3], [2, 3], [3, 3]]);
  assert.equal(new Set(ws.map(w => w.store.consent.bindingSha256)).size, 3, 'each worker has its own consent (partition bound)');
  assert.ok(bindings.every(b => b.inFlightBoundMicros > 0 && b.concurrency === undefined && b.tableSha256 === plan.tableSha256));
  const consent = c.formatGoalCampaignConsent(plan, ws[1].terms, 1000);
  assert.match(consent, /Worker 2 of 3, 2 runs/);
  assert.match(consent, /Shared stop line across all 3 workers; timings are measured with 3 parallel workers/);
  assert.match(consent, /3 workers with one run going each, 3 × about/);
  assert.match(consent, /the partition \(worker 2 of 3, one run at a time\)/);
  const owned = [];
  for (const w of ws) {
    const port = heldPort(w, plan, () => OK);
    const last = await c.runGoalCampaign(w.store, port);
    assert.equal(last.kind, 'complete', `worker ${w.k}`);
    owned.push(port.started.map(s => Number(s.split(':')[0])));
  }
  assert.deepEqual(owned, [[1, 4, 7], [2, 5], [3, 6]]);
  const all = owned.flat().sort((a, b) => a - b);
  assert.deepEqual(all, [1, 2, 3, 4, 5, 6, 7], 'complete, each shard exactly once');
  const view = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  assert.equal(view.done, 7); assert.equal(view.settledCostMicros, 700); assert.equal(view.inFlight.length, 0);
  const lines = await c.readGoalCampaignStatusLines(cwd);
  assert.match(lines[0], /\(all 3 workers\): 7\/7 runs done/);
  assert.ok(lines.some(l => /\(worker 1 of 3\): complete\. 3\/3 runs/.test(l)) && lines.some(l => /\(worker 3 of 3\): complete\. 2\/2 runs/.test(l)));
});

test('JP-2: shared stop line: settled cost of every worker + the start bound of every run going in ANY worker, before each start', async () => {
  const probe = await workers(6);
  const W = probe.ws[0].store.consent.binding.inFlightBoundMicros;
  const { plan, cwd, ws } = await workers(6, { stopLineMicros: 2 * W });
  const ports = ws.map(w => heldPort(w, plan));
  const s1 = c.stepGoalCampaign(ws[0].store, ports[0]);
  await until(() => ports[0].started.length === 1, 'worker 1 run going');
  const s2 = c.stepGoalCampaign(ws[1].store, ports[1]);
  await until(() => ports[1].started.length === 1, 'worker 2 run going');
  let view = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  assert.deepEqual(view.inFlight.map(r => [r.index, r.boundMicros]), [[1, W], [2, W]], 'journal start entries carry the bound');
  assert.match((await c.readGoalCampaignStatusLines(cwd))[0], /0\/6 runs done · \$0\.00 settled \+ 2 going/);
  // Worker 3: settled 0 + 2 runs going (2W) >= stop line 2W: it refuses to start although its own ledger spent nothing.
  const s3 = await c.stepGoalCampaign(ws[2].store, ports[2]);
  assert.deepEqual(s3, { kind: 'stopped', reason: 'stop-line' });
  assert.equal(ports[2].started.length, 0);
  assert.match(ledgerOf(ws[2].store).stopDetail, /2 run\(s\) going in all workers/);
  // A stop-line stop is NOT a table stop; the runs going finish and settle (cleared from the in-flight bound).
  ports[0].finish('wf-1-0'); ports[1].finish('wf-2-0');
  assert.equal((await s1).kind, 'ran'); assert.equal((await s2).kind, 'ran');
  view = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  assert.equal(view.inFlight.length, 0); assert.equal(view.settledCostMicros, 200); assert.equal(view.tableStop, null);
  // Overshoot bound shown = 3 x one run's worst case.
  assert.match(c.formatGoalCampaignConsent(plan, ws[0].terms, 200), /3 × about/);
});

test('JP-3: UNKNOWN in one worker writes a table stop; every other worker starts nothing new (runs going finish)', async () => {
  const { plan, cwd, ws } = await workers(9);
  const ports = ws.map(w => heldPort(w, plan));
  const s2 = c.stepGoalCampaign(ws[1].store, ports[1]);
  await until(() => ports[1].started.length === 1, 'worker 2 run going');
  const s1 = c.stepGoalCampaign(ws[0].store, ports[0]);
  await until(() => ports[0].started.length === 1, 'worker 1 run going');
  ports[0].finish('wf-1-0', PAID_UNKNOWN);
  assert.deepEqual(await s1, { kind: 'stopped', reason: 'unknown' });
  const stops = journalOf(cwd, plan).filter(e => e.type === 'table-stop');
  assert.equal(stops.length, 1); assert.equal(stops[0].campaignId, ws[0].store.campaignId); assert.equal(stops[0].reason, 'unknown');
  assert.deepEqual(await c.stepGoalCampaign(ws[2].store, ports[2]), { kind: 'stopped', reason: 'table-stopped' });
  assert.equal(ports[2].started.length, 0);
  ports[1].finish('wf-2-0');
  assert.equal((await s2).kind, 'ran', 'worker 2 run going finishes and settles');
  assert.deepEqual(await c.stepGoalCampaign(ws[1].store, ports[1]), { kind: 'stopped', reason: 'table-stopped' });
  assert.equal(ports[1].started.length, 1, 'worker 2 started nothing new');
  assert.match((await c.readGoalCampaignStatusLines(cwd))[0], /TABLE STOPPED by .* \(unknown\)/);
  // Tamper in one worker (its ledger edited outside Pi) stops the table too.
  const t = await workers(6);
  const tp = t.ws.map(w => heldPort(w, t.plan, () => OK));
  assert.equal((await c.stepGoalCampaign(t.ws[0].store, tp[0])).kind, 'ran');
  const led = ledgerOf(t.ws[0].store); led.settledCostMicros = 0;
  writeFileSync(join(t.ws[0].store.dir, 'ledger.json'), JSON.stringify(led));
  assert.deepEqual(await c.stepGoalCampaign(t.ws[0].store, tp[0]), { kind: 'stopped', reason: 'tampered' });
  assert.deepEqual(await c.stepGoalCampaign(t.ws[1].store, tp[1]), { kind: 'stopped', reason: 'table-stopped' });
});

test('JP-4: infra-restart campaign cap 10 counts TABLE-WIDE across the 3 workers', async () => {
  const { plan, cwd, ws } = await workers(24);
  const outcome = (index, attempt) => attempt === 0 ? ORCH : OK; // every shard: first run infra-failed, restart achieves
  const results = [];
  for (const w of ws) results.push(await c.runGoalCampaign(w.store, heldPort(w, plan, outcome)));
  const entries = journalOf(cwd, plan);
  const failed = entries.filter(e => e.type === 'run' && e.status === 'infra-failed');
  assert.equal(failed.length, 10, 'exactly 10 restarts in the whole table (not 10 per worker)');
  assert.deepEqual(results.map(r => r.kind), ['complete', 'stopped', 'stopped']);
  assert.equal(results[1].reason, 'unknown', 'worker 2: the 11th orchestration-only failure is UNKNOWN (cap reached table-wide)');
  assert.equal(results[2].reason, 'table-stopped');
  assert.equal(ledgerOf(ws[0].store).runs.filter(r => r.restarts).length, 8);
  assert.equal(ledgerOf(ws[1].store).runs.filter(r => r.restarts).length, 2);
  assert.match((await c.readGoalCampaignStatusLines(cwd))[0], /10 infra-failed restarts table-wide/);
});

test('JP-5: journal consistency: one chain, one claim per shard, every worker reopens and re-derives its ledger (verified)', async () => {
  const { plan, cwd, ws } = await workers(8);
  for (const w of ws) assert.equal((await c.runGoalCampaign(w.store, heldPort(w, plan, () => OK))).kind, 'complete');
  const entries = journalOf(cwd, plan);
  entries.forEach((e, i) => assert.equal(e.seq, i));
  const claims = entries.filter(e => e.type === 'claim').map(e => e.index).sort((a, b) => a - b);
  assert.deepEqual(claims, [1, 2, 3, 4, 5, 6, 7, 8]);
  for (const w of ws) {
    const reopened = await c.openGoalCampaign(cwd, w.store.campaignId);
    const observe = async id => ({ ...OK, _id: id });
    const v = await c.verifyGoalCampaignLedger(reopened, { observe: async () => OK });
    assert.equal(v.kind, 'verified', `worker ${w.k}`); void observe;
  }
  // A reopened ledger whose partition was edited is tampering.
  const reopened = await c.openGoalCampaign(cwd, ws[0].store.campaignId);
  const led = ledgerOf(reopened); led.partition = { ...led.partition, worker: 2 };
  writeFileSync(join(reopened.dir, 'ledger.json'), JSON.stringify(led));
  assert.deepEqual(await c.verifyGoalCampaignLedger(reopened, { observe: async () => OK }), { kind: 'stopped', reason: 'tampered' });
});

test('JP-6: cross-process: 3 child Node processes, one worker each, same project folder; disjoint, complete, journal intact', async () => {
  const planPath = makePlan(9), plan = await c.readGoalCampaignPlan(planPath);
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'jp-xproc-')));
  const child = join(cwd, 'worker.mjs');
  writeFileSync(child, `
import { parseGoalWorkflowSpec } from ${JSON.stringify(join(UNIT, 'goal-workflow-schema.js'))};
import { goalInvocationRequest } from ${JSON.stringify(join(UNIT, 'goal-workflow-generated-template.js'))};
import { definitionFor, envelope } from ${JSON.stringify(fileURLToPath(import.meta.url))};
const c = await import(${JSON.stringify(MODULE)});
const [planPath, cwd, k] = process.argv.slice(2);
const plan = await c.readGoalCampaignPlan(planPath);
const terms = { stopLineMicros: 1_000_000_000, perRunCeiling: 80, pin: 'anthropic/claude-sonnet-5-5', launchFactsSha256: 'c'.repeat(64),
  infraRestart: c.goalCampaignInfraRestartRule(plan), partition: c.goalCampaignPartition(Number(k), 3) };
const store = await c.createGoalCampaign(cwd, plan, terms, 1);
const live = () => c.goalCampaignBindingNow(plan.planPath, terms);
const started = [];
const port = { currentBindingSha256: live,
  async start(shard, a) { const d = parseGoalWorkflowSpec(definitionFor(shard.index));
    if (!await c.goalCampaignRunConfirm(store, shard, plan.tableId, live)(envelope(d, goalInvocationRequest(d, c.goalCampaignShardRequest(plan.tableId, shard))))) throw new Error('no consent');
    started.push(shard.index); return 'wf-' + shard.index; },
  wait: async () => { await new Promise(r => setTimeout(r, 20 + Math.floor(Math.random() * 40))); return { status: 'achieved', requests: 5, settledCostMicros: 100 }; },
  observe: async () => null, resumeInPlace: async () => false };
const last = await c.runGoalCampaign(store, port);
process.stdout.write(JSON.stringify({ k: Number(k), last, started, campaignId: store.campaignId }));
`);
  const run = k => new Promise((res, rej) => {
    const p = spawn(process.execPath, ['--no-warnings', child, planPath, cwd, String(k)], { env: { ...process.env, JP_CHILD: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    p.on('exit', code => code === 0 ? res(JSON.parse(out.slice(out.indexOf('{"k"')))) : rej(new Error(`child ${k} exit ${code}: ${err.slice(-800)}`)));
  });
  const results = await Promise.all([1, 2, 3].map(run));
  assert.deepEqual(results.map(r => r.last.kind), ['complete', 'complete', 'complete']);
  assert.deepEqual(results.map(r => r.started), [[1, 4, 7], [2, 5, 8], [3, 6, 9]]);
  const entries = journalOf(cwd, plan);
  entries.forEach((e, i) => assert.equal(e.seq, i));
  assert.equal(entries.filter(e => e.type === 'claim').length, 9);
  const view = await c.readGoalCampaignTableView(cwd, plan.tableSha256, 0);
  assert.equal(view.journalOk, true); assert.equal(view.done, 9); assert.equal(view.settledCostMicros, 900);
});
