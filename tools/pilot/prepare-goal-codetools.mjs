#!/usr/bin/env node
// Fixed, non-runnable pilot proposal plus a synthetic v2 planning rehearsal. No legacy data is staged.
import { constants, mkdirSync, openSync, closeSync, readFileSync, lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CODE_TOOLS_HELPER_SHA256, CODE_TOOLS_TOOL_SHA256, CODE_TOOLS_IMAGE_ID, CODE_TOOLS_OFFLINE_BINDING,
  codeToolsConsentLines, codeToolsPrice, codeToolsSha256 } from '../../.tmp/unit/goal-execution-code-tools-contract.js';
import { codeToolsInputManifestSha256 } from '../../.tmp/unit/goal-execution-code-tools-docker.js';
import { compileScienceCodeToolsShardTableV2, compileScienceCodeToolsShardPlanV2 } from '../../.tmp/unit/goal-execution-science-shard-table.js';

const workspace = join(homedir(), 'goal-code-pilot-01');
const catalog = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
const price = { inputNanoUsd: 24_000, outputNanoUsd: 15_000, goalWorkWorstMicros: 20_000_000 };
const spec = { binding: CODE_TOOLS_OFFLINE_BINDING, helperSha256: CODE_TOOLS_HELPER_SHA256, toolSha256: CODE_TOOLS_TOOL_SHA256,
  manifestPath: 'SYNTHETIC-MANIFEST.json', candidateRoot: 'candidate', retention: { scope: 'run-private', retainDays: 7, maxBytes: 32 * 1024 * 1024 }, price };
const candidate = 'def double(value: int) -> int:\n    return value + value\n';
const file = { path: 'arithmetic.py', bytes: Buffer.byteLength(candidate), sha256: codeToolsSha256(candidate), mode: 0o444 };
const manifest = { schema: 'code-tools-input-v1', fileCount: 1, files: [file] };
const json = v => JSON.stringify(v, null, 2) + '\n';
const formats = {
  'SYNTHETIC-PACKET.json': json({ task: 'Read the arithmetic example and return {"result": 8} for double(4).' }),
  'SYNTHETIC-ANSWER-SCHEMA.json': json({ type: 'object', required: ['result'], properties: { result: { const: 8 } }, additionalProperties: false }),
  'SYNTHETIC-MANIFEST.json': json(manifest),
  'candidate/arithmetic.py': candidate,
};
const sources = ['SYNTHETIC-PACKET.json', 'SYNTHETIC-ANSWER-SCHEMA.json'].map(path => ({ path, bytes: Buffer.from(formats[path]), sha256: codeToolsSha256(formats[path]) }));
const [packet, schema] = sources;
const task = { id: 'synthetic-arithmetic', kind: 'code-packet', packetPath: packet.path, packetSha256: packet.sha256,
  answerSchemaPath: schema.path, answerSchemaSha256: schema.sha256, candidateManifestSha256: codeToolsInputManifestSha256(manifest) };
const profile = { id: 'sonnet55-high', provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'high' };
const limits = { maxContextBytes: 196608, maxInitialContextBytes: 8192, maxContextTokens: 196608, maxHandoffBytesPerEdge: 4096,
  maxAssistantToolBytes: 2048, maxToolResultBytes: 4096, framingReserveBytes: 4096, maxOutputTokens: 8192, maxRoleOutputBytes: 32768 };
const params = { tableId: 'code-pilot-synthetic-01', approvalId: 'unapproved-proposal', kind: 'code-tools-v1', resultRule: 'code-tools-trial-terminal-v1',
  retentionRule: 'goal-paid-tools-v1', limits, profiles: [profile], tasks: [task], structures: ['S0'], repetitions: 2,
  seed: 70701, perRunRequestCeiling: 47, orchestrationReserve: 16 };
const table = compileScienceCodeToolsShardTableV2(params);
if (!table.ok) throw new Error('synthetic table refused');
const budget = { requestLimit: 47, requestsUsed: 0, goalHeadroomRequests: 16, generationLimit: 1, generationsUsed: 0, plannedGenerations: 1 };
const proposals = table.shards.map(s => compileScienceCodeToolsShardPlanV2(table, s.index, sources, budget));
if (!proposals.every(p => p.ok)) throw new Error('synthetic shard plan refused');
const computed = codeToolsPrice({ limits }, 'S0', spec);
const modelTurnsUsd = table.totals.maxModelTurns * computed.turnWorstMicros / 1e6;
const withGoalUsd = proposals.length * computed.runWorstMicros / 1e6;
const costs = { schema: 'code-tools-pilot-cost-proposal-v1', billableRequestsSent: 0, approved: false, currency: 'USD',
  sdkCatalogUsdPerMillion: catalog, ratesUsed: price, nominalCatalogOnly: true,
  reserveIsAssumption: true, modelTurnCount: 62, modelTurnsUsd, withGoalUsd,
  note: 'Hypothetical policy envelope for the slot geometry, not an invoice, subscription quote, or enforced authorization ceiling.' };
const requested = { task: 'code-python-07h', profile, structure: 'S0', repetitions: 2, toolSlotsPerTrial: 30, maxModelTurnsPerTrial: 31,
  maxModelTurnsTotal: 62, status: 'not-admitted', dispatch: false, scoring: 'review-only', inputsStaged: false };
const files = {
  ...formats,
  'REQUESTED-TABLE.json': json(requested),
  'SYNTHETIC-SHARD-PLAN.json': json({ schema: 'code-tools-synthetic-pilot-proposal-v1', executable: false, table, plans: proposals }),
  'DEFINITION-PREVIEW.json': json({ schema: 'code-tools-pilot-definition-preview-v1', executable: false, imageId: CODE_TOOLS_IMAGE_ID,
    requested, fixtureDescriptor: spec, note: 'Not a Goal definition or native plan; no implicit fallback.' }),
  'PRICES.json': json({ sdkCatalogUsdPerMillion: catalog, source: 'local installed Pi AI Anthropic catalog, not an OAuth quote', price }),
  'COST-ESTIMATE.json': json(costs),
  'CONSENT-PREVIEW.md': '# 미승인 미리보기 — 실행 불가\n\n' + [
    '요청 표: 07h · claude-sonnet-5-5 high · S0 · 2회 · B30. 07h 과제/기존 답/재현 코드를 실행 또는 스테이징하지 않습니다.',
    '합성 산술 대체 표만 v2 컴파일러에 입력했습니다. 각 shard 모델 턴 31회 + Goal 예비 16회 (두 shard 각각 독립).',
    ...codeToolsConsentLines({ structure: 'S0', limits }, spec),
    `가정상 모델 턴 합계 $${modelTurnsUsd.toFixed(6)}, Goal 예비 포함 $${withGoalUsd.toFixed(6)}. 과금 보장이나 승인 아님.`,
    '네트워크 없음, 자동 도구 실행 없음, 승인 없음. --check 통과는 오프라인 검증만 의미합니다.',
  ].map(l => `- ${l}`).join('\n') + '\n',
};

const dirOk = p => realpathSync(p) === p && lstatSync(p).isDirectory() && (lstatSync(p).mode & 0o077) === 0;
try {
  if (process.argv.length !== 3 || !['--create', '--verify'].includes(process.argv[2])) throw new Error('option');
  if (process.argv[2] === '--create') {
    if (realpathSync(homedir()) !== homedir()) throw new Error('home alias');
    mkdirSync(workspace, { mode: 0o700 }); // no recursive mkdir; EEXIST is fatal, even for a dangling symlink
    mkdirSync(join(workspace, 'candidate'), { mode: 0o700 });
    for (const [rel, bytes] of Object.entries(files)) writeFileSync(join(workspace, rel), bytes, { flag: 'wx', mode: 0o600 });
  }
  if (!dirOk(workspace) || !dirOk(join(workspace, 'candidate'))) throw new Error('directory boundary');
  for (const [rel, content] of Object.entries(files)) {
    const path = join(workspace, rel);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const s = lstatSync(path);
      if (!s.isFile() || s.nlink !== 1 || (s.mode & 0o077) !== 0 || s.size !== Buffer.byteLength(content)
        || !readFileSync(fd).equals(Buffer.from(content))) throw new Error('plan drift');
    } finally { closeSync(fd); }
  }
  console.log(JSON.stringify({ workspace, offlinePlan: 'verified', tableSha256: table.tableSha256, costEstimateUsd: withGoalUsd, paidLaunch: 'blocked' }));
} catch {
  console.error('Code-tools workspace refused: it must be fresh for --create and unchanged for --verify.');
  process.exitCode = 1;
}
