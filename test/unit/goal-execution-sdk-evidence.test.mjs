import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoalSdkEvidenceFilter, projectGoalSdkEvent } from '../../.tmp/unit/goal-execution-sdk-worker.js';

test('SDK evidence preserves public source citations verbatim while omitting credential-bearing URLs', () => {
  const filter = createGoalSdkEvidenceFilter(['synthetic-secret-not-a-real-credential']);
  const text = 'See https://example.org/paper?version=1#section and http://docs.example.org/source.py#L10-L20';
  assert.equal(filter.snapshot({ text }, 8192).text, text);
  const safe = JSON.stringify(filter.snapshot({ text: 'https://example.org/?key=synthetic-secret-not-a-real-credential https://user:password@example.org/ https://example.org/#access_token=unknown-sensitive-value' }, 8192));
  assert.equal(safe.includes('synthetic-secret-not-a-real-credential'), false);
  assert.equal(safe.includes('password'), false); assert.equal(safe.includes('unknown-sensitive-value'), false);
});

test('SDK model arguments and provider citations preserve semantic field names instead of silently dropping metadata-like keys', () => {
  const filter = createGoalSdkEvidenceFilter(['synthetic-actual-secret']);
  const args = { url: 'https://example.org/paper?version=1', headers: { accept: 'text/html' },
    cause: 'task cause', stack: ['task stack'], apiKey: 'placeholder', errorMessage: 'task text',
    nested: { type: 'error', diagnostics: ['task diagnostics'] } };
  const message = { role: 'assistant', content: [{ type: 'toolCall', id: 'one', name: 'fetch_source', arguments: args }] };
  assert.deepEqual(filter.snapshot(message, 8192).content[0].arguments, args);
  const provider = { annotations: [{ type: 'url_citation', url: args.url }], functionCall: { name: 'fetch_source', args } };
  assert.deepEqual(filter.snapshot(provider, 8192), provider);
  const protectedArgs = filter.snapshot({ arguments: { apiKey: 'synthetic-actual-secret',
    headers: { authorization: 'Bearer synthetic-actual-secret' }, url: 'https://example.org/?token=synthetic-actual-secret' } }, 8192);
  assert.equal(JSON.stringify(protectedArgs).includes('synthetic-actual-secret'), false);
  assert.ok(Object.hasOwn(protectedArgs.arguments, 'headers'));
});

test('SDK delta keeps exact delta without repeatedly copying the growing diagnostic partial state', () => {
  const filter = createGoalSdkEvidenceFilter([]);
  const event = { type: 'text_delta', contentIndex: 0, delta: 'exact delta', partial: { text: 'growing'.repeat(10000) } };
  const projected = filter.snapshot(projectGoalSdkEvent(event), 4096);
  assert.deepEqual(projected, { type: 'text_delta', contentIndex: 0, delta: 'exact delta', partialStateOmitted: true });
  assert.equal(event.partial.text.length, 70000, 'original SDK event is not modified');
  const final = { type: 'done', message: { role: 'assistant', content: [{ type: 'text', text: 'complete original text' }] } };
  assert.deepEqual(projectGoalSdkEvent(final), final);
  // The provider path is not projected or silently truncated.
  assert.throws(() => filter.snapshot(event, 4096));
});
