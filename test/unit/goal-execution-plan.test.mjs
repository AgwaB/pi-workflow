// Pure schedule-data validation, not scientific qualification or consent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileGoalCampaignSchedule, parseGoalCampaignPlan } from '../../.tmp/unit/goal-execution-plan.js';
const hash = 'a'.repeat(64);
const authority = { profile: 'campaign-python-v1', imageId: `sha256:${hash}`,
  planPath: 'PLAN.json', runnerPath: 'runner.py', offlineTestPath: 'test_campaign.py', paidApproval: 'required',
  limits: { jobs: 10, jobTimeoutMs: 30000, memoryMiB: 512, pids: 32, scratchMiB: 16, inputBytes: 100000,
    outputBytes: 100000, campaignRequests: 100, outputTokensPerRequest: 4096, campaignConcurrency: 1, trials: 20 } };
const agent = (id, after = []) => ({ id, role: id, profileId: 'p', after, requests: 1, tokens: 100, tools: 0, seconds: 10 });
function inputs() {
  const plan = { schema: 'goal-campaign-plan-v1', inputPaths: ['PLAN.json', 'runner.py', 'test_campaign.py', 'scoring.py'],
    profiles: [{ id: 'p', provider: 'provider', model: 'exact-model', effort: 'high' }],
    cells: [
      { id: 'single', task: 'code', taskKind: 'code', structure: 'S0', agents: [agent('solver')] },
      { id: 'multi', task: 'code', taskKind: 'code', structure: 'M0', agents: [agent('a'), agent('b'), agent('merge', ['a', 'b'])] },
      { id: 'fork', task: 'research', taskKind: 'research', structure: 'FR', agents: [agent('plan'), agent('a', ['plan']), agent('b', ['plan']), agent('merge', ['a', 'b'])] },
      { id: 'critic', task: 'research', taskKind: 'research', structure: 'CP', agents: [agent('producer'), agent('critic', ['producer'])] },
    ].map(cell => ({ ...cell, repeats: 2, requestsPerTrial: cell.agents.length,
      tokensPerTrial: cell.agents.length * 100, toolsPerTrial: 0, secondsPerTrial: 10 })),
    protocol: { seed: 'fixed-before-run', trialOrder: ['single-r1','multi-r1','fork-r1','critic-r1','single-r2','multi-r2','fork-r2','critic-r2'],
      trialsPerJob: 1, concurrency: 1, scorerPath: 'scoring.py', primaryScore: 'frozen primary rule', secondaryScore: 'frozen secondary rule',
      formatFailure: 'invalid-format remains failed, no repair resend', infrastructureFailure: 'explicit infra failure, never success',
      dataDisclosure: 'Only exact frozen candidate and reference inputs sent to declared providers',
      tokenAccounting: 'input-output-cache', unknown: 'stop-without-retry', replay: 'forbidden' },
  };
  return { plan, authority, writePaths: [...plan.inputPaths], readPaths: [],
    qualifications: [{ ...plan.profiles[0], api: 'openai-responses', endpoint: 'https://example.invalid/v1/responses',
      wireEffort: 'high', requestShapeHash: hash, sdkIdentityHash: hash }], remainingGoalRequests: 26, goalHeadroomRequests: 6 };
}

test('closed schedule preserves every cell/repetition/order and whole original-root headroom', () => {
  const input = inputs(), schedule = compileGoalCampaignSchedule(input);
  assert.equal(schedule.trials.length, 8); assert.deepEqual(schedule.trials.map(trial => trial.id), input.plan.protocol.trialOrder);
  assert.equal(schedule.totals.requests, 20); assert.equal(schedule.totals.minimumRequests, 20);
  assert.equal(schedule.totals.goalHeadroomRequests, 6); assert.equal(schedule.jobs.length, 8);
  assert.equal(schedule.totals.offlineJobs, 1); assert.ok(Object.isFrozen(schedule.plan.cells));
});

test('insufficient original request headroom refuses whole table rather than truncating cells', () => {
  const input = inputs(); input.remainingGoalRequests = 25;
  assert.throws(() => compileGoalCampaignSchedule(input), /20 requests plus 6 Goal headroom; only 25/);
  assert.equal(input.plan.cells.length, 4); assert.equal(input.plan.protocol.trialOrder.length, 8);
});

test('schedule rejects skipped/repeated trials and cyclic or undeclared agent dependencies', () => {
  for (const change of [i => i.plan.protocol.trialOrder.pop(), i => i.plan.protocol.trialOrder.push('single-r1'),
    i => { i.plan.cells[1].agents[0].after = ['merge']; }, i => { i.plan.cells[1].agents[0].after = ['foreign']; }]) {
    const input = inputs(); change(input); assert.throws(() => compileGoalCampaignSchedule(input));
  }
});

test('exact requested model/effort cannot silently fall back to another qualification', () => {
  for (const field of ['model', 'effort', 'provider']) {
    const input = inputs(); input.qualifications[0][field] = 'different';
    assert.throws(() => compileGoalCampaignSchedule(input), /qualified|value|allowed|enum/i);
  }
});

test('parallel regimes, excessive job chunks and missing mandatory offline capacity are refused', () => {
  for (const change of [i => { i.plan.protocol.concurrency = 2; },
    i => { i.plan.protocol.trialsPerJob = 4; }, i => { i.authority = { ...i.authority, limits: { ...i.authority.limits, jobs: 8 } }; }]) {
    const input = inputs(); change(input); assert.throws(() => compileGoalCampaignSchedule(input));
  }
});

test('input scope never expands from P-only/foreign declarations or noncandidate scorer', () => {
  const input = inputs(); input.plan.inputPaths.push('protected-only.txt');
  assert.throws(() => compileGoalCampaignSchedule(input), /W\/R scope/);
  const other = inputs(); other.writePaths = other.writePaths.filter(path => path !== 'scoring.py'); other.readPaths = ['scoring.py'];
  assert.throws(() => compileGoalCampaignSchedule(other), /scorer must be an admitted candidate/);
});

test('strict plan parsing does not execute getters or permit an authored approval claim', () => {
  const input = inputs(); input.plan.approved = true;
  assert.throws(() => parseGoalCampaignPlan(input.plan));
  let invoked = 0; const value = { ...inputs().plan };
  Object.defineProperty(value, 'protocol', { enumerable: true, get() { invoked++; throw Error('must not run'); } });
  assert.throws(() => parseGoalCampaignPlan(value)); assert.equal(invoked, 0);
});
