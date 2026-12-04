// Real local store leases only, NOT original Goal/H1/SDK/paid authority.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { queueRunLeaseAfterRelease, withRunLease, workflowRunDir,
  setRunLeaseTestHooksForTests } from "../../.tmp/unit/store.js";
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "goal-initial-release-"));
  t.after(async () => { setRunLeaseTestHooksForTests(); await rm(cwd, { recursive: true, force: true }); });
  return { cwd, id: "root", lock: join(workflowRunDir(cwd, "root"), "supervisor.lock") };
}

test("actual store: wait-only handle resolves after physical release AND original observer", async t => {
  const { cwd, id, lock } = await fixture(t), releasing = deferred(), allowRelease = deferred();
  let handle, wait, settled = false, observed = 0;
  setRunLeaseTestHooksForTests({ async onBeforeReleaseLockRename() {
    assert.equal(existsSync(lock), true); releasing.resolve(); await allowRelease.promise;
  } });
  const running = withRunLease(cwd, id, async () => {
    handle = queueRunLeaseAfterRelease(cwd, id);
    assert.ok(Object.isFrozen(handle)); assert.deepEqual(Object.keys(handle), ["wait", "retire"]);
    wait = handle.wait(new AbortController().signal).then(() => {
      assert.equal(existsSync(lock), false); assert.equal(observed, 1); settled = true;
    });
    return "original-action";
  }, () => { assert.equal(existsSync(lock), false); observed++; return undefined; });
  try { await releasing.promise; assert.equal(settled, false); assert.equal(observed, 0); }
  finally { allowRelease.resolve(); }
  assert.equal(await running, "original-action"); await wait; assert.equal(settled, true);
  handle.retire(); await assert.rejects(handle.wait(new AbortController().signal), /refused/);
});

test("actual store: missing/foreign live owner and absent original observer refuse", async t => {
  const { cwd, id } = await fixture(t);
  assert.throws(() => queueRunLeaseAfterRelease(cwd, id), /original live/);
  await withRunLease(cwd, id, async () => {
    assert.throws(() => queueRunLeaseAfterRelease(cwd, "other"), /original live/);
    assert.throws(() => queueRunLeaseAfterRelease(join(cwd, "other"), id), /original live/);
  }, () => undefined);
  await assert.rejects(withRunLease(cwd, id, async () => queueRunLeaseAfterRelease(cwd, id)), /original live/);
});

for (const mode of ["action", "unconfirmed", "observer", "async-observer"]) {
  test(`actual store: ${mode} retires the wait without authorizing SDK entry`, async t => {
    const { cwd, id } = await fixture(t); let wait;
    if (mode === "unconfirmed") setRunLeaseTestHooksForTests({ onBeforeReleaseLockRename() { throw Error("fixture-release-failure"); } });
    const running = withRunLease(cwd, id, async () => {
      wait = queueRunLeaseAfterRelease(cwd, id).wait(new AbortController().signal); void wait.catch(() => {});
      if (mode === "action") throw Error("fixture-action-failure");
      return 7;
    }, () => {
      if (mode === "observer") throw Error("fixture-observer-failure");
      if (mode === "async-observer") return Promise.reject(Error("fixture-invalid-observer"));
      return undefined;
    });
    if (mode === "unconfirmed") assert.equal(await running, 7);
    else await assert.rejects(running, /fixture-|return undefined synchronously/);
    await assert.rejects(wait, /wait refused/);
  });
}

test("actual store: retirement before release cannot be reopened by a later successful lease", async t => {
  const { cwd, id } = await fixture(t); let handle, wait;
  await withRunLease(cwd, id, async () => {
    handle = queueRunLeaseAfterRelease(cwd, id);
    wait = handle.wait(new AbortController().signal); void wait.catch(() => {}); handle.retire();
  }, () => undefined);
  await assert.rejects(wait, /wait refused/);
  await withRunLease(cwd, id, async () => 1, () => undefined);
  await assert.rejects(handle.wait(new AbortController().signal), /wait refused/);
});
