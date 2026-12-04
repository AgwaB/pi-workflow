import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { compileScienceRequestPlanV1, scienceResultTableCells, SCIENCE_MINIMUM_ALLOCATION } from '../../.tmp/unit/goal-execution-science-request-plan.js';
import { requireInitialSdkFixture, initialSdkSkip, initialSdkTest as test } from './helpers/initial-sdk-lane.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
// Frozen, read-only original inputs (no model, network or credentials).
const { codeSource, researchSources, sources, tasks, profiles16 } = initialSdkSkip ? {} : (() => {
  const REPO = requireInitialSdkFixture('analyzeRepo');
  const CODE = `${REPO}/reports/analysis/hard-tasks-20261111/code-python-07h-claude-v1/runtime`;
  const RD = `${REPO}/reports/analysis/goal-live-debug-20261115/parallel-bl/research-c3-correction`;
  const DRAFT = `${REPO}/reports/analysis/goal-live-debug-20261115/parallel-df-science/APPROVAL-DRAFT.json`;
  const bundle = JSON.parse(readFileSync(`${CODE}/BUNDLE.json`, 'utf8'));
  const manifest = JSON.parse(readFileSync(`${RD}/REVISION-MANIFEST.json`, 'utf8'));
  const publicPins = manifest.files.filter(file => file.path.startsWith('public/'));
  assert.equal(publicPins.length, 18);
  // Expected hashes come from independent frozen records, not from the bytes themselves.
  const codeSource = { path: 'code-07h/inputs/packet-B30.json', sha256: bundle.files['inputs/packet-B30.json'], bytes: readFileSync(`${CODE}/inputs/packet-B30.json`) };
  const researchSources = publicPins.map(pin => ({ path: `research-d/${pin.path}`, sha256: pin.sha256, bytes: readFileSync(`${RD}/revision-d/${pin.path}`) }));
  const sources = [codeSource, ...researchSources];
  const tasks = [
    { id: 'code-07h', kind: 'code-packet', packetPath: codeSource.path },
    { id: 'research-d', kind: 'file-bundle', paths: researchSources.map(source => source.path).sort() },
  ];
  const draft = JSON.parse(readFileSync(DRAFT, 'utf8'));
  const profiles16 = draft.proposal.profiles.map(p => ({ id: p.id, provider: p.provider, model: p.model, effort: p.requestedEffort }));
  return { codeSource, researchSources, sources, tasks, profiles16 };
})();
const SAME80 = { requestLimit: 80, generationLimit: 10, requestsUsed: 0, generationsUsed: 0, goalHeadroomRequests: 0, plannedGenerations: 1 };
const base = { approvalId: 'owner-exact-approval-placeholder', mode: 'scientific', tasks, sources, seed: 0x01a1d5f7, maxPromptBytes: 1 << 20, budget: SAME80 };

test('historical 16-profile full factorial stays refused under SAME 80 (960 and 320), never clamped', () => {
  assert.equal(profiles16.length, 16);
  const full = compileScienceRequestPlanV1({ ...base, profiles: profiles16, structures: ['S0', 'M0', 'FR', 'CP'], repetitions: 3 });
  assert.deepEqual(full, { ok: false, code: 'requests-exceed', detail: full.detail, required: 960, available: 80 });
  assert.equal('frames' in full, false);
  const rep1 = compileScienceRequestPlanV1({ ...base, profiles: profiles16, structures: ['S0', 'M0', 'FR', 'CP'], repetitions: 1 });
  assert.equal(rep1.code, 'requests-exceed'); assert.equal(rep1.required, 320);
  const unknown = compileScienceRequestPlanV1({ ...base, profiles: profiles16, structures: ['S0'], repetitions: 1, budget: { ...SAME80, requestsUsed: 'UNKNOWN' } });
  assert.equal(unknown.code, 'budget-unknown');
  // One request over the limit is refused as a whole (81 > 80): 4 profiles x2 tasks x(1+3+4+2) = 80 plus 1 headroom.
  const two = profiles16.slice(0, 4);
  const over = compileScienceRequestPlanV1({ ...base, profiles: two, structures: ['S0', 'M0', 'FR', 'CP'], repetitions: 1, budget: { ...SAME80, goalHeadroomRequests: 1 } });
  assert.equal(over.code, 'requests-exceed'); assert.equal(over.required, 81);
  const gens = compileScienceRequestPlanV1({ ...base, profiles: two, structures: ['S0'], repetitions: 1, budget: { ...SAME80, generationsUsed: 10 } });
  assert.equal(gens.code, 'generations-exceed');
});

test('a table that fits exactly 80 compiles deterministically with whole factorial and order', () => {
  const input = { ...base, profiles: profiles16.slice(0, 4), structures: ['S0', 'M0', 'FR', 'CP'], repetitions: 1 };
  const a = compileScienceRequestPlanV1(input);
  const b = compileScienceRequestPlanV1({ ...input, sources: [...sources].reverse() });
  assert.equal(a.ok, true);
  assert.equal(a.planSha256, b.planSha256);
  assert.deepEqual(a, b);
  assert.deepEqual(a.totals, { cells: 32, trials: 32, requests: 80, generations: 1 });
  assert.equal(a.frames.length, 80);
  assert.deepEqual([...a.trialOrder].map(t => t.split('#')[0]).sort(), [...a.cells].sort());
  assert.deepEqual(a.frames.map(f => f.index), a.frames.map((_, i) => i));
  const seeded = compileScienceRequestPlanV1({ ...input, seed: 7 });
  assert.notDeepEqual(seeded.trialOrder, a.trialOrder);
  assert.equal(scienceResultTableCells(a).length, 32);
  // Roles in fixed per-structure order with handoff templates only where inputs depend on earlier agents.
  const fr = a.frames.filter(f => f.cellId === a.cells.find(c => c.endsWith('/FR')));
  assert.deepEqual(fr.map(f => [f.role, f.prompt.kind]), [['planner', 'initial'], ['worker-a', 'handoff-template'], ['worker-b', 'handoff-template'], ['merger', 'handoff-template']]);
  assert.deepEqual(fr[3].prompt.placeholders, ['{{HANDOFF:worker-a}}', '{{HANDOFF:worker-b}}']);
});

test('prompts are byte-exact derivations of frozen task bytes with source sha provenance', () => {
  const plan = compileScienceRequestPlanV1({ ...base, profiles: profiles16.slice(0, 1), structures: ['S0'], repetitions: 1 });
  assert.equal(plan.ok, true);
  const code = plan.frames.find(f => f.taskId === 'code-07h').prompt;
  const packet = codeSource.bytes;
  assert.equal(packet.at(-1), 0x0a);
  // 07h run.py candidate(): 'PWF-ACTOR: solver\n\nTask packet (JSON):\n' + canonical(packet) == file bytes minus final LF.
  const expected = Buffer.concat([Buffer.from('PWF-ACTOR: solver\n\nTask packet (JSON):\n'), packet.subarray(0, -1)]);
  assert.ok(Buffer.from(code.text, 'utf8').equals(expected));
  assert.equal(code.sha256, sha(expected));
  assert.deepEqual(code.sources, [{ path: codeSource.path, sha256: '6f3d2e535032962d98c7e8f2ba640b4150ceffb697d78e462105a339c8133b2d' }]);
  assert.equal(code.sources[0].sha256, sha(packet));
  const research = plan.frames.find(f => f.taskId === 'research-d').prompt;
  const prefix = 'PWF-ACTOR: solver\n\nTask packet (JSON):\n';
  assert.ok(research.text.startsWith(prefix));
  const embedded = JSON.parse(research.text.slice(prefix.length)).files;
  assert.equal(Object.keys(embedded).length, 18);
  for (const source of researchSources) {
    assert.ok(Buffer.from(embedded[source.path], 'utf8').equals(source.bytes), source.path);
    assert.equal(sha(source.bytes), source.sha256);
  }
  assert.deepEqual(research.sources.map(s => s.path), researchSources.map(s => s.path).sort());
  assert.equal(research.sha256, sha(Buffer.from(research.text, 'utf8')));
  // Recorded sizes vs the draft's 524288-byte per-request proposal (evidence; refusal below if exceeded).
  console.log(JSON.stringify({ codePromptBytes: code.bytes, researchPromptBytes: research.bytes }));
  const tight = compileScienceRequestPlanV1({ ...base, profiles: profiles16.slice(0, 1), structures: ['S0'], repetitions: 1, maxPromptBytes: 524288 });
  if (research.bytes > 524288) assert.equal(tight.code, 'prompt-too-large'); else assert.equal(tight.ok, true);
  // Draft limits 524288B/request + 65536B/edge: the research merger (two handoffs) cannot fit -> whole-table refusal.
  const m0 = compileScienceRequestPlanV1({ ...base, profiles: profiles16.slice(0, 1), structures: ['M0'], repetitions: 1, maxPromptBytes: 524288, maxHandoffBytesPerEdge: 65536 });
  assert.equal(m0.code, 'prompt-too-large'); assert.match(m0.detail, /research-d\/merger/); assert.ok(m0.required > 524288);
  console.log(JSON.stringify({ researchMergerWorstBytes: m0.required }));
  // Any drift in frozen bytes refuses the whole plan.
  const tampered = Buffer.from(codeSource.bytes); tampered[10] ^= 1;
  const drift = compileScienceRequestPlanV1({ ...base, profiles: profiles16.slice(0, 1), structures: ['S0'], repetitions: 1, sources: [{ ...codeSource, bytes: tampered }, ...researchSources] });
  assert.equal(drift.code, 'source-hash-mismatch');
});

test('smoke plan: 1 cell, 2 requests, separately approved, labelled non-scientific and excluded from results', () => {
  const smokeInput = { ...base, mode: 'smoke', approvalId: 'smoke:owner-separate', profiles: profiles16.slice(0, 1), tasks: [tasks[0]], structures: ['CP'], repetitions: 1 };
  const smoke = compileScienceRequestPlanV1(smokeInput);
  assert.equal(smoke.ok, true);
  assert.equal(smoke.label, 'smoke-non-scientific');
  assert.equal(smoke.scientific, false); assert.equal(smoke.includedInResultTable, false);
  assert.deepEqual(smoke.totals, { cells: 1, trials: 1, requests: 2, generations: 1 });
  assert.deepEqual(smoke.frames.map(f => [f.role, f.prompt.kind]), [['producer', 'initial'], ['challenger', 'handoff-template']]);
  assert.throws(() => scienceResultTableCells(smoke), /excluded from result table/);
  const s0two = compileScienceRequestPlanV1({ ...smokeInput, structures: ['S0'], allocation: { S0: [{ role: 'solver', requests: 2, handoffsFrom: [] }] } });
  assert.equal(s0two.ok, true);
  assert.deepEqual(s0two.frames.map(f => f.prompt.kind), ['initial', 'continuation']);
  assert.equal(compileScienceRequestPlanV1({ ...smokeInput, structures: ['S0'] }).code, 'smoke-shape');
  assert.equal(compileScienceRequestPlanV1({ ...smokeInput, tasks }).code, 'smoke-shape');
  assert.equal(compileScienceRequestPlanV1({ ...smokeInput, approvalId: 'owner-exact' }).code, 'approval');
  assert.equal(compileScienceRequestPlanV1({ ...smokeInput, mode: 'scientific' }).code, 'approval');
  assert.equal(compileScienceRequestPlanV1({ ...smokeInput, budget: { ...SAME80, requestsUsed: 79 } }).code, 'requests-exceed');
  assert.deepEqual(SCIENCE_MINIMUM_ALLOCATION.CP.map(r => r.requests), [1, 1]);
});
