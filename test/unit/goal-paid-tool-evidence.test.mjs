import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileScienceCodeToolsPlanV2 } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { createGoalPaidToolEvidence, goalPaidToolBlob, goalPaidToolRequestId, goalPaidToolScope, goalPaidToolSha256 as sha,
  verifyGoalPaidToolEvidence as verify } from '../../.tmp/unit/goal-paid-tool-evidence.js';
import { collectGoalCodeToolsAnswer, goalCodeToolsScoringPlanSha256, scoreGoalCodeToolsAnswer, summarizeGoalCodeToolsScores }
  from '../../.tmp/unit/goal-code-tools-scoring.js';

const digest = n => n.repeat(64);
const bytes = s => Buffer.from(s);
const payload = s => goalPaidToolBlob(typeof s === 'string' ? bytes(s) : s);
const source = (path, text) => ({ path, sha256: sha(text), bytes: bytes(text) });
const packet = source('task/packet.json', '{"task":"Addition behavior"}\n');
const schema = source('task/answer.json', '{"type":"object"}');
const profile = { id: 'fake', provider: 'fake', model: 'fake', effort: 'low' };
const task = { id: 'public-code', kind: 'code-packet', packetPath: packet.path, packetSha256: packet.sha256,
  answerSchemaPath: schema.path, answerSchemaSha256: schema.sha256, candidateManifestSha256: digest('1') };
const limits = { maxContextBytes: 512 * 1024, maxInitialContextBytes: 64 * 1024, maxContextTokens: 80_000,
  maxHandoffBytesPerEdge: 4096, maxAssistantToolBytes: 4096, maxToolResultBytes: 8192, framingReserveBytes: 8192,
  maxOutputTokens: 8192, maxRoleOutputBytes: 8192 };
const repro = 'assert 1 + 1 == 2\n';
const answerJSON = JSON.stringify({ findings: [{ file: 'tornado/addition.py', line_start: 1, line_end: 1,
  function: 'add', claim: 'Addition should return the sum.', repro }] });
const answerText = `\`\`\`json\n${answerJSON}\n\`\`\`\n`;
const usage = { input: 101, output: 25, cacheRead: 0, cacheWrite: 0 };

function fixture(t, { structure = 'CP', storeBytes = 2 * 1024 * 1024, limitOverrides = {} } = {}) {
  mkdirSync('.tmp', { recursive: true });
  const root = realpathSync(mkdtempSync(join(realpathSync('.tmp'), 'code-evidence-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'attempt');
  const plan = compileScienceCodeToolsPlanV2({ kind: 'code-tools-v1', retentionRule: 'goal-paid-tools-v1', resultRule: 'code-tools-trial-terminal-v1',
    approvalId: 'offline-fixture', task, profile, structure, sources: [packet, schema], limits: { ...limits, ...limitOverrides },
    budget: { requestLimit: 80, requestsUsed: 0, goalHeadroomRequests: 16, generationLimit: 1, generationsUsed: 0, plannedGenerations: 1 },
    shard: { tableId: 'offline-fixture', tableSha256: digest('2'), index: 1, count: 1, repetition: 1 } });
  assert.equal(plan.ok, true, plan.detail);
  const scope = goalPaidToolScope(plan, { runId: 'run-fixture', attemptId: 'attempt-1', operationId: 'paid-op-test', generation: 1,
    captureSha256: digest('3'), consentSha256: digest('4'), profileSha256: digest('5'), imageSha256: digest('6'), toolSchemaSha256: digest('7'),
    contextFormatSha256: digest('8'), retention: { schema: 'goal-paid-tools-v1', policySha256: digest('9'), expiresAtMs: 2_000_000_000_000,
      maxStoreBytes: storeBytes } });
  const w = createGoalPaidToolEvidence(path, scope);
  t.after(() => w.close());
  const position = (frame, turn) => ({ frame, role: scope.frames[frame].role, turn, requestId: goalPaidToolRequestId(scope, frame, turn) });
  return { root, path, scope, w, position };
}
function context(role, handoffs, history, toolsEnabled) {
  return JSON.stringify({ system: 'public addition test', role, handoffs, history, toolsEnabled });
}
function trace(f, options = {}) {
  const { w, position, scope, path } = f;
  const receipts = [];
  const codec = { contextFormatSha256: scope.contextFormatSha256,
    checkContext: ({ role, actual, handoffs, history, toolsEnabled }) => actual.toString() === context(role,
      handoffs.map(h => [h.role, h.text.toString()]), history.map(h => [h.callId, h.assistant.toString(), h.result.toString()]), toolsEnabled),
    checkTool: ({ intent, assistant, arguments: args, command, result, stdout, stderr }) => JSON.parse(assistant.toString()).callId === intent.callId
      && JSON.parse(args.toString()).command === command.toString() && JSON.parse(result.toString()).stdout === stdout.toString()
      && stderr.length === 0 && JSON.parse(result.toString()).callId === intent.callId };
  const request = (frame, turn, handoffs = [], history = [], toolsEnabled = true, extra = '') => {
    const pos = position(frame, turn);
    const ctx = payload(context(pos.role, handoffs, history, toolsEnabled) + extra);
    w.append({ kind: 'model-intent', ...pos, context: ctx.ref, toolsEnabled }, [ctx]);
    return { ...pos, contextSha256: ctx.ref.sha256 };
  };
  function modelEnd(pos, output, response, added, stopReason = 'stop', callId = null) {
    const receipt = payload(JSON.stringify({ ...pos, usage, response: response.ref }));
    w.append({ kind: 'model-end', ...pos, disposition: 'known', receipt: receipt.ref, usage, stopReason, output }, [receipt, ...added]);
    receipts.push({ ...pos, receipt: receipt.ref, usage, stopReason, response: response.ref, callId });
  }
  const handoff = payload('Check the public addition contract.');
  modelEnd(request(0, 0), { kind: 'text', text: handoff.ref }, handoff, [handoff]);
  const handoffs = [[scope.frames[0].role, handoff.data.toString()]];
  const initial = request(1, 0, handoffs);
  const command = payload('printf test');
  const args = payload(JSON.stringify({ command: command.data.toString() }));
  const callId = 'call_fixture1', nonce = 'a'.repeat(32);
  const assistant = payload(JSON.stringify({ callId, name: 'sandbox_exec', arguments: args.data.toString() }));
  modelEnd(initial, { kind: 'tool-call', callId, arguments: args.ref, assistant: assistant.ref }, assistant, [args, assistant], 'toolUse', callId);
  const slot = { ...position(1, 0), slot: 0, callId };
  w.append({ kind: 'tool-intent', ...slot, nonce, command: command.ref, arguments: args.ref }, [command]);
  if (options.toolPending) return { slot, nonce };
  const stdout = payload('test'), stderr = payload('');
  const result = payload(JSON.stringify({ callId: options.wrongResult ? 'foreign_call' : callId, stdout: 'test' }));
  const stream = (data, extra) => ({ prefix: data.ref, observedBytesAtLeast: data.ref.bytes + extra, complete: extra === 0, truncated: extra > 0 });
  w.append({ kind: 'tool-end', ...slot, disposition: 'ran', outcome: options.timeout ? 'timeout' : 'exit',
    exitCode: options.timeout ? null : 1, signal: null, elapsedMs: 2, stdout: stream(stdout, 900),
    stderr: { ...stream(stderr, 0), complete: !options.timeout }, result: result.ref }, [stdout, stderr, result]);
  const cleanup = { kind: 'role-cleanup', frame: 1, role: slot.role, nonce, containerId: digest('b'), disposition: 'confirmed' };
  if (options.timeout && !options.skipCleanup) w.append(cleanup);
  const final = payload(answerText), finalPosition = position(1, 1);
  modelEnd(request(1, 1, handoffs, [[callId, assistant.data.toString(), result.data.toString()]], false, options.wrongContext ? ' ' : ''),
    { kind: 'text', text: final.ref }, final, [final]);
  if (!options.timeout && !options.skipCleanup) w.append(cleanup);
  if (options.skipCleanup) return { cleanup };
  const seal = w.seal({ kind: 'complete' });
  const pointer = { path, scope, sealSha256: seal.sha256, final: { ...finalPosition, text: final.ref }, receipts, cleanup: [cleanup] };
  return { seal, pointer, codec, final, command, stdout };
}

test('two roles, handoff, one exact command/result and truncated raw stream survive re-read', t => {
  const f = fixture(t);
  const { seal, pointer, stdout, command, final } = trace(f);
  const verified = verify(f.path, f.scope, seal.sha256);
  assert.equal(verified.kind, 'sealed');
  assert.equal(verified.events.length, 9);
  assert.equal(seal.pendingEffect, null);
  assert.deepEqual(seal.final, pointer.final);
  assert.deepEqual(verified.readBlob(final.ref), final.data);
  assert.deepEqual(verified.readBlob(command.ref), command.data);
  assert.deepEqual(verified.readBlob(stdout.ref), stdout.data);
  assert.throws(() => verified.readBlob(payload('unreferenced bytes').ref), /integrity/);
  assert.equal(verified.events.find(e => e.kind === 'tool-end').stdout.complete, false);
  assert.throws(() => createGoalPaidToolEvidence(f.path, f.scope));
  assert.throws(() => f.w.seal({ kind: 'complete' }), /state/);
});

test('torn temp file and an unresolved dispatch remain a pending prefix, never replay authority', t => {
  const f = fixture(t, { structure: 'S0' });
  const ctx = payload('context');
  f.w.append({ kind: 'model-intent', ...f.position(0, 0), context: ctx.ref, toolsEnabled: true }, [ctx]);
  f.w.close();
  const orphan = payload('response bytes synced before event rename');
  writeFileSync(join(f.path, `blob-${orphan.ref.sha256}.bin`), orphan.data, { mode: 0o600 });
  writeFileSync(join(f.path, '.pending'), '{"seq":', { mode: 0o600 });
  const prefix = verify(f.path, f.scope);
  assert.equal(prefix.kind, 'pending');
  assert.equal(prefix.pendingEffect, 'model-terminal');
  assert.equal(prefix.eventCount, 1);
  assert.equal(verify(f.path, f.scope, digest('a')).kind, 'mismatch');
  assert.throws(() => createGoalPaidToolEvidence(f.path, f.scope));
});

test('interruption after tool intent exposes an uncertain local effect; a known model receipt stays known', t => {
  const f = fixture(t);
  trace(f, { toolPending: true });
  assert.equal(verify(f.path, f.scope).pendingEffect, 'tool-terminal');
  const seal = f.w.seal({ kind: 'uncertain', cause: 'local-effect' });
  const checked = verify(f.path, f.scope, seal.sha256);
  assert.equal(checked.kind, 'sealed');
  assert.equal(checked.seal.pendingEffect, 'tool-terminal');
  assert.equal(checked.seal.final, null);
  assert.equal(checked.events[3].disposition, 'known');
  assert.deepEqual(collectGoalCodeToolsAnswer({ path: f.path, scope: f.scope, sealSha256: seal.sha256, final: null, receipts: [], cleanup: [] },
    { contextFormatSha256: f.scope.contextFormatSha256 }), { status: 'unscored', outcome: 'uncertain' });
});

test('an observed ACK failure is UNKNOWN, distinct from no dispatch and from local cleanup', t => {
  const f = fixture(t, { structure: 'S0' });
  const ctx = payload('context'), p = f.position(0, 0);
  f.w.append({ kind: 'model-intent', ...p, context: ctx.ref, toolsEnabled: true }, [ctx]);
  f.w.append({ kind: 'model-end', ...p, disposition: 'unknown', cause: 'ack', receipt: null });
  const seal = f.w.seal({ kind: 'unknown' });
  assert.equal(verify(f.path, f.scope, seal.sha256).seal.outcome.kind, 'unknown');
  assert.equal(seal.pendingEffect, null);
});

test('a final text before confirmed role cleanup cannot be sealed complete', t => {
  const f = fixture(t);
  trace(f, { skipCleanup: true });
  assert.equal(verify(f.path, f.scope).pendingEffect, 'role-cleanup');
  assert.throws(() => f.w.seal({ kind: 'complete' }), /state/);
  assert.throws(() => f.w.seal({ kind: 'uncertain', cause: 'cleanup' }), /state/);
});

test('a timeout requires confirmed teardown before the next no-tool model turn', t => {
  const missing = fixture(t);
  assert.throws(() => trace(missing, { timeout: true, skipCleanup: true }), /state/);
  assert.equal(verify(missing.path, missing.scope).pendingEffect, 'role-cleanup');
  const confirmed = fixture(t);
  const { pointer, codec } = trace(confirmed, { timeout: true });
  assert.equal(collectGoalCodeToolsAnswer(pointer, codec).status, 'collected');
});

test('a known malformed response preserves usage and bounded prefix without promoting it', t => {
  const f = fixture(t, { structure: 'S0' });
  const ctx = payload('context'), p = f.position(0, 0), prefix = payload('sample prefix'), receipt = payload('settled original receipt');
  const knownUsage = { ...usage, output: limits.maxOutputTokens + 12 };
  f.w.append({ kind: 'model-intent', ...p, context: ctx.ref, toolsEnabled: false }, [ctx]);
  f.w.append({ kind: 'model-end', ...p, disposition: 'known', contextSha256: ctx.ref.sha256, usage: knownUsage,
    stopReason: 'stop', receipt: receipt.ref, output: { kind: 'format-failure', cause: 'output-cap', response:
      { prefix: prefix.ref, observedBytesAtLeast: 9000, truncated: true, complete: false } } }, [prefix, receipt]);
  const seal = f.w.seal({ kind: 'format-failure', cause: 'output-cap' });
  const checked = verify(f.path, f.scope, seal.sha256);
  assert.equal(checked.kind, 'sealed');
  assert.deepEqual(checked.events[1].usage, knownUsage);
  assert.deepEqual(checked.readBlob(prefix.ref), prefix.data);
  assert.equal(seal.final, null);
});

for (const kind of ['same-size blob mutation', 'missing blob', 'missing event', 'missing seal', 'foreign attempt', 'wrong seal hash',
  'overwritten seal', 'overlarge blob', 'symlink blob', 'symlink attempt', 'permissive mode', 'hard link', 'extra entry']) {
  test(`sealed verification refuses ${kind}`, t => {
    const f = fixture(t);
    const { seal, final } = trace(f);
    const file = join(f.path, `blob-${final.ref.sha256}.bin`);
    let target = f.path, scope = f.scope, hash = seal.sha256;
    switch (kind) {
      case 'same-size blob mutation': writeFileSync(file, Buffer.alloc(final.ref.bytes, 97)); break;
      case 'missing blob': unlinkSync(file); break;
      case 'missing event': unlinkSync(join(f.path, 'event-001.json')); break;
      case 'missing seal': unlinkSync(join(f.path, 'seal.json')); break;
      case 'foreign attempt': scope = { ...scope, attemptId: 'foreign' }; break;
      case 'wrong seal hash': hash = digest('c'); break;
      case 'overwritten seal': {
        const path = join(f.path, 'seal.json');
        const value = readFileSync(path, 'utf8');
        writeFileSync(path, value.replace('"count":9', '"count":8')); break;
      }
      case 'overlarge blob': writeFileSync(file, Buffer.alloc(512 * 1024 + 1)); break;
      case 'symlink blob': {
        const outside = join(f.root, 'replacement');
        writeFileSync(outside, final.data, { mode: 0o600 }); unlinkSync(file); symlinkSync(outside, file); break;
      }
      case 'symlink attempt': target = join(f.root, 'alias'); symlinkSync(f.path, target); break;
      case 'permissive mode': chmodSync(file, 0o644); break;
      case 'hard link': linkSync(file, join(f.root, 'hardlink')); break;
      case 'extra entry': writeFileSync(join(f.path, '.pending'), '', { mode: 0o600 }); break;
    }
    assert.equal(verify(target, scope, hash).kind, 'mismatch');
  });
}

test('aggregate disk cap refuses before writing blobs and prevents subsequent append on that writer', t => {
  const f = fixture(t, { structure: 'S0', storeBytes: 64 * 1024 });
  const big = payload(Buffer.alloc(48 * 1024));
  const e = { kind: 'model-intent', ...f.position(0, 0), context: big.ref, toolsEnabled: true };
  assert.throws(() => f.w.append(e, [big]), /cap/);
  assert.throws(() => f.w.append(e, [big]), /state/);
  assert.equal(verify(f.path, f.scope).eventCount, 0);
  assert.throws(() => goalPaidToolBlob(Buffer.alloc(512 * 1024 + 1)), /cap/);
});

test('an injected pre-publication write interruption leaves only a bounded prefix', t => {
  const f = fixture(t, { structure: 'S0' });
  writeFileSync(join(f.path, '.pending'), 'partial bytes', { mode: 0o600 });
  const ctx = payload('context');
  assert.throws(() => f.w.append({ kind: 'model-intent', ...f.position(0, 0), context: ctx.ref, toolsEnabled: false }, [ctx]), /io/);
  const checked = verify(f.path, f.scope);
  assert.equal(checked.kind, 'pending');
  assert.equal(checked.eventCount, 0);
});

for (const option of ['wrongContext', 'wrongResult']) {
  test(`collector rejects a cryptographically intact trace with ${option}`, t => {
    const f = fixture(t);
    const { pointer, codec } = trace(f, { [option]: true });
    assert.deepEqual(collectGoalCodeToolsAnswer(pointer, codec), { status: 'evidence-mismatch' });
  });
}

test('independent receipt, final pointer and owned cleanup mismatches cannot be scored', t => {
  const f = fixture(t);
  const { pointer, codec } = trace(f);
  for (const changed of [{ receipts: [] }, { receipts: pointer.receipts.map(r => ({ ...r, usage: { ...r.usage, input: 0 } })) },
    { cleanup: [] }, { final: { ...pointer.final, text: { ...pointer.final.text, sha256: digest('a') } } }]) {
    assert.deepEqual(collectGoalCodeToolsAnswer({ ...pointer, ...changed }, codec), { status: 'evidence-mismatch' });
  }
});

test('collect → fake existing-07h bridge → gated score; drift, missing approval, out of scope and caps do not launch', async t => {
  const f = fixture(t);
  const { pointer, final, codec } = trace(f);
  const collected = collectGoalCodeToolsAnswer(pointer, codec);
  assert.equal(collected.status, 'collected');
  assert.equal(collected.text, answerText);
  assert.equal(collected.modelTurns, 3);
  assert.equal(collected.toolSlots, 1);
  let scheduled = 0, extraction = 0;
  const plan = { schema: 'goal-code-tools-07h-scoring-v1', packetPlanSha256: f.scope.planSha256, manifestSha256: f.scope.manifestSha256,
    answerSchemaSha256: f.scope.answerSchemaSha256, bridgeSha256: digest('a'), buildSha256: digest('b'), imageSha256: digest('c'),
    rulesSha256: digest('d'), maxAnswerBytes: 4096, maxFindings: 1, maxReproBytes: 64, maxExecutions: 9, maxWallMs: 240_000,
    timeoutSeconds: 20, finalSha256: final.ref.sha256, approvals: [{ reproSha256: sha(repro), decision: 'approved-nonsecurity' }] };
  const bridge = { bridgeSha256: plan.bridgeSha256,
    extract: async ({ raw, schemaSha256 }) => { extraction++; assert.equal(raw, answerText); assert.equal(schemaSha256, f.scope.answerSchemaSha256);
      return { valid: true, payload: answerJSON, strictRaw: false }; },
    maximumExecutions: ({ findings, runs }) => findings * runs * 3,
    scoreAnswer: async spec => { scheduled++; assert.equal(spec.payload, answerJSON); assert.equal(spec.payloadSha256, sha(answerJSON));
      assert.equal(spec.runs, 3); assert.equal(spec.jobs, 1); assert.equal(spec.maxExecutions, 9); assert.deepEqual(spec.approvedReproSha256, [sha(repro)]);
      return { resultSha256: digest('e'), executionCount: 9, primary: 0.5, precision: 1 }; } };
  const run = (p, expected = goalCodeToolsScoringPlanSha256(p), impl = bridge) => scoreGoalCodeToolsAnswer(pointer, codec, p, expected, impl);
  assert.equal((await run({ ...plan, imageSha256: digest('d') }, goalCodeToolsScoringPlanSha256(plan))).status, 'approval-mismatch');
  assert.equal((await run({ ...plan, unsealedOption: true }, goalCodeToolsScoringPlanSha256(plan))).status, 'approval-mismatch');
  assert.equal(extraction, 0);
  const pending = await run({ ...plan, approvals: [] });
  assert.equal(pending.status, 'review-pending');
  assert.equal((await run({ ...plan, approvals: [{ reproSha256: sha(repro + ' '), decision: 'approved-nonsecurity' }] })).status, 'review-pending');
  assert.equal((await run({ ...plan, approvals: [{ reproSha256: sha(repro), decision: 'out-of-scope' }] })).status, 'out-of-scope');
  assert.equal((await run({ ...plan, maxReproBytes: 2 })).status, 'scoring-cap');
  assert.equal((await run({ ...plan, maxExecutions: 2 })).status, 'scoring-cap');
  assert.equal((await run({ ...plan, maxWallMs: 10 })).status, 'scoring-cap');
  assert.equal(scheduled, 0);
  const invalid = await run(plan, undefined, { ...bridge, extract: async () => ({ valid: false, strictRaw: false, payload: null }) });
  assert.equal(invalid.status, 'answer-invalid');
  const scored = await run(plan);
  assert.deepEqual(scored, { status: 'scored', finalSha256: final.ref.sha256, strictRaw: false, resultSha256: digest('e'), executionCount: 9, primary: 0.5, precision: 1 });
  assert.equal(scheduled, 1);
  assert.deepEqual(summarizeGoalCodeToolsScores([scored, invalid, pending]), { total: 3,
    statuses: { scored: 1, 'answer-invalid': 1, 'review-pending': 1 }, scoredDenominator: 1,
    invalidAsZeroDenominator: 2, scoredMean: 0.5, invalidAsZeroMean: 0.25, headlineEligible: false });
});