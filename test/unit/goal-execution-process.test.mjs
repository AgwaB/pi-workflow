import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { observeGoalDockerProcess } from '../../.tmp/unit/goal-execution-process.js';

test('native observer reads current process identity asynchronously, without signalling', async () => {
  const signal = new AbortController().signal;
  const observed = await observeGoalDockerProcess(process.pid, signal), first = observed.identity;
  assert.equal(observed.settled, true);
  if (!['linux', 'darwin'].includes(process.platform)) { assert.equal(first, null); return; }
  assert(first); assert.equal(first.pid, process.pid); assert.equal(first.parentPid, process.ppid);
  assert(Number.isSafeInteger(first.group) && first.group > 0);
  assert.match(first.birth, /^(linux-ticks|darwin-ps):/); assert(Object.isFrozen(first));
  assert.deepEqual((await observeGoalDockerProcess(process.pid, signal)).identity, first);
});

test('invalid process identities cannot launch observations or signals', async () => {
  for (const pid of [0, -1, NaN, Infinity, 1.5, '1', null, undefined, {}]) {
    const result = await observeGoalDockerProcess(pid, new AbortController().signal,
      () => assert.fail('invalid identity cannot launch'));
    assert.equal(result.identity, null); assert.equal(result.settled, true); assert.equal(result.observerPid, null);
  }
});

for (const mode of ['cancel', 'deadline', 'overflow']) {
  test(`stalled Darwin ps ${mode} stays bounded/unresolved without any signal or late promotion`,
    { skip: process.platform !== 'darwin' }, async () => {
      const stop = new AbortController(), child = new EventEmitter(); child.pid = 31337;
      child.stdout = new PassThrough(); let signals = 0, launchOptions;
      child.kill = () => { signals++; assert.fail('unverified observer is never signalled'); };
      const pending = observeGoalDockerProcess(process.pid, stop.signal, (file, args, options) => {
        assert.equal(file, '/bin/ps'); assert.deepEqual(args.slice(0, 2), ['-p', String(process.pid)]);
        launchOptions = options; return child;
      });
      assert(pending instanceof Promise);
      let ticked = false; await new Promise(resolve => setImmediate(() => { ticked = true; resolve(); }));
      assert.equal(ticked, true, 'query must not block parent event loop');
      if (mode === 'cancel') stop.abort();
      if (mode === 'overflow') child.stdout.write(Buffer.alloc(4097));
      const result = await pending;
      assert.equal(result.settled, false); assert.equal(result.identity, null); assert.equal(result.observerPid, 31337);
      assert.equal(signals, 0); assert.equal(launchOptions.shell, false); assert.equal(launchOptions.detached, true);
      child.stdout.emit('data', Buffer.from(`${process.pid} 1 1 Mon Jan 1 00:00:00 2026\n`));
      child.emit('close', 0);
      assert.equal(result.settled, false, 'late query completion cannot promote UNKNOWN');
    });
}
