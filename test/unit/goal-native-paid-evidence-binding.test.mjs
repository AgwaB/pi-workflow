// DATA contract tests only: no original paid job/grant/SDK issuer is forged.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as evidence from '../../.tmp/unit/goal-execution-sdk-evidence.js';
import { observeGoalNativeSdkResultSource } from '../../.tmp/unit/goal-execution-sdk-transport.js';
import { openWorkflowGoalNativeEvidenceCatalog } from '../../.tmp/unit/goal-native-evidence-catalog.js';
const hash = value => createHash('sha256').update(value).digest('hex');
const H = n => String(n).repeat(64);
function fixture() {
  const expected = { rootRunId: 'root-data', generation: 2, operationId: 'paid-generation-2', candidateHash: H(1), profileHash: H(2), snapshotHash: H(3), requests: ['worker-1', 'verifier-1'].map(id => ({ id, bindingId: 'model-1', requestHash: H(5), reservationId: `ns-data:${id}`, commitment: H(4), sourceProofDigest: H(6), bootstrapDigest: H(7) })) };
  const coverage = expected.requests.map(({ id }) => ({ id, reservationId: `ns-data:${id}`, commitment: H(4) }));
  const values = expected.requests.map(({ id }) => ({ schema: 'goal-native-sdk-evidence/v1',
    source: { schema: 'goal-native-sdk-result-source-v1', operationId: expected.operationId, profileHash: expected.profileHash,
      snapshotHash: expected.snapshotHash, id, bindingId: 'model-1', requestHash: H(5), disposition: 'known' },
    result: { id, bindingId: 'model-1', requestHash: H(5), disposition: 'known',
      sdk: { outcome: 'completed', reason: 'complete', thread: 'exited', terminationRequested: false,
        broker: { logicalFetches: 1, forwardedFetches: 1, responseBytes: 10, fetchPending: false, readPending: false, cancelPending: false, cleanupFailed: false, unresolved: false, responseStatus: 200 }, transcript: [], message: { role: 'assistant', content: [], usage: { totalTokens: 3 } },
        sourceProof: { schema: 'goal-sdk-source-proof-v1', catalogDigest: H(9), node: {}, entryParentURL: 'file:///DATA-only', resolutions: [], loads: [], digest: H(6) }, sourceFailure: null, bootstrapDigest: H(7),
        usage: { state: 'provider-observed', normalizedIsInvoiceProof: false }, requestedModel: { api: 'openai-responses', provider: 'openai', id: 'model-1' }, unresolved: false },
      https: { requestSha256: H(8), status: 200, responseBytes: 10, dispatched: true, complete: true, cancelled: false, reason: null },
      rootRequest: { ...coverage.find(c => c.id === id), phase: 'settled' }, credentialUnresolved: false, heldRefused: false, cleanupUnresolved: false } }));
  const subject = { schema: 'goal-native-paid-evidence-subject-data-v1', rootRunId: expected.rootRunId, generation: expected.generation,
    operationId: expected.operationId, candidateHash: expected.candidateHash, profileHash: expected.profileHash, snapshotHash: expected.snapshotHash,
    requiredRecords: [], coverage, scientificEligibility: 'not-established' };
  const records = [];
  const refresh = () => {
    records.splice(0, records.length, ...values.map(value => ({ id: value.result.id, text: JSON.stringify(value) })));
    subject.requiredRecords = records.map(r => ({ id: r.id, sha256: hash(r.text), bytes: Buffer.byteLength(r.text) }));
  };
  refresh(); return { expected, subject, records, values, refresh };
}
const check = f => evidence.assertGoalNativePaidEvidenceSubjectData(f.subject, f.expected, f.records);

test('T12 exact paid subject DATA contract exists, without a paid issuer', () => {
  assert.equal(typeof evidence.assertGoalNativePaidEvidenceSubjectData, 'function');
});
test('exact independent record reads validate integrity only; copied DATA is never SDK origin', async () => {
  const f = fixture(); assert.equal(check(f), undefined);
  check(structuredClone({ subject: f.subject, expected: f.expected, records: f.records }));
});

test('foreign operation/generation/candidate/profile/snapshot and missing/extra fields refuse', () => {
  for (const key of ['rootRunId', 'operationId', 'candidateHash', 'profileHash', 'snapshotHash', 'generation']) {
    const f = fixture(); f.subject[key] = key === 'generation' ? 3 : key.endsWith('Hash') ? H(9) : 'foreign';
    assert.throws(() => check(f), /paid evidence/i, key);
  }
  for (const key of Object.keys(fixture().subject)) {
    const f = fixture(); delete f.subject[key]; assert.throws(() => check(f), /paid evidence/i, key);
  }
  const f = fixture(); f.subject.verdict = 'PASS'; assert.throws(() => check(f), /paid evidence/i);
});
test('whole exact records required: hash/bytes/partial reads, duplicates, omitted verifier all refuse', () => {
  for (const mutate of [
    f => f.records.pop(), f => f.subject.requiredRecords.pop(), f => f.subject.coverage.pop(),
    f => f.records.push(f.records[0]), f => f.subject.requiredRecords.push(f.subject.requiredRecords[0]),
    f => f.records[0].text += ' ', f => f.records[0].text = f.records[0].text.slice(0, -1),
    f => f.subject.requiredRecords[0].bytes++, f => f.subject.requiredRecords[0].sha256 = H(9),
    f => f.records[0].id = 'foreign', f => f.subject.coverage[1] = f.subject.coverage[0],
    f => f.subject.coverage[0].commitment = H(9), f => f.subject.coverage[0].reservationId = 'foreign',
  ]) { const f = fixture(); mutate(f); assert.throws(() => check(f), /paid evidence/i); }
});
test('rehashing producer claims cannot hide partial SDK/source/wire/usage/terminal or UNKNOWN', () => {
  const mutations = [
    v => delete v.source, v => delete v.result.sdk, v => v.source.operationId = 'foreign',
    v => v.source.profileHash = H(9), v => v.source.snapshotHash = H(9), v => v.source.id = 'foreign',
    v => v.source.requestHash = H(9), v => v.result.disposition = 'unknown', v => v.source.disposition = 'unknown',
    v => v.result.rootRequest.phase = 'settling', v => v.result.rootRequest.phase = 'unknown',
    v => v.result.credentialUnresolved = true, v => v.result.cleanupUnresolved = true, v => v.result.heldRefused = true,
    v => v.result.sdk.usage.state = 'unknown', v => delete v.result.sdk.usage,
    v => v.result.sdk.usage.normalizedIsInvoiceProof = true, v => v.result.sdk.sourceProof = null,
    v => v.result.sdk.sourceFailure = 'failed', v => v.result.sdk.unresolved = true,
    v => v.result.sdk.message.usage.totalTokens = 0, v => v.result.sdk.message.usage.totalTokens = null,
    v => v.result.sdk.sourceProof.digest = H(9), v => v.result.sdk.bootstrapDigest = H(9),
    v => { v.source.bindingId = 'foreign'; v.result.bindingId = 'foreign'; },
    v => { v.source.requestHash = H(9); v.result.requestHash = H(9); },
    v => v.result.sdk.broker.forwardedFetches = 0, v => v.result.sdk.outcome = 'failed', v => v.result.sdk.thread = 'unresolved',
    v => v.result.sdk.broker.readPending = true, v => v.result.sdk.broker.responseBytes++,
    v => delete v.result.sdk.sourceProof.loads, v => delete v.result.sdk.broker.responseStatus,
    v => v.result.https.complete = false, v => v.result.https.dispatched = false, v => v.result.https.cancelled = true,
    v => v.result.rootRequest = null, v => v.result.https = null,
  ];
  for (const mutate of mutations) { const f = fixture(); mutate(f.values[0]); f.refresh(); assert.throws(() => check(f), /paid evidence/i); }
});
test('rehashing all producer coverage claims still cannot replace independent coverage readback', () => {
  const f = fixture(); f.subject.coverage[0].commitment = H(9);
  f.values[0].result.rootRequest.commitment = H(9); f.refresh();
  assert.throws(() => check(f), /paid evidence/i);
});
test('expected schedule must include every worker/verifier, with no duplicate or invalid request', () => {
  for (const mutate of [
    f => f.expected.requests.push(f.expected.requests[0]), f => f.expected.requests = [],
    f => f.expected.generation = -0, f => f.expected.generation = 0.5,
    f => f.expected.requests[0].requestHash = 'invalid',
    f => f.expected.requests[0].sourceProofDigest = H(9),
    f => f.expected.requests.reverse(),
  ]) { const f = fixture(); mutate(f); assert.throws(() => check(f), /paid evidence/i); }
});
test('diagnostics never echo producer record contents', () => {
  const f = fixture(); f.records[0].text = 'SYNTHETIC-PRIVATE-DATA-NOT-A-CREDENTIAL';
  assert.throws(() => check(f), error => /paid evidence/.test(error.message) && !error.message.includes(f.records[0].text));
});
test('DATA validators never execute getters/proxies/toJSON and do not accept authority flags', () => {
  let effects = 0; const effect = () => { effects++; throw Error('must not execute'); };
  const proxy = new Proxy({}, { get: effect, ownKeys: effect, getPrototypeOf: effect });
  for (const position of ['subject', 'expected', 'records']) {
    const f = fixture(); f[position] = proxy; assert.throws(() => check(f));
    const g = fixture(); Object.defineProperty(g[position], 'poison', { enumerable: true, get: effect }); assert.throws(() => check(g));
  }
  for (const flag of ['approved', 'verdict', 'scientificScore', 'sourceQualified', 'budget']) {
    const f = fixture(); f.subject[flag] = true; assert.throws(() => check(f));
  }
  const f = fixture(); f.subject.toJSON = effect; assert.throws(() => check(f));
  assert.equal(effects, 0);
});
test('verified DATA and forged receipts cannot create paid catalog or original result membership', async () => {
  const f = fixture(); check(f);
  for (const value of [f.values[0].result, f.values[0].source, f.subject, f.subject.requiredRecords[0]])
    assert.throws(() => observeGoalNativeSdkResultSource(value, { lifetime: {}, capture: {}, operationId: f.expected.operationId, profileHash: f.expected.profileHash }), /original SDK result/);
  await assert.rejects(openWorkflowGoalNativeEvidenceCatalog({ lifetime: {}, grant: f.subject, capture: f.subject,
    operationId: f.expected.operationId, root: '/never-create-paid-catalog', maximumRecords: 2, maximumRecordBytes: 8192, maximumTotalBytes: 16384 }), /original host lifetime/);
});
test('existing private offline candidate/publication CAS and same Root verifier request budget remain unchanged SOURCE', async () => {
  const source = await readFile(new URL('../../src/goal-workflow-runtime.ts', import.meta.url), 'utf8');
  assert.match(source, /\$\.candidate/);
  assert.match(source, /originalGoalVerifierExecutionEvidence/);
  const nativeBudget = await readFile(new URL('../../src/goal-execution-native-budget.ts', import.meta.url), 'utf8');
  assert.match(nativeBudget, /const budget = workflowGoalHostRequestBudget\(lifetime\)/);
  assert.doesNotMatch(await readFile(new URL('../../src/goal-execution-sdk-evidence.ts', import.meta.url), 'utf8'), /createGoalRequestBudget\(/);
});
