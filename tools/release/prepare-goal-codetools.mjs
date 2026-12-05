#!/usr/bin/env node
// 07h code-tools v2 main/smoke kit. The seeded compiler fixes ordering and --verify re-derives bytes.
// No model, network or Docker effect. The TLS key/certificate fixtures are excluded without being opened.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODE_TOOLS_ANTHROPIC_BINDING, CODE_TOOLS_B100_STORE_BYTES, CODE_TOOLS_HELPER_SHA256, CODE_TOOLS_IMAGE_ID, CODE_TOOLS_QUALIFIED_ANTHROPIC, CODE_TOOLS_TOOL_SHA256,
  codeToolsPrice, codeToolsSha256, verifyCodeToolsQualificationDocument } from '../../.tmp/unit/goal-execution-code-tools-contract.js';
import { codeToolsInputManifestSha256 } from '../../.tmp/unit/goal-execution-code-tools-docker.js';
import { compileScienceCodeToolsShardTableV2, compileScienceCodeToolsShardPlanV2 } from '../../.tmp/unit/goal-execution-science-shard-table.js';
import { assertGoalCampaignCodeToolsApproval, formatGoalCampaignConsent, goalCampaignCodeToolsQualified, readGoalCampaignPlan } from '../../.tmp/unit/goal-campaign.js';
import { formatGoalExecutionConsent } from '../../.tmp/unit/goal-consent-summary.js';
import { parseGoalWorkflowSpec } from '../../.tmp/unit/goal-workflow-schema.js';
import { SCIENCE_CODE_TOOLS_CONTEXT_BYTES, SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES, SCIENCE_CODE_TOOLS_B100_SLOTS, SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES,
  SCIENCE_CODE_TOOLS_B100_JOB_MS, SCIENCE_CODE_TOOLS_B100_REQUEST_CEILING, SCIENCE_CODE_TOOLS_B100_STOP_LINE_USD,
  SCIENCE_CODE_TOOLS_B100_RERUN_STOP_LINE_USD, SCIENCE_CODE_TOOLS_USAGE_DELTA, SCIENCE_CODE_TOOLS_WATCHDOG_GRACE_MS, isScienceCodeToolsStructure, scienceCodeToolsSlots } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { codeToolsApprovalRecord } from '../../.tmp/unit/goal-code-tools-campaign-authority.js';
import { CODE_TOOLS_ANTHROPIC_MODELS, CODE_TOOLS_QUALIFICATION_PINS } from '../../.tmp/unit/goal-code-tools-qualification-pins.js';
import { MAIN_CATALOG, mainBoundRates, mainCostEstimate } from './code-main-07h-cost.mjs';
import { b100CostEstimate } from './code-main-07h-b100-cost.mjs';
import { b100RerunCostEstimate } from './code-main-07h-b100-rerun-cost.mjs';

const checkout = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
// Earlier pilot workspaces are consumed evidence. New workspace creation is create-only.
export const SMOKE_CONFIG = Object.freeze({ workspace: join(homedir(), 'goal-code-smoke-01'), tableId: 'code-smoke-07h-01',
  structures: Object.freeze(['S0', 'M0', 'FR', 'CP']), repetitions: 1 });
export const MAIN_CONFIG = Object.freeze({ workspace: join(homedir(), 'goal-code-main-01'), tableId: 'code-main-07h-01',
  structures: Object.freeze(['S0', 'M0']), repetitions: 3, stopLineUsd: 60 });
export const B100_CONFIG = Object.freeze({ ...MAIN_CONFIG, workspace: join(homedir(), 'goal-code-main-b100-01'), tableId: 'code-main-07h-b100-01',
  stopLineUsd: SCIENCE_CODE_TOOLS_B100_STOP_LINE_USD });
// Rerun of the three b100-01 S0 trials the old 1-byte-1-token context guard stopped (shards 4, 5, 8): same limits plus the opt-in
// usage-delta guard. Distinct profile ids give exactly one shard per replaced trial (same model and effort).
export const B100_RERUN_CONFIG = Object.freeze({ workspace: join(homedir(), 'goal-code-main-b100-02'), tableId: 'code-main-07h-b100-02',
  structures: Object.freeze(['S0']), repetitions: 1, stopLineUsd: SCIENCE_CODE_TOOLS_B100_RERUN_STOP_LINE_USD,
  sources: Object.freeze({ 'opus55-high': 4, 'sonnet55-high': 5, 'sonnet55-high-2': 8 }) });
const fixedB100 = tableId => [B100_CONFIG.tableId, B100_RERUN_CONFIG.tableId].includes(tableId);
const B100_PENDING = 'PENDING — not approved. Owner must confirm the exact table, stop line and costs before issuing an approval candidate.';
export const MAIN_APPROVED_BY = 'owner 2026-12-03 (A안 18회, 예상 $30~50, 중지선 $60)';
import { CODE_TOOLS_07H_ROOT as R } from './code-tools-07h-fixtures.mjs';
const PINNED = Object.freeze({
  [`${R}/runtime/inputs/packet-B30.json`]: '6f3d2e535032962d98c7e8f2ba640b4150ceffb697d78e462105a339c8133b2d',
  [`${R}/runtime/inputs/packet-B100.json`]: '6ca7b33f8a44b51a2f1cb5a0565f701cef7a2e3c3536f9bdadfb08015e97d056',
  [`${R}/runtime/inputs/task/ANSWER-SCHEMA.json`]: '92222f8e270e2866cb829179cf773a4d2bcc2e898885327de945ed70ccd7b180',
});
const CANDIDATE = `${R}/runtime/inputs/candidate`;
const json = v => JSON.stringify(v, null, 1) + '\n';
const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v);
const fail = message => { throw new Error(message); };

// Generation is not approval. Release needs the exact owner record.
export const PROFILE = Object.freeze({ id: 'sonnet55-high', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'high' });
// 1M catalog window minus 64k output. Context wire bytes and decoded input estimate are independent guards.
export const LIMITS = Object.freeze({ maxContextBytes: SCIENCE_CODE_TOOLS_CONTEXT_BYTES, maxInitialContextBytes: 144 * 1024, maxContextTokens: 936_000,
  maxHandoffBytesPerEdge: 65536, maxAssistantToolBytes: 400 * 1024, maxToolResultBytes: SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES, framingReserveBytes: 16384,
  maxOutputTokens: 64000, maxRoleOutputBytes: 262144 });
// SDK catalog (pi-ai anthropic.json claude-sonnet-5-5): $2 in / $10 out / $0.2 cacheRead / $2.5 cacheWrite per MTok.
// Effective bound rates: input max(2 x input, cacheWrite, cacheRead) = $4/MTok; output $10/MTok.
export const CATALOG = Object.freeze({ input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 });
const ORCHESTRATION = Object.freeze({ model: 'anthropic/claude-opus-5-5', thinking: 'medium', measuredUsdPerRun: 0.3806, measuredUsdPerRequest: 0.09515,
  source: 'a9r science orchestration (parallel-im-smoke; goal-science-09 COST-ESTIMATE.json)' });
const PER_RUN_CEILING = 80, RESERVE = 16;
const RATES = Object.freeze({ inputNanoUsd: 4000, outputNanoUsd: 10000 });
const hostForTurns = (turns, qualification = CODE_TOOLS_QUALIFIED_ANTHROPIC, rates = RATES, ceiling = PER_RUN_CEILING) => ({ binding: CODE_TOOLS_ANTHROPIC_BINDING, qualification,
  helperSha256: CODE_TOOLS_HELPER_SHA256, toolSha256: CODE_TOOLS_TOOL_SHA256, manifestPath: '07h/public/candidate-manifest.json',
  candidateRoot: '07h/candidate', retention: { scope: 'run-private', retainDays: 30, maxBytes: ceiling === PER_RUN_CEILING ? 256 * 1024 * 1024 : CODE_TOOLS_B100_STORE_BYTES },
  price: { ...rates, goalWorkWorstMicros: Math.ceil((ceiling - turns) * 3 * ORCHESTRATION.measuredUsdPerRequest * 1e6) } });
const HOST = hostForTurns(31);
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

export function readQualification(model) {
  const pin = CODE_TOOLS_QUALIFICATION_PINS[model];
  if (!pin) fail(`qualification missing or not reviewed/allowlisted for ${model}; run the fixed probe, then commit its document and exact SHA-256 pin`);
  const at = join(checkout, pin.path);
  if (!existsSync(at) || realpathSync(at) !== at || !lstatSync(at).isFile()) fail(`qualification document missing or aliased for ${model}: ${pin.path}`);
  const bytes = readFileSync(at), qualification = verifyCodeToolsQualificationDocument(bytes, model);
  return { bytes, qualification, path: basename(pin.path) };
}

export function buildPilot({ tableId = SMOKE_CONFIG.tableId, structures = SMOKE_CONFIG.structures, repetitions = SMOKE_CONFIG.repetitions } = {}) {
  const rerun = tableId === B100_RERUN_CONFIG.tableId, b100 = rerun || tableId === B100_CONFIG.tableId, main = b100 || tableId === MAIN_CONFIG.tableId;
  const geometry = rerun ? B100_RERUN_CONFIG : MAIN_CONFIG;
  if (main && (canonical(structures) !== canonical(geometry.structures) || repetitions !== geometry.repetitions)) fail('main campaign geometry is fixed');
  const limits = b100 ? { ...LIMITS, toolBudget: SCIENCE_CODE_TOOLS_B100_SLOTS, maxContextBytes: SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES,
    ...(rerun ? { contextEstimate: SCIENCE_CODE_TOOLS_USAGE_DELTA } : {}) } : LIMITS;
  const slots = scienceCodeToolsSlots(limits), condition = `B${slots}`, packetPath = `07h/public/packet-${condition}-v2.json`;
  const ceiling = b100 ? SCIENCE_CODE_TOOLS_B100_REQUEST_CEILING : PER_RUN_CEILING;
  const authorityLimits = b100 ? { ...LIMITS_AUTHORITY, jobTimeoutMs: SCIENCE_CODE_TOOLS_B100_JOB_MS, campaignRequests: ceiling } : LIMITS_AUTHORITY;
  const trialSeconds = b100 ? authorityLimits.jobTimeoutMs / 1000 - 100 : 3500;
  const profiles = rerun ? Object.keys(B100_RERUN_CONFIG.sources).map(id => ({ ...PROFILE, id, model: `claude-${id.slice(0, id.indexOf('55'))}-5-5` }))
    : main ? CODE_TOOLS_ANTHROPIC_MODELS.map(model => ({ ...PROFILE, model, id: `${model.split('-')[1]}55-high` })) : [PROFILE];
  const quals = new Map(profiles.map(p => [p.model, readQualification(p.model)]));
  const hostFor = (turns, model) => hostForTurns(turns, quals.get(model).qualification, main ? mainBoundRates(model) : RATES, ceiling);
  if (!/^[a-z0-9][a-z0-9.-]{0,47}$/.test(tableId) || !structures.length || new Set(structures).size !== structures.length
    || !structures.every(isScienceCodeToolsStructure) || !Number.isSafeInteger(repetitions) || repetitions < 1) fail('bad table configuration');
  const approvalId = `${tableId}:owner-record-required`;
  const original = JSON.parse(pinned(`${R}/runtime/inputs/packet-${condition}.json`).toString('utf8'));
  const schemaBytes = pinned(`${R}/runtime/inputs/task/ANSWER-SCHEMA.json`);
  if (original.answerSchema !== schemaBytes.toString('utf8')) fail('packet answer schema differs from ANSWER-SCHEMA.json');
  // 07h condition verbatim, except the real one-call-per-turn and command-size constraints.
  const ending = `at most ${slots} commands in total.`;
  if (!original.toolContract.includes(ending)) fail('packet tool budget drift');
  const toolContract = original.toolContract.replace(ending, `commands are at most 65536 UTF-8 bytes, one call per turn, ${ending}`);
  const packetText = canonical({ answerSchema: original.answerSchema, task: original.task, toolContract }) + '\n';
  const candidates = candidateFiles();
  const manifest = { schema: 'code-tools-input-v1', fileCount: candidates.length,
    files: candidates.map(f => ({ path: f.path, bytes: f.bytes.length, sha256: codeToolsSha256(f.bytes), mode: f.mode })) };
  const files = new Map();
  const add = (path, bytes) => { if (files.has(path)) fail(`duplicate ${path}`); files.set(path, Buffer.from(bytes)); };
  add(packetPath, packetText);
  add('07h/public/ANSWER-SCHEMA.json', schemaBytes);
  add(HOST.manifestPath, json(manifest));
  for (const f of candidates) add(`${HOST.candidateRoot}/${f.path}`, f.bytes);
  for (const q of quals.values()) add(q.path, q.bytes);
  add('work/run.py', '# Code-tools v2: no runner is executed. The paid lane is the host sandbox_exec loop; this file only satisfies the native plan input set.\n');
  const task = { id: 'code-python-07h', kind: 'code-packet', packetPath, packetSha256: codeToolsSha256(packetText),
    answerSchemaPath: '07h/public/ANSWER-SCHEMA.json', answerSchemaSha256: codeToolsSha256(schemaBytes), candidateManifestSha256: codeToolsInputManifestSha256(manifest) };
  const protocol = { kind: 'code-tools-v1', limits, resultRule: 'code-tools-trial-terminal-v1', retentionRule: 'goal-paid-tools-v1' };
  const table = compileScienceCodeToolsShardTableV2({ ...protocol, tableId, approvalId, profiles, tasks: [task],
    structures: [...structures], repetitions, seed: 70701, perRunRequestCeiling: ceiling, orchestrationReserve: RESERVE });
  if (!table.ok) fail(`table refused: ${table.code}`);
  const sources = [{ path: task.packetPath, bytes: Buffer.from(packetText), sha256: task.packetSha256 },
    { path: task.answerSchemaPath, bytes: schemaBytes, sha256: task.answerSchemaSha256 }];
  const candidatePaths = candidates.map(f => `${HOST.candidateRoot}/${f.path}`);
  const shards = [];
  for (const sealed of table.shards) {
    const n = String(sealed.index).padStart(3, '0'), planPath = `work/s${n}/PLAN.json`, testPath = `work/s${n}/test.py`;
    const plan = compileScienceCodeToolsShardPlanV2(table, sealed.index, sources, { requestLimit: ceiling, requestsUsed: 0, generationsUsed: 0,
      generationLimit: 3, goalHeadroomRequests: RESERVE, plannedGenerations: 1 });
    if (!plan.ok) fail(`shard ${sealed.index} plan refused: ${plan.code}`);
    const inputPaths = [planPath, 'work/run.py', testPath, task.packetPath, task.answerSchemaPath, HOST.manifestPath, ...candidatePaths];
    const turnTokens = LIMITS.maxContextTokens + LIMITS.maxOutputTokens;
    const cellId = `07h-${sealed.structure.toLowerCase()}`, profile = profiles.find(p => p.id === sealed.profileId);
    const native = { schema: 'goal-campaign-native-plan-v1', campaign: { schema: 'goal-campaign-plan-v1', inputPaths, profiles: [profile],
      cells: [{ id: cellId, task: task.id, taskKind: 'code', structure: sealed.structure, repeats: 1, requestsPerTrial: plan.totals.maxModelTurns,
        tokensPerTrial: plan.totals.maxModelTurns * turnTokens, toolsPerTrial: slots, secondsPerTrial: trialSeconds,
        agents: plan.frames.map(f => ({ id: f.role, role: f.role, after: f.handoffsFrom, profileId: profile.id, requests: f.maxModelTurns,
          tools: f.toolSlots, tokens: f.maxModelTurns * turnTokens, seconds: trialSeconds })) }],
      protocol: { seed: String(sealed.seed), trialOrder: [`${cellId}-r1`], trialsPerJob: 1, concurrency: 1, scorerPath: testPath,
        primaryScore: '07h-primary-defect-credit (post-hoc execution scoring, tools/release/score-code-tools-07h.mjs)',
        secondaryScore: 'none', formatFailure: 'format-failure', infrastructureFailure: 'infra', dataDisclosure: `public 07h packet/schema/candidate; table ${table.tableSha256} shard ${sealed.index}/${table.shards.length}`,
        tokenAccounting: 'input-output-cache', unknown: 'stop-without-retry', replay: 'forbidden' } },
      sdkOptions: [{ profileId: profile.id, maxTokens: LIMITS.maxOutputTokens, temperature: { kind: 'omitted' } }] };
    const nativeText = json(native);
    add(planPath, nativeText);
    const pins = Object.fromEntries([[task.packetPath, task.packetSha256], [task.answerSchemaPath, task.answerSchemaSha256],
      [HOST.manifestPath, codeToolsSha256(files.get(HOST.manifestPath))], ['work/run.py', codeToolsSha256(files.get('work/run.py'))]]);
    const test = ['import hashlib, json',
      `plan = json.load(open(${JSON.stringify(planPath)}))`,
      'assert plan["schema"] == "goal-campaign-native-plan-v1"',
      `assert plan["campaign"]["profiles"] == ${JSON.stringify([profile])}`,
      `assert plan["sdkOptions"][0]["maxTokens"] == ${LIMITS.maxOutputTokens}`,
      `assert ${JSON.stringify(`${table.tableSha256} shard ${sealed.index}/${table.shards.length}`)} in plan["campaign"]["protocol"]["dataDisclosure"]`,
      `PINS = ${JSON.stringify(pins)}`,
      'for p, h in PINS.items(): assert hashlib.sha256(open(p, "rb").read()).hexdigest() == h, p',
      `manifest = json.load(open(${JSON.stringify(HOST.manifestPath)}))`,
      `assert manifest["fileCount"] == ${candidates.length}`,
      `for f in manifest["files"]: assert hashlib.sha256(open(${JSON.stringify(HOST.candidateRoot + '/')} + f["path"], "rb").read()).hexdigest() == f["sha256"], f["path"]`,
      `print("${tableId} shard ${sealed.index} integrity PASS")`, ''].join('\n');
    add(testPath, test);
    const requestPlan = { ...protocol, approvalId: plan.approvalId, structure: sealed.structure, profile, task, goalHeadroomRequests: RESERVE,
      generationLimit: 3, plannedGenerations: 1, shard: plan.shard, host: hostFor(sealed.maxModelTurns, profile.model) };
    const definition = { schemaVersion: 1, name: `${tableId}-s${n}`, defaults: { maxRuntimeMs: 900000 },
      executionProfiles: { 'code-pilot-orchestration-opus-medium': Object.fromEntries(['goal.$planner', 'goal.$worker', 'goal.$verifier', 'goal.$synthesis', 'goal.$judge']
        .map(role => [role, { model: ORCHESTRATION.model, thinking: ORCHESTRATION.thinking }])) },
      defaultExecutionProfile: 'code-pilot-orchestration-opus-medium',
      goal: { objective: `Code-tools ${main ? 'main' : 'smoke'} ${tableId} (table ${table.tableSha256.slice(0, 12)}) shard ${sealed.index}/${table.shards.length}: ${profile.model} effort high, `
        + `07h x ${sealed.structure} one trial, ${condition} (at most ${plan.totals.maxModelTurns} paid model turns, ${slots} sandbox_exec calls). UNKNOWN is never retried. `
        + `The workspace kit is complete and hash-pinned by SHARD-PLAN.json: ${planPath}, work/run.py, ${testPath} and the 07h inputs are already in place. `
        + `Change no file (zero writes). The only required source is ${testPath}: read it to EOF, then finish. Do not read any other path; the oracle checks the plan and source pins itself.`,
        criteria: [{ id: 'shard-integrity', verifier: { kind: 'deterministic', producerId: 'command-exit-v1', target: 'candidate',
          subject: { resultSlot: 'result', artifact: 'control' }, config: { argv: ['/usr/bin/python3', '-I', '-S', testPath], timeoutMs: 60000 } } }],
        limits: { requests: ceiling, generations: 3 },
        // W = the kit files plus packet/schema/manifest (the policy requires these admitted as W); R = the 90-file candidate tree
        // (read-only references). Writable scope is observed byte-for-byte before consent and is bounded by the Goal JSON limit (256 KiB).
        authority: { allowedPaths: inputPaths.slice(0, 6), referencePaths: inputPaths.slice(6), protectedPaths: [],
          allowedEffects: ['read', 'candidate-write', 'verify', 'workflow-create', 'execute-offline', 'request-benchmark'],
          execution: { profile: 'campaign-python-v1', imageId: CODE_TOOLS_IMAGE_ID, planPath, runnerPath: 'work/run.py', offlineTestPath: testPath,
            paidApproval: 'required', limits: authorityLimits, requestPlan } } } };
    parseGoalWorkflowSpec(JSON.parse(JSON.stringify(definition)));
    const defPath = `shards/${tableId}-s${n}.json`;
    add(defPath, json(definition));
    const pin = path => ({ path, sha256: codeToolsSha256(files.get(path)) });
    shards.push({ index: sealed.index, repetition: sealed.repetition, seed: sealed.seed, approvalId: sealed.approvalId, profileId: sealed.profileId,
      taskId: sealed.taskId, structure: sealed.structure, maxModelTurns: sealed.maxModelTurns, toolSlots: sealed.toolSlots, roleFrames: sealed.roleFrames,
      planSha256: plan.planSha256, goalDefinition: pin(defPath), nativePlan: pin(planPath), oracleTest: pin(testPath), nativeRunner: pin('work/run.py'), packet: pin(task.packetPath),
      answerSchema: pin(task.answerSchemaPath), candidateManifest: pin(HOST.manifestPath) });
  }
  const qualifications = Object.fromEntries([...quals].map(([model, q]) => [model, { path: q.path, sha256: q.qualification.sha256 }]));
  const priceForShard = s => codeToolsPrice({ limits }, s.structure, hostFor(s.maxModelTurns, profiles.find(p => p.id === s.profileId).model));
  const minutes = { driverMinutes: authorityLimits.jobTimeoutMs / 60_000, watchdogMinutes: (authorityLimits.jobTimeoutMs + SCIENCE_CODE_TOOLS_WATCHDOG_GRACE_MS) / 60_000 };
  const cost = rerun ? b100RerunCostEstimate(table, limits, ORCHESTRATION, priceForShard, s => B100_RERUN_CONFIG.sources[s.profileId],
    { stopLineUsd: B100_RERUN_CONFIG.stopLineUsd, ...minutes })
    : b100 ? b100CostEstimate(table, limits, ORCHESTRATION, priceForShard, { stopLineUsd: B100_CONFIG.stopLineUsd, ...minutes })
    : main ? mainCostEstimate(table, limits, ORCHESTRATION, priceForShard) : costEstimate(table);
  add('COST-ESTIMATE.json', json(cost));
  // Historical generator identity is retained for byte-exact verification of existing plans.
  const shardPlan = { schema: 'science-shard-plan-v2', generatedBy: 'tools/pilot/prepare-goal-codetools.mjs (no model calls)', modelCalls: 0,
    ...(main ? { qualifications } : { qualification: qualifications[PROFILE.model] }),
    costEstimate: { path: 'COST-ESTIMATE.json', sha256: codeToolsSha256(files.get('COST-ESTIMATE.json')) },
    parameters: { perRunRequestCeiling: ceiling, campaignConcurrency: 1 }, table, tableSha256: table.tableSha256, shards };
  add('SHARD-PLAN.json', json(shardPlan));
  add('PRICES.json', json({ schema: 'code-tools-prices-v2', sdkCatalogUsdPerMillion: main ? MAIN_CATALOG : { [PROFILE.model]: CATALOG },
    source: 'pi-ai dist/providers/data/anthropic.json (local SDK catalog, not an OAuth quote or invoice)',
    boundRatesNanoUsdPerToken: Object.fromEntries(profiles.map(p => [p.model, hostFor(slots + 1, p.model).price])),
    inputRule: 'max over all tiers of (2 × input, cacheWrite, cacheRead)', orchestration: ORCHESTRATION }));
  add('REQUESTED-TABLE.json', json({ task: 'code-python-07h', profiles, tableId, structures: [...structures], repetitions, toolSlotsPerTrial: slots,
    maxModelTurnsTotal: table.totals.maxModelTurns, binding: HOST.binding, qualifications,
    status: b100 ? 'pending-owner-approval' : 'admissible-after-owner-consent', scoring: '07h execution scoring (tools/release/score-code-tools-07h.mjs)', inputsStaged: true }));
  add('.gitignore', '.pi/\n');
  return { files, table, shardPlan, cost };
}

function costEstimate(table) {
  const perShard = table.shards.map(({ structure, maxModelTurns: turns }) => {
    const p = codeToolsPrice({ limits: LIMITS }, structure, hostForTurns(turns));
    return { structure, turns, expectedLowUsd: round(.70 * turns / 31 + .34), expectedHighUsd: round(.93 * turns / 31 + .34),
      goalWorkWorstUsd: p.goalWorkWorstMicros / 1e6, worstUsd: p.runWorstMicros / 1e6 };
  });
  const sum = key => round(perShard.reduce((n, row) => n + row[key], 0));
  return { schema: 'code-tools-smoke-cost-v1', runs: perShard.length, billableRequestsSent: 0, currency: 'USD', notInvoice: true, perShard,
    expected: { basis: 'Pilot 06: Sonnet $0.70–0.93 / 31 turns, scaled by structure turn cap; Goal work $0.34/run, unscaled. Reference only: larger results can increase spend.',
      lowUsd: sum('expectedLowUsd'), totalUsd: sum('expectedHighUsd'), ownerPlanningRangeUsd: [5, 15] },
    worst: { basis: `T × (${LIMITS.maxContextTokens} input tokens × $4/MTok + ${LIMITS.maxOutputTokens} output tokens × $10/MTok) + `
      + `(${PER_RUN_CEILING} − T) Goal requests × 3 × measured $${ORCHESTRATION.measuredUsdPerRequest}/request. Goal part is a scenario, not a bound; physical retries not counted.`,
      perTurnUsd: 4.384, perRunUsd: Math.max(...perShard.map(row => row.worstUsd)), totalUsd: sum('worstUsd') },
    recommendedStopLineUsd: 30,
    time: { pilotObservedMinutes: [21, 22], perRunDriverDeadlineMinutes: 60, perRunCampaignWatchdogMinutes: 75 } };
}
const round = n => Math.round(n * 1e6) / 1e6;

export async function consentPreview(workspace, approved = false) {
  const plan = await readGoalCampaignPlan(join(workspace, 'SHARD-PLAN.json'));
  if (!goalCampaignCodeToolsQualified(plan.shards)) fail('pilot shards are not the qualified live binding');
  const b100 = fixedB100(plan.tableId), main = plan.tableId === MAIN_CONFIG.tableId;
  const stop = plan.tableId === B100_RERUN_CONFIG.tableId ? B100_RERUN_CONFIG.stopLineUsd : b100 ? B100_CONFIG.stopLineUsd : main ? MAIN_CONFIG.stopLineUsd : 30;
  const approval = main || b100 ? json(codeToolsApprovalRecord(plan, workspace, b100 ? B100_PENDING : MAIN_APPROVED_BY)) : undefined;
  const approvalSha256 = approved ? assertGoalCampaignCodeToolsApproval(plan, workspace) : main && approval ? codeToolsSha256(approval) : undefined;
  const terms = { stopLineMicros: stop * 1e6, perRunCeiling: plan.perRunCeiling, pin: 'offline preview (recorded at launch)',
    signIn: 'offline preview (observed at launch)', launchFactsSha256: '0'.repeat(64), approvalSha256 };
  const campaignText = formatGoalCampaignConsent(plan, terms, 110);
  const definition = JSON.parse(readFileSync(join(workspace, plan.shards[0].definitionPath), 'utf8'));
  const goalText = formatGoalExecutionConsent({ definition }, 110);
  return { plan, approval, campaignText, terms, text: ['# Consent preview (same body as live; session pin, sign-in, launch facts and binding digest change at launch)', '',
    ...(main ? ['Approval SHA-256 assumes the exact candidate bytes are installed in the checkout; generation is not consent.', ''] : []),
    ...(b100 ? ['Generation is not consent. Review the pending candidate; issue an executable record only after explicit owner approval.', ''] : []),
    `## Campaign screen (\`/workflow goal campaign SHARD-PLAN.json --stop-line ${stop}\`)`, '', '```text', campaignText, '```', '',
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
async function main() {
  const [mode, workspace = SMOKE_CONFIG.workspace, id, structureList, reps, ...extra] = process.argv.slice(2);
  if (!['--create', '--verify', '--approval-candidate'].includes(mode) || extra.length || !workspace.startsWith('/') || realpathSync(dirname(workspace)) !== dirname(workspace))
    fail('usage: prepare-goal-codetools.mjs --create|--verify [/absolute/workspace [table-id [structures [repetitions]]]] OR --approval-candidate /fixed/b100-workspace "owner YYYY-MM-DD (decision)"');
  const rerunWorkspace = workspace === B100_RERUN_CONFIG.workspace;
  const b100Workspace = rerunWorkspace || workspace === B100_CONFIG.workspace;
  const mainWorkspace = workspace === MAIN_CONFIG.workspace;
  const fixed = mainWorkspace || b100Workspace;
  const issuing = mode === '--approval-candidate';
  if (issuing ? (!b100Workspace || !/^owner \d{4}-\d{2}-\d{2} \(.+\)$/u.test(id ?? '') || structureList !== undefined || reps !== undefined)
    : fixed && (id !== undefined || structureList !== undefined || reps !== undefined)) fail('fixed campaign configuration / owner approval label required');
  if (!fixed && [MAIN_CONFIG.tableId, B100_CONFIG.tableId, B100_RERUN_CONFIG.tableId].includes(id)) fail('main campaign requires its fixed workspace');
  let config = rerunWorkspace ? B100_RERUN_CONFIG : b100Workspace ? B100_CONFIG : mainWorkspace ? MAIN_CONFIG : SMOKE_CONFIG;
  if (!fixed && mode === '--verify' && id === undefined) {
    const { table } = JSON.parse(readFileSync(join(workspace, 'SHARD-PLAN.json'), 'utf8'));
    if ([MAIN_CONFIG.tableId, B100_CONFIG.tableId, B100_RERUN_CONFIG.tableId].includes(table.tableId)) fail('main campaign requires its fixed workspace');
    config = table;
  }
  const { files, cost, table } = buildPilot({ tableId: issuing ? config.tableId : id ?? config.tableId, structures: structureList?.split(',') ?? config.structures,
    repetitions: reps === undefined ? config.repetitions : Number(reps) });
  if (mode === '--create') {
    mkdirSync(workspace, { mode: 0o755 }); // create-only; a consumed table is never rewritten
    writeAll(workspace, files);
    const preview = await consentPreview(workspace);
    if (preview.approval) writeFileSync(join(workspace, 'OWNER-APPROVAL-CANDIDATE.json'), preview.approval, { flag: 'wx', mode: 0o644 });
    writeFileSync(join(workspace, 'CONSENT-PREVIEW.md'), preview.text, { flag: 'wx', mode: 0o644 });
    const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: '/usr/bin:/bin', HOME: workspace, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    if (!existsSync(join(workspace, '.git'))) git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=code-pilot', '-c', 'user.email=code-pilot@localhost', 'commit', '-q', '-m', `${table.tableId}: 07h kit (offline-generated)`);
  }
  // --verify (also after --create): every derived byte, file modes, campaign admission and consent preview.
  for (const [rel, bytes] of files) {
    const path = join(workspace, rel), s = lstatSync(path);
    if (realpathSync(path) !== path || !s.isFile() || s.nlink !== 1 || (s.mode & 0o777) !== 0o644 || !readFileSync(path).equals(bytes)) fail(`pilot file drift: ${rel}`);
  }
  const preview = await consentPreview(workspace, mainWorkspace && mode === '--verify');
  if (preview.approval && readFileSync(join(workspace, 'OWNER-APPROVAL-CANDIDATE.json'), 'utf8') !== preview.approval) fail('approval candidate drift');
  const previewPath = join(workspace, 'CONSENT-PREVIEW.md');
  if (realpathSync(previewPath) !== previewPath || readFileSync(previewPath, 'utf8') !== preview.text) fail('consent preview drift');
  if (issuing) { process.stdout.write(json(codeToolsApprovalRecord(preview.plan, workspace, id))); return; }
  if (mode === '--verify') assertGoalCampaignCodeToolsApproval(preview.plan, workspace);
  console.log(JSON.stringify({ workspace, offlinePlan: 'verified', tableId: preview.plan.tableId, tableSha256: preview.plan.tableSha256,
    shardListSha256: preview.plan.shardListSha256, shards: preview.plan.runs, files: files.size + 1,
    costExpectedUsd: [cost.expected.lowUsd, cost.expected.totalUsd], costWorstUsd: cost.worst.totalUsd,
    approval: mode === '--verify' ? 'matched' : b100Workspace ? 'pending; not executable' : preview.approval ? 'candidate written; install exact bytes in docs/approvals before launch' : 'owner record required',
    binding: HOST.binding }));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`Code-tools pilot refused: ${String(error?.message ?? error).slice(0, 300)}`); process.exitCode = 1; });
}
