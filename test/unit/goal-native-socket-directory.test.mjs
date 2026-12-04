// Inert filesystem fixtures only: no Goal, SDK, channel, socket listener or grants.
import test from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readlink,
  rename,
  rmdir,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { basename, dirname } from "node:path";
import { createGoalNativeSocketDirectory } from "../../.tmp/unit/goal-native-socket-directory.js";
import { goalSocketTemporaryParent } from "../../.tmp/unit/goal-workflow-runtime.js";

async function fixture() {
  const resource = await createGoalNativeSocketDirectory();
  const root = dirname(resource.socketPath);
  return { resource, root, identity: await lstat(root, { bigint: true }) };
}

async function present(path) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

function sameIdentity(actual, expected) {
  assert.equal(actual.dev, expected.dev);
  assert.equal(actual.ino, expected.ino);
  assert.equal(actual.uid, expected.uid);
}

// Cleanup touches only exact, still-identical inert entries made by this test.
// No recursive removal, force, retries, restoration or foreign-entry unlink.
async function removeFixtureEntry(path, expected) {
  const current = await present(path);
  if (!current) return;
  sameIdentity(current, expected);
  assert.equal(current.isDirectory(), false);
  await unlink(path);
}
async function removeFixtureDirectory(path, expected) {
  const current = await present(path);
  if (!current) return;
  sameIdentity(current, expected);
  assert.ok(current.isDirectory());
  await rmdir(path);
}

function identityFailure(error) {
  assert.match(error.message, /unresolved/);
  assert.match(
    error.cause?.message ?? "",
    /identity, type, owner or mode changed/,
  );
  return true;
}

test("fresh socket parent is private, short, nominal, immutable directory DATA only", async (t) => {
  const { resource, root, identity } = await fixture();
  t.after(async () => {
    await resource.close().catch(() => undefined);
    await removeFixtureDirectory(root, identity);
  });
  assert.ok(Object.isFrozen(resource));
  assert.deepEqual(Object.keys(resource).sort(), [
    "assertCurrent",
    "close",
    "socketPath",
  ]);
  assert.equal(basename(resource.socketPath), "requests.sock");
  assert.match(basename(root), /^pi-goal-native-socket-[A-Za-z0-9]{6}$/);
  assert.equal(
    dirname(root),
    goalSocketTemporaryParent("pi-goal-native-socket-", "requests.sock"),
  );
  assert.ok(Buffer.byteLength(resource.socketPath) <= 103);
  assert.ok(identity.isDirectory());
  assert.equal(identity.uid, BigInt(process.geteuid()));
  assert.equal(identity.mode & 0o7777n, 0o700n);
  assert.throws(() => {
    resource.socketPath = "/not-owned/requests.sock";
  }, TypeError);
  await resource.assertCurrent();
  await resource.close();
  assert.equal(await present(root), undefined);
});

test("separate creations own fresh disjoint directories", async (t) => {
  const first = await fixture();
  t.after(async () => {
    await first.resource.close().catch(() => undefined);
    await removeFixtureDirectory(first.root, first.identity);
  });
  const second = await fixture();
  t.after(async () => {
    await second.resource.close().catch(() => undefined);
    await removeFixtureDirectory(second.root, second.identity);
  });
  assert.notEqual(first.root, second.root);
  assert.notEqual(first.identity.ino, second.identity.ino);
  await first.resource.close();
  await second.resource.assertCurrent();
  await second.resource.close();
});

test("adding/removing an inert socket-named entry and changing mtime does not invalidate custody", async (t) => {
  const { resource, root, identity } = await fixture();
  let entry;
  t.after(async () => {
    await resource.close().catch(() => undefined);
    if (entry) await removeFixtureEntry(resource.socketPath, entry);
    await removeFixtureDirectory(root, identity);
  });
  await writeFile(resource.socketPath, "inert, not a socket", {
    flag: "wx",
    mode: 0o600,
  });
  entry = await lstat(resource.socketPath, { bigint: true });
  await utimes(root, 100, 100);
  assert.notEqual(
    (await lstat(root, { bigint: true })).mtimeNs,
    identity.mtimeNs,
  );
  await resource.assertCurrent();
  await removeFixtureEntry(resource.socketPath, entry);
  await resource.assertCurrent();
  await resource.close();
  assert.equal(await present(root), undefined);
});

test("nonempty close preserves evidence and its failed promise is never retried, even once empty", async (t) => {
  const { resource, root, identity } = await fixture();
  await writeFile(resource.socketPath, "owned inert evidence", {
    flag: "wx",
    mode: 0o600,
  });
  const entry = await lstat(resource.socketPath, { bigint: true });
  t.after(async () => {
    await resource.close().catch(() => undefined);
    await removeFixtureEntry(resource.socketPath, entry);
    await removeFixtureDirectory(root, identity);
  });
  await resource.assertCurrent();
  const closed = resource.close();
  assert.strictEqual(resource.close(), closed);
  await assert.rejects(closed, (error) => {
    assert.match(error.message, /close unresolved/);
    assert.match(error.cause?.code ?? "", /^(ENOTEMPTY|EEXIST)$/);
    return true;
  });
  assert.equal(
    await readFile(resource.socketPath, "utf8"),
    "owned inert evidence",
  );
  sameIdentity(await lstat(root, { bigint: true }), identity);
  await removeFixtureEntry(resource.socketPath, entry);
  assert.strictEqual(resource.close(), closed);
  await assert.rejects(resource.close(), /close unresolved/);
  sameIdentity(await lstat(root, { bigint: true }), identity);
  await assert.rejects(resource.assertCurrent(), /closing or closed/);
});

for (const operation of ["assertCurrent", "close"]) {
  test(`${operation} refuses a static replacement directory and preserves both roots`, async (t) => {
    const { resource, root, identity } = await fixture();
    const held = `${root}.held`;
    await rename(root, held);
    await mkdir(root, { mode: 0o700 });
    const replacement = await lstat(root, { bigint: true });
    t.after(async () => {
      await resource.close().catch(() => undefined);
      await removeFixtureDirectory(root, replacement);
      await removeFixtureDirectory(held, identity);
    });
    await assert.rejects(resource[operation](), identityFailure);
    await assert.rejects(resource.close(), /unresolved/);
    sameIdentity(await lstat(root, { bigint: true }), replacement);
    sameIdentity(await lstat(held, { bigint: true }), identity);
  });

  test(`${operation} refuses a symlink back to its pinned original directory`, async (t) => {
    const { resource, root, identity } = await fixture();
    const held = `${root}.held`;
    await rename(root, held);
    await symlink(held, root);
    const link = await lstat(root, { bigint: true });
    t.after(async () => {
      await resource.close().catch(() => undefined);
      await removeFixtureEntry(root, link);
      await removeFixtureDirectory(held, identity);
    });
    await assert.rejects(resource[operation](), identityFailure);
    await assert.rejects(resource.close(), /unresolved/);
    assert.ok((await lstat(root)).isSymbolicLink());
    assert.equal(await readlink(root), held);
    sameIdentity(await lstat(held, { bigint: true }), identity);
  });

  test(`${operation} refuses permission drift without repairing or deleting the directory`, async (t) => {
    const { resource, root, identity } = await fixture();
    t.after(async () => {
      await resource.close().catch(() => undefined);
      await removeFixtureDirectory(root, identity);
    });
    await chmod(root, 0o750);
    await assert.rejects(resource[operation](), identityFailure);
    await assert.rejects(resource.close(), /unresolved/);
    const retained = await lstat(root, { bigint: true });
    sameIdentity(retained, identity);
    assert.equal(retained.mode & 0o7777n, 0o750n);
  });
}

test("parallel close publishes one promise, joins admitted checks and prevents post-close checks", async (t) => {
  const { resource, root, identity } = await fixture();
  t.after(async () => {
    await resource.close().catch(() => undefined);
    await removeFixtureDirectory(root, identity);
  });
  const admitted = Array.from({ length: 16 }, () => resource.assertCurrent());
  const closed = resource.close();
  for (let i = 0; i < 16; i++) assert.strictEqual(resource.close(), closed);
  await assert.rejects(resource.assertCurrent(), /closing or closed/);
  await Promise.all([...admitted, closed]);
  assert.strictEqual(resource.close(), closed);
  assert.equal(await present(root), undefined);
  await assert.rejects(resource.assertCurrent(), /closing or closed/);
});
