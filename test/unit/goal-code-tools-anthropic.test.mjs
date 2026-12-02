import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { anthropicProbeContext, rehearseAnthropicCodeToolsProbe, ANTHROPIC_CODE_TOOLS_PROBE as limits }
  from '../../.tmp/unit/goal-execution-code-tools-anthropic.js';
import { probeGolden, probeFakeSend } from '../../tools/release/qualify-code-tools-binding.mjs';

const toolOutputs = new Map([['echo probe-one', 'probe-one\n'], ["python -c 'print(1)'", '1\n']]);
function setup() {
  const calls = [], sends = [];
  const driver = { async serialize(ctx, enabled) {
    const turn = (ctx.messages.length - 1) / 2;
    assert.equal(!!ctx.tools, turn < 2);
    assert.equal(enabled, turn < 2);
    return probeGolden(turn).toString('utf8');
  }, async fakeSend(bytes, turn) { sends.push(turn); return probeFakeSend(bytes, turn); },
  async runFixedCommand(command) { calls.push(command); return toolOutputs.get(command); } };
  return { driver, sends, calls };
}

test('three exact request fixtures carry paired tool_use and tool_result, with no declaration on terminal', async () => {
  const { driver, sends, calls } = setup();
  const rows = await rehearseAnthropicCodeToolsProbe(driver);
  assert.deepEqual(sends, [0, 1, 2]);
  assert.deepEqual(calls, [...toolOutputs.keys()]);
  assert.deepEqual(rows.map(r => [r.attempts, r.usage.input, r.usage.cacheRead]), [[1, 100, 0], [1, 101, 1], [1, 102, 2]]);
  for (const t of sends) {
    const body = JSON.parse(probeGolden(t));
    assert.equal(body.max_tokens, limits.maxTokens);
    assert.deepEqual(body.tools?.map(x => x.name), t < 2 ? ['sandbox_exec'] : undefined);
    assert.deepEqual(body.tool_choice, t < 2 ? { type: 'auto', disable_parallel_tool_use: true } : undefined);
    assert.equal(body.messages.length, 1 + 2 * t);
    for (let i = 0; i < t; i++) {
      const call = body.messages[2 * i + 1].content[0], result = body.messages[2 * i + 2].content[0];
      assert.equal(call.type, 'tool_use'); assert.equal(result.type, 'tool_result');
      assert.equal(result.tool_use_id, call.id);
      assert.equal(JSON.parse(result.content).stdout, toolOutputs.get(call.input.command));
    }
  }
});

test('any dispatch ambiguity, byte drift or mismatched receipt stops before a command and never retries', async () => {
  for (const mutation of ['dispatch-throw', 'byte-drift', 'digest-drift', 'usage-drift', 'usage-cap', 'attempt-drift', 'terminal-cap']) {
    const { driver, sends, calls } = setup(), base = driver.fakeSend;
    driver.fakeSend = async (bytes, turn) => {
      if (mutation === 'dispatch-throw') { sends.push(turn); throw new Error('synthetic failure'); }
      const got = await base(mutation === 'byte-drift' ? Buffer.concat([bytes, Buffer.from(' ')]) : bytes, turn);
      if (mutation === 'digest-drift') got.receipt.requestSha256 = 'a'.repeat(64);
      if (mutation === 'usage-drift') got.receipt.usage.output++;
      if (mutation === 'usage-cap') got.receipt.usage.cacheRead = limits.maxInputTokens;
      if (mutation === 'attempt-drift') got.receipt.attempts++;
      if (mutation === 'terminal-cap') got.terminal = 'x'.repeat(limits.maxResponseBytes + 1);
      return got;
    };
    await assert.rejects(() => rehearseAnthropicCodeToolsProbe(driver));
    assert.deepEqual(sends, [0]); assert.deepEqual(calls, []);
  }
});

test('body ceiling holds before the fake transport; history rejects duplicate IDs and foreign commands', async () => {
  const { driver, sends, calls } = setup();
  driver.serialize = async () => 'x'.repeat(limits.maxBodyBytes + 1);
  await assert.rejects(() => rehearseAnthropicCodeToolsProbe(driver), /BODY_CAP/);
  assert.deepEqual(sends, []); assert.deepEqual(calls, []);
  assert.throws(() => anthropicProbeContext([{ id: 'a', command: 'false', stdout: '' }]), /HISTORY/);
  assert.throws(() => anthropicProbeContext([{ id: 'a' }, { id: 'a' }]), /GEOMETRY/);
});

test('paid-confirm fails closed even without an installed pin or Docker', () => {
  const r = spawnSync(process.execPath, ['tools/release/qualify-code-tools-binding.mjs', '--paid-confirm'], {
    env: { HOME: '/nonexistent', PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(r.status, 1); assert.equal(r.stderr, '');
  const report = JSON.parse(r.stdout);
  assert.equal(report.status, 'paid-disabled'); assert.equal(report.paidRequests, 0);
});
