#!/usr/bin/env node
// Post-hoc 07h execution scoring for code-tools v2 evidence (no model, no network; local fixed Docker only).
//   node tools/release/score-code-tools-07h.mjs --campaign <workspace> <campaign-id> score every started run of a campaign
//   node tools/release/score-code-tools-07h.mjs --run <workspace> <goal-run-id>    score one finished pilot run
//   node tools/release/score-code-tools-07h.mjs --rescore-07h <trial-id>          re-score a consumed 07h-claude-v1 answer and compare
// Run `npm run test:build` first. Output files are create-only; nothing in the 07h tree or the run custody is changed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveCodeToolsCodec } from '../../.tmp/unit/goal-execution-code-tools-codec.js';
import { codeToolsLiveEnvelope, bindLiveCodeToolsEvidenceScope, readCodeToolsLiveCustody } from '../../.tmp/unit/goal-execution-code-tools-live.js';
import { readOfflineCodeToolsPointer } from '../../.tmp/unit/goal-execution-code-tools-settlement.js';
import { collectGoalCodeToolsAnswer } from '../../.tmp/unit/goal-code-tools-scoring.js';
import { readGoalCampaignCodeToolsScoringPlan } from '../../.tmp/unit/goal-campaign.js';
import { compileScienceCodeToolsShardPlanV2 } from '../../.tmp/unit/goal-execution-science-shard-table.js';

const RUNTIME = '/Users/toby/pi/pi-workflow-analyze/reports/analysis/hard-tasks-20261111/code-python-07h-claude-v1/runtime';
const PYTHON = '/opt/homebrew/bin/python3';
const bridge = fileURLToPath(new URL('./score-code-tools-07h.py', import.meta.url));
const scratchRoot = fileURLToPath(new URL('../../.tmp/', import.meta.url));
const sha = b => createHash('sha256').update(b).digest('hex');
const fail = m => { throw new Error(m); };
// Compared with the authoritative parent-review-3 rescore (same verdict files): every metric the 07h report carries.
export const COMPARED_METRICS = ['findings_total', 'primary_credited', 'primary_score', 'secondary_judge_credited', 'secondary_score', 'precision',
  'precision_counting_duplicates', 'secondary_precision', 'decoys_flagged', 'decoys_flagged_ids', 'decoys_flagged_including_extras', 'false_findings',
  'repro_valid', 'repro_validity_rate', 'duplicates', 'extras', 'judge_credited', 'judge_pending', 'invalid', 'lint_rejected', 'sandbox_violations',
  'human_skim_pending', 'provisional', 'n_defects', 'n_decoys'];

/** Runs the pinned Python bridge with a private empty Docker CLI config (the user's Docker config is never read). */
export function scoreRaw07h(raw, { verdicts, trial, resultOut } = {}) {
  mkdirSync(scratchRoot, { recursive: true });
  const work = realpathSync(mkdtempSync(join(scratchRoot, 'score-07h-')));
  const dockerConfig = join(work, 'docker-config'), job = join(work, 'job');
  mkdirSync(dockerConfig, { mode: 0o700 }); writeFileSync(join(dockerConfig, 'config.json'), '{}\n', { mode: 0o600 });
  mkdirSync(job, { mode: 0o700 });
  try {
    const out = execFileSync(PYTHON, ['-I', '-S', '-B', bridge, '--work', job, ...(verdicts ? ['--verdicts', verdicts, '--trial', trial] : []), ...(resultOut ? ['--result-out', resultOut] : [])], {
      input: raw, maxBuffer: 4 * 1024 * 1024, timeout: 3 * 3600_000, stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin', HOME: work, LANG: 'C.UTF-8', DOCKER_CONFIG: dockerConfig,
        DOCKER_HOST: `unix://${join(homedir(), '.docker/run/docker.sock')}`, TMPDIR: work } });
    return JSON.parse(out.toString('utf8'));
  } catch (error) {
    const text = error?.stdout?.toString?.('utf8') ?? '';
    try { return JSON.parse(text); } catch { return { status: 'scoring-infra', error: String(error?.message ?? error).slice(0, 200) }; }
  } finally { rmSync(work, { recursive: true, force: true }); }
}

/** Finished pilot run -> verified final answer (independent plan recompilation + Root-side scope fingerprint). */
export async function collectPilotAnswer(workspace, runId) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(runId)) fail('run id');
  const runDir = join(workspace, '.pi', 'workflows', runId);
  const roots = readdirSync(runDir).filter(n => /^goal-code-tools-[a-z][a-z0-9-]{0,63}$/.test(n));
  if (roots.length !== 1) fail(`expected one code-tools custody root in ${runDir}, found ${roots.length}`);
  const custodyRoot = join(runDir, roots[0]), record = readCodeToolsLiveCustody(custodyRoot);
  const plan = await readGoalCampaignCodeToolsScoringPlan(join(workspace, 'SHARD-PLAN.json'));
  const raw = JSON.parse(readFileSync(plan.planPath, 'utf8')), table = raw.table, index = record.shard?.index;
  const shard = raw.shards?.[index - 1];
  if (!shard || shard.index !== index || record.shard.tableSha256 !== plan.tableSha256) fail('custody shard is not in this table');
  const pinned = p => { const bytes = readFileSync(join(workspace, p.path)); if (sha(bytes) !== p.sha256) fail(`pin drift ${p.path}`); return { path: p.path, bytes, sha256: p.sha256 }; };
  const compiled = compileScienceCodeToolsShardPlanV2(table, index, [pinned(shard.packet), pinned(shard.answerSchema)], { requestLimit: table.perRunRequestCeiling,
    requestsUsed: 0, generationsUsed: 0, generationLimit: 3, goalHeadroomRequests: table.orchestrationReserve, plannedGenerations: 1 });
  if (!compiled.ok || compiled.planSha256 !== shard.planSha256 || compiled.planSha256 !== record.planSha256) fail('plan digest differs from the custody record');
  if (record.qualificationSha256 !== plan.shards[index - 1]?.codeTools?.host.qualification?.sha256) fail('custody qualification differs from shard model');
  const scope = bindLiveCodeToolsEvidenceScope(compiled, record.custody);
  const pointer = readOfflineCodeToolsPointer(join(custodyRoot, 'attempt'), scope);
  if (!pointer) return { status: 'unscored', reason: 'no complete settled evidence (UNKNOWN, partial, mismatch or not sealed)', custodyRoot, index };
  const answer = collectGoalCodeToolsAnswer(pointer, liveCodeToolsCodec(compiled, codeToolsLiveEnvelope(compiled.profile.model)));
  return { ...answer, custodyRoot, index, planSha256: compiled.planSha256 };
}

function writeCreateOnly(path, value) {
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(value, null, 1) + '\n', { flag: 'wx', mode: 0o600 });
}

async function scoreRun(workspace, b) {
    const answer = await collectPilotAnswer(workspace, b);
    const out = join(workspace, 'code-pilot-scores', b, 'SCORE.json');
    if (answer.status !== 'collected') {
      const row = { schema: 'goal-code-tools-07h-run-score-v1', runId: b, shard: answer.index ?? null, status: answer.status, outcome: answer.outcome ?? null, reason: answer.reason ?? null };
      writeCreateOnly(out, row); return { ...row, out };
    }
    const score = scoreRaw07h(answer.text);
    const row = { schema: 'goal-code-tools-07h-run-score-v1', runId: b, shard: answer.index, planSha256: answer.planSha256, finalSha256: answer.finalSha256,
      modelTurns: answer.modelTurns, toolSlots: answer.toolSlots, score };
    writeCreateOnly(out, row);
    return { runId: b, shard: answer.index, status: score.status, primary: score.metrics?.primary_score ?? null,
      credited: score.metrics?.primary_credited ?? null, findings: score.metrics?.findings_total ?? null, pending: score.pending ?? null, out };
}

async function main() {
  const [mode, a, b] = process.argv.slice(2);
  if (mode === '--campaign' && a && b && process.argv.length === 5) {
    // Every started run of one campaign, in ledger order (the ledger is read, never written).
    const workspace = realpathSync(a);
    if (!/^campaign-[a-z0-9.-]{1,64}-[0-9a-f]{12}$/.test(b)) fail('campaign id');
    const ledger = JSON.parse(readFileSync(join(workspace, '.pi', 'workflow-campaigns', b, 'ledger.json'), 'utf8'));
    const rows = [];
    for (const run of ledger.runs ?? []) {
      if (typeof run.goalRunId !== 'string') { rows.push({ index: run.index, status: run.status, scored: false }); continue; }
      // r4: only runs the campaign settled as finished are scored; UNKNOWN, cancelled or open rows stay unscored even when
      // solver evidence exists (their outcome is not an accepted trial).
      if (!['achieved', 'not-achieved', 'format-failure'].includes(run.status)) { rows.push({ index: run.index, campaignStatus: run.status, runId: run.goalRunId, status: 'not-scored', scored: false }); continue; }
      try { rows.push({ index: run.index, campaignStatus: run.status, ...await scoreRun(workspace, run.goalRunId) }); }
      catch (error) { rows.push({ index: run.index, campaignStatus: run.status, runId: run.goalRunId, status: 'scoring-refused', error: String(error?.message ?? error).slice(0, 200) }); }
    }
    console.log(JSON.stringify({ campaign: b, runs: rows }, null, 1));
    return;
  }
  // Review (07h-claude-v1 answer-review protocol): --review-export writes the full scorer result for one run (no verdicts);
  // --rescore-run re-scores with reviewed verdict files <dir>/{skim,extras,judge}/<runId>.json into SCORE-reviewed.json.
  if ((mode === '--review-export' || mode === '--rescore-run') && a && b && process.argv.length === 6) {
    const workspace = realpathSync(a), target = process.argv[5];
    const answer = await collectPilotAnswer(workspace, b);
    if (answer.status !== 'collected') fail(`run ${b} has no collected answer (${answer.status})`);
    if (mode === '--review-export') {
      const resultOut = join(realpathSync(join(target, '..')), target.split('/').pop());
      const score = scoreRaw07h(answer.text, { resultOut });
      console.log(JSON.stringify({ runId: b, status: score.status, credited: score.credited, pending: score.pending ?? null, resultOut }));
      return;
    }
    const score = scoreRaw07h(answer.text, { verdicts: realpathSync(target), trial: b });
    const out = join(workspace, 'code-pilot-scores', b, 'SCORE-reviewed.json');
    writeCreateOnly(out, { schema: 'goal-code-tools-07h-run-score-v1', runId: b, shard: answer.index, planSha256: answer.planSha256,
      finalSha256: answer.finalSha256, modelTurns: answer.modelTurns, toolSlots: answer.toolSlots, verdictsDir: realpathSync(target), score });
    console.log(JSON.stringify({ runId: b, status: score.status, primary: score.metrics?.primary_score ?? null, credited: score.credited,
      verdictInputs: score.verdictInputs, pending: score.pending ?? null, out }));
    return;
  }
  if (mode === '--run' && a && b && process.argv.length === 5) {
    console.log(JSON.stringify(await scoreRun(realpathSync(a), b)));
    return;
  }
  if (mode === '--rescore-07h' && a && process.argv.length === 4) {
    if (!/^c07hc1-B(?:30|100)-sonnet-xhigh-r[1-3]$/.test(a)) fail('unknown 07h trial');
    const candidate = JSON.parse(readFileSync(join(RUNTIME, 'results/candidates', `${a}.json`), 'utf8'));
    const raw = readFileSync(join(RUNTIME, 'runs/candidates', a, 'final.txt'));
    if (sha(raw) !== candidate.final.rawSha256) fail('final.txt differs from the recorded raw answer digest');
    const verdicts = join(RUNTIME, 'results/rescore/parent-review-3/verdicts');
    const score = scoreRaw07h(raw, { verdicts, trial: a });
    const recorded = JSON.parse(readFileSync(join(RUNTIME, 'results/rescore/parent-review-3/SCORES.json'), 'utf8')).trials[a];
    const differences = score.metrics ? COMPARED_METRICS.filter(k => JSON.stringify(score.metrics[k]) !== JSON.stringify(recorded.metrics[k])) : ['no-metrics'];
    const credited = JSON.stringify(score.credited ?? null) === JSON.stringify(Object.keys(recorded.credited ?? {}).sort());
    const result = { schema: 'goal-code-tools-07h-rescore-v1', trial: a, rawSha256: candidate.final.rawSha256, status: score.status,
      presentation: score.presentation, strictRawValid: score.strictRawValid, recordedRawStrictValid: recorded.rawStrictValid,
      dockerRuns: score.dockerRuns, recordedDockerRuns: recorded.dockerRuns, comparedMetrics: COMPARED_METRICS.length, differences, creditedMatches: credited,
      matches: differences.length === 0 && credited && score.strictRawValid === recorded.rawStrictValid,
      primary: { rescored: score.metrics?.primary_score ?? null, recorded: recorded.metrics.primary_score },
      verdictInputs: score.verdictInputs ?? [], scorer: score.scorer ?? null, error: score.error ?? null };
    const out = join(scratchRoot, 'rescore-07h', `${a}-${Date.now()}.json`);
    writeCreateOnly(out, result);
    console.log(JSON.stringify({ ...result, out }));
    if (!result.matches) process.exitCode = 1;
    return;
  }
  fail('usage: score-code-tools-07h.mjs --campaign <workspace> <campaign-id> | --run <workspace> <goal-run-id> | --rescore-07h <trial-id>');
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`07h scoring refused: ${String(error?.message ?? error).slice(0, 300)}`); process.exitCode = 1; });
}
void existsSync; void lstatSync;
