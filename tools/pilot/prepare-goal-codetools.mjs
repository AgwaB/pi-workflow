#!/usr/bin/env node
// Real 07h code-tools v2 pilot table: claude-sonnet-5-5 high · S0 · 2 repetitions · B30, for the ONE qualified
// Anthropic binding. Deterministic: every file is re-derived from pinned 07h-claude-v1 inputs; --verify compares bytes.
// No model, network or Docker effect. The TLS key/certificate fixtures are excluded without being opened.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODE_TOOLS_ANTHROPIC_BINDING, CODE_TOOLS_HELPER_SHA256, CODE_TOOLS_IMAGE_ID, CODE_TOOLS_QUALIFIED_ANTHROPIC, CODE_TOOLS_TOOL_SHA256,
  codeToolsConsentLines, codeToolsPrice, codeToolsSha256, verifyCodeToolsQualificationDocument } from '../../.tmp/unit/goal-execution-code-tools-contract.js';
import { codeToolsInputManifestSha256 } from '../../.tmp/unit/goal-execution-code-tools-docker.js';
import { compileScienceCodeToolsShardTableV2, compileScienceCodeToolsShardPlanV2 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { formatGoalCampaignConsent, goalCampaignCodeToolsQualified, readGoalCampaignPlan } from '../../.tmp/unit/goal-campaign.js';
import { formatGoalExecutionConsent } from '../../.tmp/unit/goal-consent-summary.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';

const checkout = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
// Table 01 (~/goal-code-pilot-01) is a consumed record: its run 1 was claimed table-wide by a campaign that stopped before the
// Goal started (pre-consent scope observation exceeded the Goal JSON bound; $0, no Goal run). A shard a campaign of a table
// claimed is never started again, so the same approved pilot (2 trials) runs in a fresh table/workspace. Table 02
// (~/goal-code-pilot-02) is likewise consumed: its run 1 stopped before the Goal started (execution route refused R; $0), and so is
// table 03 (~/goal-code-pilot-03: the campaign confirm refused the preview's reference manifest; $0). Table 04 (~/goal-code-pilot-04)
// started: its run 1 ended UNKNOWN at turn 0 (the runner required exactly one payload body; the sign-in extension rebuilds it
// per fallback account), Opus Goal work ~$0.34 plus one Sonnet call held at the conservative bound. Table 05 (~/goal-code-pilot-05)
// ran one full trial (31 turns, 30 tools, ~$0.58 Sonnet) that ended format-failure (no final-answer notice) and the Goal stayed
// unknown (verifier reference copy timed out).
export const PILOT_WORKSPACE = join(homedir(), 'goal-code-pilot-06');
const R = '/Users/toby/pi/pi-workflow-analyze/reports/analysis/hard-tasks-20261111/code-python-07h-claude-v1';
const PINNED = Object.freeze({
  [`${R}/runtime/inputs/packet-B30.json`]: '6f3d2e535032962d98c7e8f2ba640b4150ceffb697d78e462105a339c8133b2d',
  [`${R}/runtime/inputs/task/ANSWER-SCHEMA.json`]: '92222f8e270e2866cb829179cf773a4d2bcc2e898885327de945ed70ccd7b180',
});
const CANDIDATE = `${R}/runtime/inputs/candidate`;
const json = v => JSON.stringify(v, null, 1) + '\n';
const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v);
const fail = message => { throw new Error(message); };

// ---- Sealed table parameters (owner-approved pilot: 07h, sonnet-5-5 high, S0, 2 reps, B30)
export const TABLE_ID = 'code-pilot-07h-06';
export const APPROVAL_ID = 'code-pilot-07h-06:parent-approved-20261202';
export const PROFILE = Object.freeze({ id: 'sonnet55-high', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'high' });
// Evidence-form bytes (hidden thinking replays are digests): 16 KiB prompt + 16 KiB framing + 30 x (10 KiB call + 6 KiB result) = 512 KiB.
export const LIMITS = Object.freeze({ maxContextBytes: 524288, maxInitialContextBytes: 16384, maxContextTokens: 524288,
  maxHandoffBytesPerEdge: 65536, maxAssistantToolBytes: 10240, maxToolResultBytes: 6144, framingReserveBytes: 16384,
  maxOutputTokens: 64000, maxRoleOutputBytes: 262144 });
// SDK catalog (pi-ai anthropic.json claude-sonnet-5-5): $2 in / $10 out / $0.2 cacheRead / $2.5 cacheWrite per MTok.
// Effective bound rates: input max(2 x input, cacheWrite, cacheRead) = $4/MTok; output $10/MTok.
export const CATALOG = Object.freeze({ input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 });
const ORCHESTRATION = Object.freeze({ model: 'anthropic/claude-opus-5-5', thinking: 'medium', measuredUsdPerRun: 0.3806, measuredUsdPerRequest: 0.09515,
  source: 'a9r science orchestration (parallel-im-smoke; goal-science-09 COST-ESTIMATE.json)' });
const PER_RUN_CEILING = 80, RESERVE = 16, MAX_TURNS = 31, REPS = 2;
const goalWorkWorstMicros = Math.ceil((PER_RUN_CEILING - MAX_TURNS) * 3 * ORCHESTRATION.measuredUsdPerRequest * 1e6);
export const PRICE = Object.freeze({ inputNanoUsd: 4000, outputNanoUsd: 10000, goalWorkWorstMicros });
export const HOST = Object.freeze({ binding: CODE_TOOLS_ANTHROPIC_BINDING, qualification: CODE_TOOLS_QUALIFIED_ANTHROPIC,
  helperSha256: CODE_TOOLS_HELPER_SHA256, toolSha256: CODE_TOOLS_TOOL_SHA256, manifestPath: '07h/public/candidate-manifest.json',
  candidateRoot: '07h/candidate', retention: { scope: 'run-private', retainDays: 30, maxBytes: 32 * 1024 * 1024 }, price: PRICE });
const TOOL_CONTRACT = 'sandbox_exec(command only): one shell command per call in an isolated Linux container (Python 3.12, no network; loopback only; '
  + '1 CPU, 512 MB). Working directory /src = the tree (read-only); /tmp is writable (64 MB); HOME=/tmp, PYTHONPATH=/src. Per command <=20s; '
  + 'the result shown to you is one JSON object of at most 6 KiB (stdout first, then stderr; longer output is truncated; read files in ranges); '
  + 'keep each command under 8 KiB; one call per turn; at most 30 commands in total. Never use host, network, reference or peer context.';
const LIMITS_AUTHORITY = Object.freeze({ jobs: 1, jobTimeoutMs: 3_600_000, memoryMiB: 512, pids: 128, scratchMiB: 64, inputBytes: 8 * 1024 * 1024,
  outputBytes: 33_554_432, campaignRequests: PER_RUN_CEILING, outputTokensPerRequest: LIMITS.maxOutputTokens, campaignConcurrency: 1, trials: 1 });

function pinned(path) {
  const bytes = readFileSync(path);
  if (codeToolsSha256(bytes) !== PINNED[path]) fail(`pinned 07h input drift: ${path}`);
  return bytes;
}
function candidateFiles() {
  if (realpathSync(CANDIDATE) !== CANDIDATE) fail('candidate path alias');
  const paths = []; let excluded = 0;
  const walk = rel => {
    for (const e of readdirSync(join(CANDIDATE, rel), { withFileTypes: true })) {
      if (!/^[A-Za-z0-9_.-]+$/.test(e.name)) fail('candidate name');
      const name = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!/^tornado(?:\/[A-Za-z0-9_]+)*$/.test(name)) fail('candidate dir'); walk(name); continue; }
      if (!e.isFile()) fail('candidate non-file');
      if (/\.(?:key|crt|pem)$/i.test(name)) { excluded++; continue; } // never opened
      if (!/^(?:LICENSE|tornado\/(?:[A-Za-z0-9_]+\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:py|pyi|html|txt|csv|xml|gz|bz2|cfg|mo|po|typed))$/.test(name)) fail(`candidate file ${name}`);
      paths.push(name);
    }
  };
  walk('');
  if (paths.length !== 90 || excluded !== 2) fail('candidate census (expected 90 files, 2 excluded TLS fixtures)');
  return paths.sort().map(path => {
    const p = join(CANDIDATE, path), s = lstatSync(p);
    if (!s.isFile() || s.nlink !== 1) fail('candidate file kind');
    const bytes = readFileSync(p);
    return { path, bytes, mode: s.mode & 0o111 ? 0o555 : 0o444 };
  });
}

export function buildPilot() {
  const original = JSON.parse(pinned(`${R}/runtime/inputs/packet-B30.json`).toString('utf8'));
  const schemaBytes = pinned(`${R}/runtime/inputs/task/ANSWER-SCHEMA.json`);
  if (original.answerSchema !== schemaBytes.toString('utf8')) fail('packet answer schema differs from ANSWER-SCHEMA.json');
  // Same task text and answer schema as 07h-claude-v1 B30; only the tool contract states this sandbox's limits.
  const packetText = canonical({ answerSchema: original.answerSchema, task: original.task, toolContract: TOOL_CONTRACT }) + '\n';
  const candidates = candidateFiles();
  const manifest = { schema: 'code-tools-input-v1', fileCount: candidates.length,
    files: candidates.map(f => ({ path: f.path, bytes: f.bytes.length, sha256: codeToolsSha256(f.bytes), mode: f.mode })) };
  const files = new Map();
  const add = (path, bytes) => { if (files.has(path)) fail(`duplicate ${path}`); files.set(path, Buffer.from(bytes)); };
  add('07h/public/packet-B30-v2.json', packetText);
  add('07h/public/ANSWER-SCHEMA.json', schemaBytes);
  add(HOST.manifestPath, json(manifest));
  for (const f of candidates) add(`${HOST.candidateRoot}/${f.path}`, f.bytes);
  const qualification = readFileSync(join(checkout, 'docs/qualification/QUALIFICATION-20261202.json'));
  verifyCodeToolsQualificationDocument(qualification);
  add('QUALIFICATION-20261202.json', qualification);
  add('work/run.py', '# Code-tools v2: no runner is executed. The paid lane is the host sandbox_exec loop; this file only satisfies the native plan input set.\n');
  const task = { id: 'code-python-07h', kind: 'code-packet', packetPath: '07h/public/packet-B30-v2.json', packetSha256: codeToolsSha256(packetText),
    answerSchemaPath: '07h/public/ANSWER-SCHEMA.json', answerSchemaSha256: codeToolsSha256(schemaBytes), candidateManifestSha256: codeToolsInputManifestSha256(manifest) };
  const protocol = { kind: 'code-tools-v1', limits: LIMITS, resultRule: 'code-tools-trial-terminal-v1', retentionRule: 'goal-paid-tools-v1' };
  const table = compileScienceCodeToolsShardTableV2({ ...protocol, tableId: TABLE_ID, approvalId: APPROVAL_ID, profiles: [PROFILE], tasks: [task],
    structures: ['S0'], repetitions: REPS, seed: 70701, perRunRequestCeiling: PER_RUN_CEILING, orchestrationReserve: RESERVE });
  if (!table.ok) fail(`table refused: ${table.code}`);
  const sources = [{ path: task.packetPath, bytes: Buffer.from(packetText), sha256: task.packetSha256 },
    { path: task.answerSchemaPath, bytes: schemaBytes, sha256: task.answerSchemaSha256 }];
  const candidatePaths = candidates.map(f => `${HOST.candidateRoot}/${f.path}`);
  const shards = [];
  for (const sealed of table.shards) {
    const n = String(sealed.index).padStart(3, '0'), planPath = `work/s${n}/PLAN.json`, testPath = `work/s${n}/test.py`;
    const plan = compileScienceCodeToolsShardPlanV2(table, sealed.index, sources, { requestLimit: PER_RUN_CEILING, requestsUsed: 0, generationsUsed: 0,
      generationLimit: 3, goalHeadroomRequests: RESERVE, plannedGenerations: 1 });
    if (!plan.ok) fail(`shard ${sealed.index} plan refused: ${plan.code}`);
    const inputPaths = [planPath, 'work/run.py', testPath, task.packetPath, task.answerSchemaPath, HOST.manifestPath, ...candidatePaths];
    const turnTokens = LIMITS.maxContextTokens + LIMITS.maxOutputTokens;
    const native = { schema: 'goal-campaign-native-plan-v1', campaign: { schema: 'goal-campaign-plan-v1', inputPaths, profiles: [PROFILE],
      cells: [{ id: '07h-s0', task: task.id, taskKind: 'code', structure: 'S0', repeats: 1, requestsPerTrial: plan.totals.maxModelTurns,
        tokensPerTrial: plan.totals.maxModelTurns * turnTokens, toolsPerTrial: 30, secondsPerTrial: 3500,
        agents: plan.frames.map(f => ({ id: f.role, role: f.role, after: f.handoffsFrom, profileId: PROFILE.id, requests: f.maxModelTurns,
          tools: f.toolSlots, tokens: f.maxModelTurns * turnTokens, seconds: 3500 })) }],
      protocol: { seed: String(sealed.seed), trialOrder: ['07h-s0-r1'], trialsPerJob: 1, concurrency: 1, scorerPath: testPath,
        primaryScore: '07h-primary-defect-credit (post-hoc execution scoring, tools/release/score-code-tools-07h.mjs)',
        secondaryScore: 'none', formatFailure: 'format-failure', infrastructureFailure: 'infra', dataDisclosure: `public 07h packet/schema/candidate; table ${table.tableSha256} shard ${sealed.index}/${table.shards.length}`,
        tokenAccounting: 'input-output-cache', unknown: 'stop-without-retry', replay: 'forbidden' } },
      sdkOptions: [{ profileId: PROFILE.id, maxTokens: LIMITS.maxOutputTokens, temperature: { kind: 'omitted' } }] };
    const nativeText = json(native);
    add(planPath, nativeText);
    const pins = Object.fromEntries([[task.packetPath, task.packetSha256], [task.answerSchemaPath, task.answerSchemaSha256],
      [HOST.manifestPath, codeToolsSha256(files.get(HOST.manifestPath))], ['work/run.py', codeToolsSha256(files.get('work/run.py'))]]);
    const test = ['import hashlib, json',
      `plan = json.load(open(${JSON.stringify(planPath)}))`,
      'assert plan["schema"] == "goal-campaign-native-plan-v1"',
      `assert plan["campaign"]["profiles"] == ${JSON.stringify([PROFILE])}`,
      `assert plan["sdkOptions"][0]["maxTokens"] == ${LIMITS.maxOutputTokens}`,
      `assert ${JSON.stringify(`${table.tableSha256} shard ${sealed.index}/${table.shards.length}`)} in plan["campaign"]["protocol"]["dataDisclosure"]`,
      `PINS = ${JSON.stringify(pins)}`,
      'for p, h in PINS.items(): assert hashlib.sha256(open(p, "rb").read()).hexdigest() == h, p',
      `manifest = json.load(open(${JSON.stringify(HOST.manifestPath)}))`,
      `assert manifest["fileCount"] == ${candidates.length}`,
      `for f in manifest["files"]: assert hashlib.sha256(open(${JSON.stringify(HOST.candidateRoot + '/')} + f["path"], "rb").read()).hexdigest() == f["sha256"], f["path"]`,
      `print("${TABLE_ID} shard ${sealed.index} integrity PASS")`, ''].join('\n');
    add(testPath, test);
    const requestPlan = { ...protocol, approvalId: plan.approvalId, structure: 'S0', profile: PROFILE, task, goalHeadroomRequests: RESERVE,
      generationLimit: 3, plannedGenerations: 1, shard: plan.shard, host: HOST };
    const definition = { schemaVersion: 1, name: `${TABLE_ID}-s${n}`, defaults: { maxRuntimeMs: 900000 },
      executionProfiles: { 'code-pilot-orchestration-opus-medium': Object.fromEntries(['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge']
        .map(role => [role, { model: ORCHESTRATION.model, thinking: ORCHESTRATION.thinking }])) },
      defaultExecutionProfile: 'code-pilot-orchestration-opus-medium',
      goal: { objective: `Code-tools pilot ${TABLE_ID} (table ${table.tableSha256.slice(0, 12)}) shard ${sealed.index}/${table.shards.length}: claude-sonnet-5-5 effort high, `
        + `07h x S0 one trial, B30 (at most ${plan.totals.maxModelTurns} paid model turns, 30 sandbox_exec calls). A pilot, not a scientific result. UNKNOWN is never retried. `
        + `The workspace kit is complete and hash-pinned by SHARD-PLAN.json: ${planPath}, work/run.py, ${testPath} and the 07h inputs are already in place. `
        + `Change no file (zero writes). The only required source is ${testPath}: read it to EOF, then finish. Do not read any other path; the oracle checks the plan and source pins itself.`,
        criteria: [{ id: 'shard-integrity', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
          subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', testPath], timeoutMs: 60000 } } }],
        limits: { requests: PER_RUN_CEILING, generations: 3 },
        // W = the kit files plus packet/schema/manifest (the policy requires these admitted as W); R = the 90-file candidate tree
        // (read-only references). Writable scope is observed byte-for-byte before consent and is bounded by the Goal JSON limit (256 KiB).
        authority: { allowedPaths: inputPaths.slice(0, 6), referencePaths: inputPaths.slice(6), protectedPaths: [],
          allowedEffects: ['read', 'candidate-write', 'verify', 'workflow-create', 'execute-offline', 'request-benchmark'],
          execution: { profile: 'campaign-python-v1', imageId: CODE_TOOLS_IMAGE_ID, planPath, runnerPath: 'work/run.py', offlineTestPath: testPath,
            paidApproval: 'required', limits: LIMITS_AUTHORITY, requestPlan } } } };
    parseGoalWorkflowSpec(JSON.parse(JSON.stringify(definition)));
    const defPath = `shards/${TABLE_ID}-s${n}.json`;
    add(defPath, json(definition));
    const pin = path => ({ path, sha256: codeToolsSha256(files.get(path)) });
    shards.push({ index: sealed.index, repetition: sealed.repetition, seed: sealed.seed, approvalId: sealed.approvalId, profileId: sealed.profileId,
      taskId: sealed.taskId, structure: sealed.structure, maxModelTurns: sealed.maxModelTurns, toolSlots: sealed.toolSlots, roleFrames: sealed.roleFrames,
      planSha256: plan.planSha256, goalDefinition: pin(defPath), nativePlan: pin(planPath), oracleTest: pin(testPath), packet: pin(task.packetPath),
      answerSchema: pin(task.answerSchemaPath), candidateManifest: pin(HOST.manifestPath) });
  }
  const shardPlan = { schema: 'science-shard-plan-v2', generatedBy: 'tools/pilot/prepare-goal-codetools.mjs (no model calls)', modelCalls: 0,
    qualification: { path: 'QUALIFICATION-20261202.json', sha256: CODE_TOOLS_QUALIFIED_ANTHROPIC.sha256 },
    parameters: { perRunRequestCeiling: PER_RUN_CEILING, campaignConcurrency: 1 }, table, tableSha256: table.tableSha256, shards };
  add('SHARD-PLAN.json', json(shardPlan));
  // ---- Cost: expected from the 07h-claude-v1 measurement, worst from the request caps (separately).
  const price = codeToolsPrice({ limits: LIMITS }, 'S0', HOST);
  const cost = costEstimate(price, table);
  add('COST-ESTIMATE.json', json(cost));
  add('PRICES.json', json({ schema: 'code-tools-pilot-prices-v1', sdkCatalogUsdPerMillion: CATALOG, source: 'pi-ai dist/providers/data/anthropic.json chat:claude-sonnet-5-5 (local SDK catalog, not an OAuth quote or invoice)',
    boundRatesNanoUsdPerToken: { input: PRICE.inputNanoUsd, output: PRICE.outputNanoUsd, rule: 'input = max(2 x input, cacheWrite, cacheRead); output = output' },
    orchestration: ORCHESTRATION }));
  add('REQUESTED-TABLE.json', json({ task: 'code-python-07h', profile: PROFILE, structure: 'S0', repetitions: REPS, toolSlotsPerTrial: 30,
    maxModelTurnsPerTrial: MAX_TURNS, maxModelTurnsTotal: MAX_TURNS * REPS, binding: HOST.binding, qualificationSha256: CODE_TOOLS_QUALIFIED_ANTHROPIC.sha256,
    status: 'admissible-after-owner-consent', scoring: '07h execution scoring (tools/release/score-code-tools-07h.mjs)', inputsStaged: true }));
  add('.gitignore', '.pi/\n');
  return { files, table, shardPlan, cost };
}

// 07h-claude-v1 measured B30 candidate cost (Claude Code CLI report, Sonnet 5.5 xhigh): RESULT.md "후보 평균 $2.28".
const MEASURED_B30_USD = 2.28;
function costEstimate(price, table) {
  const runs = table.shards.length, turnWorstUsd = price.turnWorstMicros / 1e6, paidWorstRun = price.trialWorstMicros / 1e6;
  const orchestrationExpected = ORCHESTRATION.measuredUsdPerRun * 1.5;
  return { schema: 'code-tools-pilot-cost-v1', runs, billableRequestsSent: 0, currency: 'USD', notInvoice: true,
    expected: { basis: '07h-claude-v1 measured B30 candidate mean (Claude Code CLI, Sonnet 5.5 xhigh, 3 trials: $2.28) per trial; orchestration = a9r measured $0.3806/run x1.5. Different effort (high vs xhigh) and transport; a reference, not a bound.',
      paidPerTrialUsd: MEASURED_B30_USD, orchestrationPerRunUsd: round(orchestrationExpected), totalUsd: round(runs * (MEASURED_B30_USD + orchestrationExpected)) },
    worst: { basis: `request caps: ${MAX_TURNS} model turns x (${LIMITS.maxContextTokens} input tokens x $${price.inputNanoUsd / 1000}/MTok + ${LIMITS.maxOutputTokens} output tokens x $${price.outputNanoUsd / 1000}/MTok) `
        + `+ Goal work (${PER_RUN_CEILING} - ${MAX_TURNS}) requests x 3 x measured $${ORCHESTRATION.measuredUsdPerRequest}/request; serial, no retry`,
      perTurnUsd: round(turnWorstUsd), paidPerTrialUsd: round(paidWorstRun), goalWorkPerRunUsd: round(PRICE.goalWorkWorstMicros / 1e6),
      perRunUsd: round(price.runWorstMicros / 1e6), totalUsd: round(runs * price.runWorstMicros / 1e6) },
    recommendedStopLineUsd: 30,
    time: { perRunExpectedMinutes: 20, perRunDeadlineMinutes: 60, basis: '07h-claude-v1 B30 call ~13 min + orchestration ~4 min; the Goal job deadline is 60 min' } };
}
const round = n => Math.round(n * 1e6) / 1e6;

export async function consentPreview(workspace) {
  const plan = await readGoalCampaignPlan(join(workspace, 'SHARD-PLAN.json'));
  if (!goalCampaignCodeToolsQualified(plan.shards)) fail('pilot shards are not the qualified live binding');
  const terms = { stopLineMicros: 30_000_000, perRunCeiling: PER_RUN_CEILING, pin: 'preview (live pin recorded at launch)', launchFactsSha256: '0'.repeat(64) };
  const campaignText = formatGoalCampaignConsent(plan, terms, 110);
  const definition = JSON.parse(readFileSync(join(workspace, plan.shards[0].definitionPath), 'utf8'));
  const goalText = formatGoalExecutionConsent({ definition }, 110);
  return { plan, text: ['# Consent preview (generated offline; the live screen adds the pin, sign-in and launch facts)', '',
    '## Campaign screen (`/workflow goal campaign SHARD-PLAN.json --stop-line 30`)', '', '```text', campaignText, '```', '',
    '## One shard Goal consent (answered by the campaign confirm, shown for review)', '', '```text', goalText, '```', ''].join('\n') };
}

function writeAll(workspace, files) {
  for (const [rel, bytes] of files) {
    const path = join(workspace, rel);
    mkdirSync(dirname(path), { recursive: true, mode: 0o755 });
    writeFileSync(path, bytes, { flag: 'wx', mode: 0o644 });
    chmodSync(path, 0o644);
  }
}
const OLD_SYNTHETIC = ['CONSENT-PREVIEW.md', 'COST-ESTIMATE.json', 'DEFINITION-PREVIEW.json', 'PRICES.json', 'REQUESTED-TABLE.json',
  'SYNTHETIC-ANSWER-SCHEMA.json', 'SYNTHETIC-MANIFEST.json', 'SYNTHETIC-PACKET.json', 'SYNTHETIC-SHARD-PLAN.json', 'candidate/arithmetic.py'];

async function main() {
  const mode = process.argv[2], workspace = process.argv[3] ?? PILOT_WORKSPACE;
  if (!['--create', '--verify'].includes(mode) || process.argv.length > 4) fail('usage: prepare-goal-codetools.mjs --create|--verify [workspace]');
  const { files, cost } = buildPilot();
  if (mode === '--create') {
    if (existsSync(workspace)) {
      // Only the earlier synthetic preview may be replaced (owner decision); anything else refuses.
      const present = [];
      const walk = rel => { for (const e of readdirSync(join(workspace, rel), { withFileTypes: true })) {
        const name = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(name); else present.push(name); } };
      walk('');
      if (present.some(p => !OLD_SYNTHETIC.includes(p))) fail('workspace exists with non-synthetic content; refusing to overwrite');
      for (const p of present) rmSync(join(workspace, p));
      if (existsSync(join(workspace, 'candidate'))) rmSync(join(workspace, 'candidate'), { recursive: true });
      chmodSync(workspace, 0o755);
    } else mkdirSync(workspace, { mode: 0o755 });
    writeAll(workspace, files);
    const preview = await consentPreview(workspace);
    writeFileSync(join(workspace, 'CONSENT-PREVIEW.md'), preview.text, { flag: 'wx', mode: 0o644 });
    const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: '/usr/bin:/bin', HOME: workspace, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    if (!existsSync(join(workspace, '.git'))) git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=code-pilot', '-c', 'user.email=code-pilot@localhost', 'commit', '-q', '-m', `${TABLE_ID}: real 07h pilot kit (offline-generated)`);
  }
  // --verify (also after --create): every derived byte, file modes, campaign admission and consent preview.
  for (const [rel, bytes] of files) {
    const path = join(workspace, rel), s = lstatSync(path);
    if (!s.isFile() || s.nlink !== 1 || (s.mode & 0o777) !== 0o644 || !readFileSync(path).equals(bytes)) fail(`pilot file drift: ${rel}`);
  }
  const preview = await consentPreview(workspace);
  if (readFileSync(join(workspace, 'CONSENT-PREVIEW.md'), 'utf8') !== preview.text) fail('consent preview drift');
  console.log(JSON.stringify({ workspace, offlinePlan: 'verified', tableId: preview.plan.tableId, tableSha256: preview.plan.tableSha256,
    shards: preview.plan.runs, files: files.size + 1, costExpectedUsd: cost.expected.totalUsd, costWorstUsd: cost.worst.totalUsd,
    binding: HOST.binding, qualificationSha256: CODE_TOOLS_QUALIFIED_ANTHROPIC.sha256 }));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`Code-tools pilot refused: ${String(error?.message ?? error).slice(0, 300)}`); process.exitCode = 1; });
}
