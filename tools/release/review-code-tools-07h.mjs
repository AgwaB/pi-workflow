// Host-private format review. The official execution scorer is intentionally not loaded.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { collectGoalCodeToolsAnswer } from '../../.tmp/unit/goal-code-tools-scoring.js';

export const ANSWER_SCHEMA_07H_SHA256 = '92222f8e270e2866cb829179cf773a4d2bcc2e898885327de945ed70ccd7b180';
const script = fileURLToPath(new URL('./review-code-tools-07h.py', import.meta.url));
const sandbox = '(version 1)(allow default)(deny network*)(deny file-write*)';
const sha = s => createHash('sha256').update(s).digest('hex');
const digest = d => typeof d === 'string' && /^[a-f0-9]{64}$/.test(d);

/** Bounded, no raw payload in result or errors. Requires pinned local schema and Darwin sandbox. */
export function inspectCodeTools07hFormat(raw, schemaSha256) {
  if (process.platform !== 'darwin' || schemaSha256 !== ANSWER_SCHEMA_07H_SHA256 || typeof raw !== 'string'
    || Buffer.byteLength(raw) > 512 * 1024 || Buffer.from(raw).toString('utf8') !== raw)
    return { status: 'review-unavailable' };
  try {
    const bytes = execFileSync('/usr/bin/sandbox-exec', ['-p', sandbox, '/opt/homebrew/bin/python3', '-I', '-S', '-B', script, schemaSha256], {
      input: raw, timeout: 5000, maxBuffer: 4096, stdio: ['pipe', 'pipe', 'pipe'], env: { HOME: '/nonexistent', LANG: 'C', PATH: '/usr/bin:/bin' },
    });
    const parsed = JSON.parse(bytes);
    if (parsed.schema !== 'goal-code-tools-07h-format-review-v1' || parsed.status !== 'review-only' || parsed.finalSha256 !== sha(raw)
      || parsed.executions !== 0 || typeof parsed.strictRaw !== 'boolean' || typeof parsed.valid !== 'boolean'
      || (parsed.valid ? !(Number.isInteger(parsed.findings) && parsed.findings >= 0 && parsed.findings <= 25 && digest(parsed.payloadSha256))
        : parsed.findings !== null || parsed.payloadSha256 !== null)) return { status: 'review-unavailable' };
    const { schema, status, finalSha256, strictRaw, valid, findings, payloadSha256, executions } = parsed;
    return { schema, status, finalSha256, strictRaw, valid, findings, payloadSha256, executions };
  } catch { return { status: 'review-unavailable' }; }
}

/** Use only an independently reconstructed evidence pointer and the matching codec. */
export function reviewCodeTools07hEvidence(pointer, codec) {
  const answer = collectGoalCodeToolsAnswer(pointer, codec);
  if (answer.status !== 'collected') return answer;
  return inspectCodeTools07hFormat(answer.text, answer.scope.answerSchemaSha256);
}
