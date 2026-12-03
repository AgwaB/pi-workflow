import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { qualifyRegisteredCodeToolsProbe } from '../../.tmp/unit/goal-execution-code-tools-qualification.js';
import { probeGolden } from '../../tools/release/qualify-code-tools-binding.mjs';
import { loadProbeRegistry, probePackageDir } from '../../tools/release/code-tools-qualification-pi.mjs';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';

// Load an attributed fake through the real Pi loader, registry and v1 wire. No real extension/import of auth state, no network.
async function setup(t, outcome, model = 'claude-sonnet-5-5') {
  const scratch = mkdtempSync(fileURLToPath(new URL('../../.tmp/qualification-test-', import.meta.url)));
  const agentDir = join(scratch, 'agent'), pkg = probePackageDir(agentDir);
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(scratch, { recursive: true, force: true });
  });
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@cortexkit/pi-anthropic-auth', version: '2.6.0', type: 'module', pi: { extensions: ['dist/index.js'] } }));
  const bodies = [0, 1, 2].map(turn => JSON.parse(probeGolden(turn, model)));
  const program = `import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
const bodies = ${JSON.stringify(bodies)}, outcome = ${JSON.stringify(outcome)};
const model = { id: ${JSON.stringify(model)}, name: 'Test', api: 'cortexkit-anthropic-messages', provider: 'anthropic',
  baseUrl: 'https://example.invalid', reasoning: true, input: ['text'], contextWindow: 200000, maxTokens: 2048,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
const sends = channel('undici:request:create');
export default function fake(pi) {
  let n = 0;
  const streamSimple = (m, context, options) => {
    assert.equal(m.id, model.id);
    assert.equal(options.maxTokens, 256); assert.equal(options.reasoning, 'low'); assert.equal(options.maxRetries, 0);
    const turn = n++, body = structuredClone(bodies[turn]);
    if (outcome === 'sync') throw Error('DO NOT PERSIST THIS ERROR');
    assert.equal(!!context.tools, turn < 2);
    if (turn > 0) {
      assert.equal(context.messages[1].content[0].thinkingSignature, 'signed-fixture');
      assert.equal(context.messages[2].toolCallId, 'toolu_probe_1');
    }
    for (const tool of body.tools ?? []) delete tool.input_schema.additionalProperties;
    delete body.tool_choice;
    if (outcome === 'drift' && turn === 1) body.messages[2].content[0].tool_use_id = 'foreign';
    const content = turn === 2 ? [{ type: 'text', text: 'probe-ok\\n' }] : [
      { type: 'thinking', thinking: 'private reasoning', thinkingSignature: 'signed-fixture', redacted: true },
      { type: 'toolCall', id: 'toolu_probe_' + (turn + 1), name: 'sandbox_exec',
        arguments: { command: outcome === 'foreign' ? 'do not run this' : turn === 0 ? 'echo probe-one' : "python -c 'print(1)'" } },
    ];
    const message = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
      stopReason: turn < 2 ? 'toolUse' : 'stop', usage: { input: 100, output: 7, cacheRead: 10, cacheWrite: 2 }, content };
    return { async *[Symbol.asyncIterator]() {
      if (outcome !== 'no-hook') {
        const payload = options.onPayload(body);
        if (turn < 2) assert.equal(payload.tool_choice.disable_parallel_tool_use, true);
        else assert.equal('tools' in payload || 'tool_choice' in payload, false);
      }
      sends.publish(); if (turn === 1) sends.publish();
      if (outcome === 'after-send') throw Error('DO NOT PERSIST THIS ERROR');
      yield { type: 'start', partial: message }; yield { type: 'done', message };
    }, async result() { return message; } };
  };
  pi.registerProvider({ id: 'anthropic', name: 'Fake', auth: { apiKey: { check: () => ({ source: 'fake', type: 'api_key' }) } }, getModels: () => [model], stream: streamSimple, streamSimple });
}`;
  writeFileSync(join(pkg, 'dist', 'index.js'), program);
  // In-memory only (no credential file): a dummy api-key entry makes the provider configured, as a signed-in real session is.
  const credentials = new InMemoryCredentialStore();
  await credentials.modify('anthropic', () => ({ type: 'api_key', key: 'fixture-not-a-key' }));
  const binding = await loadProbeRegistry(scratch, agentDir, { credentials, model }), commands = [];
  t.after(() => binding.close());
  const runFixedCommand = async cmd => { commands.push(cmd); return commands.length === 1 ? 'probe-one\n' : '1\n'; };
  return { binding, commands, runFixedCommand, run: () => qualifyRegisteredCodeToolsProbe({ ...binding, model, runFixedCommand }) };
}

test('registered fake: v1 receipts and outbound observations for three turns, thinking replay, and precisely two tool slots', async t => {
  const s = await setup(t, 'ok');
  const report = await s.run();
  assert.equal(report.qualified, true, JSON.stringify(report));
  assert.equal(report.streamCalls, 3);
  assert.deepEqual(s.commands, ['echo probe-one', "python -c 'print(1)'"]);
  assert.deepEqual(report.turns.map(r => [r.sentCount, r.disposition, r.payload.pairedResults, r.payload.toolsDeclared, r.response.signed]),
    [[1, 'known', 0, true, 1], [2, 'known', 1, true, 1], [1, 'known', 2, false, 0]]);
  assert.equal(report.turns[0].wire.usage.tokens, 109);
  assert.deepEqual(report.turns.map(r => r.docker?.stdout), ['probe-one\n', '1\n', undefined]);
  assert.doesNotMatch(JSON.stringify(report), /private reasoning|signed-fixture/);
});

for (const [outcome, expected] of Object.entries({ sync: [1, 'unsent', 0, 'stream', 0], 'after-send': [1, 'unknown', 1, 'stream', 0],
  drift: [2, 'unsent', 0, 'stream', 1], foreign: [1, 'known', 1, 'response', 0], 'no-hook': [1, 'known', 1, 'payload', 0] })) {
  test(`registered fake: ${outcome} fails without unsafe replay, retry, or arbitrary tool execution`, async t => {
    const s = await setup(t, outcome), report = await s.run(), last = report.turns.at(-1);
    assert.equal(report.qualified, false);
    assert.deepEqual([report.streamCalls, last.disposition, last.sentCount, report.stage, s.commands.length], expected);
    assert.doesNotMatch(JSON.stringify(report), /DO NOT PERSIST|do not run this/);
  });
}

for (const model of ['claude-opus-5-5', 'claude-haiku-5-5']) test(`registered fake: ${model} uses the unchanged three-turn probe`, async t => {
  const s = await setup(t, 'ok', model), report = await s.run();
  assert.equal(report.qualified, true, JSON.stringify(report));
  assert.equal(report.streamCalls, 3);
  assert.deepEqual(s.commands, ['echo probe-one', "python -c 'print(1)'"]);
});

test('stock binding is refused, even with matching model name', async () => {
  await assert.rejects(qualifyRegisteredCodeToolsProbe({ registry: {}, raw: { id: 'claude-sonnet-5-5', provider: 'anthropic', api: 'anthropic-messages' },
    runFixedCommand: () => assert.fail('tool ran') }), /QUALIFICATION_BINDING/);
});
