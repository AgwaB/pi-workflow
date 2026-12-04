import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CODE_TOOLS_07H_ROOT } from '../../tools/release/code-tools-07h-fixtures.mjs';
import { inspectCodeTools07hFormat, reviewCodeTools07hEvidence, ANSWER_SCHEMA_07H_SHA256 } from '../../tools/release/review-code-tools-07h.mjs';

const available = process.platform === 'darwin' && existsSync('/opt/homebrew/bin/python3') &&
  existsSync(join(CODE_TOOLS_07H_ROOT, 'run.py'));

test('07h data-only bridge uses the pinned formatter and strict legacy schema; no reproduction is executed', { skip: !available }, () => {
  const raw = { findings: [{ file: 'tornado/demo.py', line_start: 1, line_end: 1, function: 'demo', claim: 'Synthetic test record',
    repro: 'raise SystemExit("execution is not allowed")' }] };
  const check = s => inspectCodeTools07hFormat(s, ANSWER_SCHEMA_07H_SHA256);
  const plain = check(JSON.stringify(raw));
  const fenced = check(`prose before\n\`\`\`json\n${JSON.stringify(raw)}\n\`\`\`\nprose after`);
  assert.equal(plain.status, 'review-only'); assert.equal(plain.strictRaw, true); assert.equal(plain.findings, 1); assert.equal(plain.valid, true);
  assert.equal(fenced.strictRaw, false); assert.equal(fenced.valid, true); assert.equal(fenced.executions, 0);
  assert.equal(fenced.payloadSha256, plain.payloadSha256); assert.notEqual(fenced.finalSha256, plain.finalSha256);
  assert.equal(Object.values(fenced).some(x => x === raw.findings[0].repro), false);
  for (const bad of ['{"findings":[],"findings":[]}', '```python\n{"findings":[]}\n```', JSON.stringify({findings:[{...raw.findings[0], line_start:true}]})]) {
    const result = check(bad);
    assert.equal(result.status, 'review-only'); assert.equal(result.valid, false); assert.equal(result.payloadSha256, null);
  }
});

test('07h review refuses foreign schema, excess bytes and unverified evidence', () => {
  assert.deepEqual(inspectCodeTools07hFormat('{"findings":[]}', '0'.repeat(64)), { status: 'review-unavailable' });
  assert.deepEqual(inspectCodeTools07hFormat('a'.repeat(512 * 1024 + 1), ANSWER_SCHEMA_07H_SHA256), { status: 'review-unavailable' });
  assert.deepEqual(reviewCodeTools07hEvidence({}, {}), { status: 'evidence-mismatch' });
});
