// Ordinary new-temp filesystem primitives only. No original Goal, TUI, paid
// consent, provider execution or production authority is simulated here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  prepareGoalWorkspaceHost,
  observeGoalWorkspaceReferences,
} from "../../.tmp/unit/goal-workspace-host.js";
import { goalHash } from "../../.tmp/unit/goal-json.js";

async function fixture(
  t,
  { mode = "mutation", executable = false, large = false } = {},
) {
  const root = await fs.realpath(
    await fs.mkdtemp(join(tmpdir(), "goal-host-publication-")),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true })); // This new owned fixture, once.
  const origin = join(root, "origin");
  await fs.mkdir(origin);
  const content = large
    ? "original large input\n".repeat(700)
    : "original candidate\n";
  await fs.writeFile(join(origin, "output.txt"), content);
  await fs.chmod(join(origin, "output.txt"), executable ? 0o755 : 0o644);
  await fs.writeFile(join(origin, "other.txt"), "other candidate\n");
  await fs.writeFile(
    join(origin, "reference-only.txt"),
    "R-only; never writable\n",
  );
  await fs.writeFile(join(origin, "reference.txt"), "original reference\n");
  await fs.chmod(join(origin, "reference.txt"), 0o444);
  await fs.writeFile(join(origin, "protected.txt"), "P-only; never writable\n");
  let actorActive = true,
    actorCalls = 0,
    actorHook;
  const actorCheck = async () => {
    actorCalls++;
    if (!actorActive) throw Error("fixture actor retired");
    await actorHook?.();
  };
  const actorGuard = {
    assertCurrent: actorCheck,
    assertLive() {
      actorCalls++;
      if (!actorActive) throw Error("fixture actor retired");
    },
  };
  const request = {
    originRoot: origin,
    workspaceRoot: join(root, "candidate"),
    artifactRoot: join(root, "artifacts"),
    workspaceId: "host-publication-primitive",
    mode,
    repository: "nonGit",
    scope: ["missing.txt", "nested/new/output.txt", "other.txt", "output.txt"],
    referencePaths: ["reference-only.txt", "reference.txt"],
    protectedPaths: ["protected.txt", "reference.txt"],
  };
  const expectedReferenceManifest =
    await observeGoalWorkspaceReferences(request);
  const host = await prepareGoalWorkspaceHost(
    { ...request, expectedReferenceManifest },
    actorGuard,
  );
  const candidate = await host.inspectCandidate();
  let publicationActive = true,
    currentCalls = 0,
    liveCalls = 0,
    publicationHook;
  const guard = {
    async assertCurrent() {
      currentCalls++;
      if (!publicationActive) throw Error("fixture publication revoked");
      await publicationHook?.();
    },
    assertLive() {
      liveCalls++;
      if (!publicationActive) throw Error("fixture publication revoked");
    },
  };
  return {
    root,
    origin,
    host,
    candidate,
    guard,
    actorGuard,
    content,
    target: join(root, "candidate", "output.txt"),
    retireActor() {
      actorActive = false;
    },
    revokePublication() {
      publicationActive = false;
    },
    restorePublication() {
      publicationActive = true;
    },
    setPublicationHook(hook) {
      publicationHook = hook;
    },
    setActorHook(hook) {
      actorHook = hook;
    },
    counts() {
      return { actorCalls, currentCalls, liveCalls };
    },
  };
}
const fileDigest = (candidate, path) =>
  goalHash(candidate.files.find((file) => file.path === path).value);
const publish = (
  f,
  {
    path = "output.txt",
    candidate = f.candidate,
    hash = goalHash(candidate),
    digest = fileDigest(candidate, path),
    content = "native bounded output\n",
    guard = f.guard,
  } = {},
) => f.host.publishExecutionOutput(path, hash, digest, content, guard);
async function fenced(f) {
  await assert.rejects(publish(f), /permanently fenced/);
}
async function patch(t, name, replacement) {
  const original = fs[name];
  fs[name] = replacement(original);
  syncBuiltinESMExports();
  t.after(() => {
    fs[name] = original;
    syncBuiltinESMExports();
  });
}

test("host publication uses a separate restriction after actor retirement and returns fresh explicit CAS metadata", async (t) => {
  const f = await fixture(t);
  f.retireActor();
  // Trigger the actor guard's permanent write fence, not merely a local flag.
  await assert.rejects(
    f.host.writeCandidate(
      "output.txt",
      fileDigest(f.candidate, "output.txt"),
      "actor write",
    ),
    /actor retired/,
  );
  const before = f.counts();
  const next = await publish(f, { content: "결과\n" });
  assert.equal(await fs.readFile(f.target, "utf8"), "결과\n");
  assert.notEqual(goalHash(next), goalHash(f.candidate));
  assert.deepEqual(next, await f.host.inspectCandidate());
  const last = await publish(f, {
    path: "missing.txt",
    candidate: next,
    content: "",
  });
  assert.equal(
    await fs.readFile(join(f.host.workspaceRoot, "missing.txt"), "utf8"),
    "",
  );
  assert.equal(
    last.files.find((file) => file.path === "missing.txt").value.hex,
    "",
  );
  const nested = await publish(f, {
    path: "nested/new/output.txt",
    candidate: last,
    content: "nested output\n",
  });
  assert.equal(
    await fs.readFile(
      join(f.host.workspaceRoot, "nested/new/output.txt"),
      "utf8",
    ),
    "nested output\n",
  );
  assert.deepEqual(nested, await f.host.inspectCandidate());
  assert.equal(f.counts().actorCalls, before.actorCalls);
  assert.ok(f.counts().currentCalls > 3);
  assert.ok(f.counts().liveCalls > f.counts().currentCalls);
  assert.equal(
    await fs.readFile(join(f.origin, "output.txt"), "utf8"),
    f.content,
  );
  assert.equal(
    await fs.readFile(join(f.origin, "reference.txt"), "utf8"),
    "original reference\n",
  );
  await assert.rejects(
    f.host.writeCandidate(
      "output.txt",
      fileDigest(last, "output.txt"),
      "still retired",
    ),
    /guard unavailable or revoked/,
  );
});

test("previously captured large candidate files can be replaced without invoking the retired actor", async (t) => {
  const f = await fixture(t, { large: true });
  f.retireActor();
  const before = f.counts().actorCalls;
  const next = await publish(f);
  assert.equal(
    next.files.find((file) => file.path === "output.txt").value.kind,
    "file",
  );
  assert.equal(f.counts().actorCalls, before);
  assert.equal(await fs.readFile(f.target, "utf8"), "native bounded output\n");
});

test("publication preserves actual original executable/nonexecutable modes, independent of umask", async (t) => {
  for (const executable of [false, true])
    await t.test(String(executable), async (t) => {
      const f = await fixture(t, { executable });
      f.retireActor();
      const previous = process.umask(0o077);
      try {
        await publish(f);
      } finally {
        process.umask(previous);
      }
      assert.equal(
        (await fs.stat(f.target)).mode & 0o7777,
        executable ? 0o755 : 0o644,
      );
      assert.equal(
        (await fs.stat(join(f.origin, "output.txt"))).mode & 0o7777,
        executable ? 0o755 : 0o644,
      );
    });
});

test("missing, actor-owned and revoked publication restrictions deny and remain fenced after restoration", async (t) => {
  for (const kind of [
    "missing",
    "actor",
    "revoked",
    "async-failure",
    "live-failure",
  ])
    await t.test(kind, async (t) => {
      const f = await fixture(t);
      f.retireActor();
      let guard = f.guard;
      if (kind === "missing") guard = undefined;
      if (kind === "actor") guard = f.actorGuard;
      if (kind === "revoked") f.revokePublication();
      if (kind === "async-failure")
        f.setPublicationHook(() => {
          throw Error("fixture durable restriction failed");
        });
      if (kind === "live-failure")
        guard = {
          assertCurrent() {},
          assertLive() {
            throw Error("fixture live restriction failed");
          },
        };
      await assert.rejects(
        f.host.publishExecutionOutput(
          "output.txt",
          goalHash(f.candidate),
          fileDigest(f.candidate, "output.txt"),
          "denied",
          guard,
        ),
        /restriction guard|revoked|restriction failed/,
      );
      f.restorePublication();
      f.setPublicationHook(undefined);
      await fenced(f);
      assert.equal(await fs.readFile(f.target, "utf8"), f.content);
    });
});

test("read-only, R-only, R/P, P-only and outside W paths cannot publish", async (t) => {
  await t.test("read-only", async (t) => {
    const f = await fixture(t, { mode: "read-only" });
    await assert.rejects(publish(f), /mutation mode/);
    await fenced(f);
    assert.equal(
      await fs.readFile(join(f.origin, "output.txt"), "utf8"),
      f.content,
    );
  });
  for (const path of [
    "reference-only.txt",
    "reference.txt",
    "protected.txt",
    "outside.txt",
    "../escape.txt",
  ])
    await t.test(path, async (t) => {
      const f = await fixture(t);
      f.retireActor();
      await assert.rejects(
        publish(f, { path, digest: goalHash(null) }),
        /original W scope|workspace path|ambiguous path/i,
      );
      await fenced(f);
      assert.equal(await fs.readFile(f.target, "utf8"), f.content);
    });
});

test("whole candidate and exact file commitments are both required; stale observations cannot be retried", async (t) => {
  for (const kind of ["candidate", "file", "other-file-drift", "malformed"])
    await t.test(kind, async (t) => {
      const f = await fixture(t);
      f.retireActor();
      const input =
        kind === "candidate"
          ? { hash: "f".repeat(64) }
          : kind === "file"
            ? { digest: "e".repeat(64) }
            : kind === "malformed"
              ? { hash: "not-a-digest" }
              : {};
      if (kind === "other-file-drift")
        await fs.writeFile(
          join(f.host.workspaceRoot, "other.txt"),
          "changed W",
        );
      await assert.rejects(
        publish(f, input),
        /commitment changed|invalid digest/,
      );
      await fenced(f);
      assert.equal(await fs.readFile(f.target, "utf8"), f.content);
    });
});

test("successful publication requires a fresh next CAS and pins the original restriction object", async (t) => {
  for (const kind of ["stale", "guard-change"])
    await t.test(kind, async (t) => {
      const f = await fixture(t);
      f.retireActor();
      const next = await publish(f);
      const input =
        kind === "stale"
          ? {}
          : { candidate: next, guard: { assertCurrent() {}, assertLive() {} } };
      await assert.rejects(
        publish(f, input),
        /commitment changed|original restriction guard changed/,
      );
      await fenced(f);
      assert.equal(
        await fs.readFile(f.target, "utf8"),
        "native bounded output\n",
      );
    });
});

test("reference bytes, mode and identity drift are current checks, even with the actor retired", async (t) => {
  for (const kind of ["bytes", "mode", "identity"])
    await t.test(kind, async (t) => {
      const f = await fixture(t);
      f.retireActor();
      const path = join(f.origin, "reference.txt");
      if (kind === "bytes") {
        await fs.chmod(path, 0o644);
        await fs.writeFile(path, "drift");
        await fs.chmod(path, 0o444);
      }
      if (kind === "mode") await fs.chmod(path, 0o644);
      if (kind === "identity") {
        await fs.unlink(path);
        await fs.writeFile(path, "original reference\n");
        await fs.chmod(path, 0o444);
      }
      await assert.rejects(publish(f), /drift|changed/);
      await fenced(f);
      assert.equal(await fs.readFile(f.target, "utf8"), f.content);
    });
});

test("target aliases, mode drift and extra workspace entries deny before publication", async (t) => {
  for (const kind of ["symlink", "hardlink", "mode", "extra"])
    await t.test(kind, async (t) => {
      const f = await fixture(t);
      f.retireActor();
      if (kind === "symlink") {
        await fs.unlink(f.target);
        await fs.symlink(join(f.origin, "output.txt"), f.target);
      }
      if (kind === "hardlink") {
        await fs.unlink(f.target);
        await fs.link(join(f.origin, "output.txt"), f.target);
      }
      if (kind === "mode") await fs.chmod(f.target, 0o755);
      if (kind === "extra")
        await fs.writeFile(
          join(f.host.workspaceRoot, "foreign.txt"),
          "sentinel",
        );
      await assert.rejects(
        publish(f),
        /symlink|ELOOP|one-link|commitment changed|extra write/,
      );
      await fenced(f);
      assert.equal(
        await fs.readFile(join(f.origin, "output.txt"), "utf8"),
        f.content,
      );
    });
});

test("bounded UTF-8 publication refuses excess bytes and lossy content encoding", async (t) => {
  for (const content of ["x".repeat(8193), "界".repeat(3000), "\ud800"])
    await t.test(String(content.length), async (t) => {
      const f = await fixture(t);
      f.retireActor();
      await assert.rejects(publish(f, { content }), /bounded UTF-8/);
      await fenced(f);
      assert.equal(await fs.readFile(f.target, "utf8"), f.content);
    });
  await t.test("exact bound", async (t) => {
    const f = await fixture(t);
    f.retireActor();
    await publish(f, { content: "x".repeat(8192) });
    assert.equal((await fs.stat(f.target)).size, 8192);
  });
});

test("unfinished uploads refuse immediately without actor guard joins or upload cleanup", async (t) => {
  const f = await fixture(t);
  const receipt = await f.host.beginCandidateReplacement({
    path: "output.txt",
    expectedDigest: fileDigest(f.candidate, "output.txt"),
    attemptKey: "fixture-upload",
    operationId: "fixture-begin",
    bytes: 10,
  });
  const staged = join(f.root, "artifacts", "uploads", receipt.uploadId);
  f.retireActor();
  const before = f.counts().actorCalls;
  await assert.rejects(publish(f), /unfinished upload/);
  await fenced(f);
  assert.equal(f.counts().actorCalls, before);
  assert.equal((await fs.stat(staged)).size, 0);
  assert.equal(await fs.readFile(f.target, "utf8"), f.content);
});

test("pending actor mutation is refused rather than joined, and a denial does not revive its guard", async (t) => {
  const f = await fixture(t);
  let entered, release;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const held = new Promise((resolve) => {
    release = resolve;
  });
  f.setActorHook(async () => {
    entered();
    await held;
  });
  const writing = f.host.writeCandidate(
    "output.txt",
    fileDigest(f.candidate, "output.txt"),
    "must not write",
  );
  const rejected = assert.rejects(writing, /actor retired/);
  try {
    await started;
    await assert.rejects(publish(f), /pending operation/);
    await fenced(f);
    assert.equal(await fs.readFile(f.target, "utf8"), f.content);
  } finally {
    f.retireActor();
    release();
    await rejected;
  }
});

test("concurrent publication is refused without joining and permanently fences the in-flight observation", async (t) => {
  const f = await fixture(t);
  f.retireActor();
  let entered, release;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const held = new Promise((resolve) => {
    release = resolve;
  });
  f.setPublicationHook(async () => {
    entered();
    await held;
  });
  const publishing = publish(f);
  const rejected = assert.rejects(publishing, /permanently fenced/);
  try {
    await started;
    await assert.rejects(publish(f), /concurrent publication refused/);
    await assert.rejects(
      f.host.inspectCandidate(),
      /publication is in progress/,
    );
  } finally {
    release();
    await rejected;
  }
  await fenced(f);
  assert.equal(await fs.readFile(f.target, "utf8"), f.content);
});

test("same-content physical target replacement at the final seam cannot overwrite foreign bytes", async (t) => {
  const f = await fixture(t);
  f.retireActor();
  const foreign = join(f.root, "foreign.txt");
  await fs.writeFile(foreign, f.content);
  await fs.chmod(foreign, 0o644);
  let replaced = false;
  await patch(
    t,
    "lstat",
    (original) =>
      async function (path, ...args) {
        if (
          path === f.target &&
          !replaced &&
          (await fs.readdir(join(f.root, "artifacts", "uploads"))).some(
            (name) => name.startsWith("publication-"),
          )
        ) {
          // Trigger only after private staging reached its final original mode.
          const names = await fs.readdir(join(f.root, "artifacts", "uploads"));
          const staged = names.find((name) => name.startsWith("publication-"));
          if (
            staged &&
            ((await fs.stat(join(f.root, "artifacts", "uploads", staged)))
              .mode &
              0o777) ===
              0o644
          ) {
            replaced = true;
            await fs.rename(foreign, f.target);
          }
        }
        return original(path, ...args);
      },
  );
  await assert.rejects(publish(f), /target changed at publication seam/);
  await fenced(f);
  assert.equal(replaced, true);
  assert.equal(await fs.readFile(f.target, "utf8"), f.content);
});

test("async revocation before final publication is observed by synchronous live checks", async (t) => {
  for (const seam of ["open", "rename"])
    await t.test(seam, async (t) => {
      const f = await fixture(t);
      f.retireActor();
      let reached = false;
      await patch(
        t,
        seam === "open" ? "open" : "lstat",
        (original) =>
          async function (path, ...args) {
            const result = await original(path, ...args);
            if (
              !reached &&
              (seam === "open"
                ? String(path).includes("/uploads/publication-")
                : path === f.target &&
                  (await fs.readdir(join(f.root, "artifacts", "uploads"))).some(
                    (name) => name.startsWith("publication-"),
                  ))
            ) {
              reached = true;
              f.revokePublication();
            }
            return result;
          },
      );
      await assert.rejects(publish(f), /publication revoked/);
      f.restorePublication();
      await fenced(f);
      assert.equal(reached, true);
      assert.equal(await fs.readFile(f.target, "utf8"), f.content);
    });
});

test("a syscall failure after actual publication retains UNKNOWN, the initial failure, and a permanent fence", async (t) => {
  const f = await fixture(t);
  f.retireActor();
  let performed = false;
  await patch(
    t,
    "rename",
    (original) =>
      async function (source, target, ...args) {
        if (
          String(source).includes("/uploads/publication-") &&
          target === f.target
        ) {
          await original(source, target, ...args);
          performed = true;
          throw Error("fixture publication response lost after rename");
        }
        return original(source, target, ...args);
      },
  );
  await assert.rejects(publish(f), /response lost after rename/);
  assert.equal(performed, true);
  assert.equal(await fs.readFile(f.target, "utf8"), "native bounded output\n");
  await assert.rejects(
    publish(f),
    (error) =>
      /permanently fenced/.test(error.message) &&
      /response lost after rename/.test(error.cause?.message),
  );
});

test("guard callbacks cannot change candidate/reference observations across their async yield", async (t) => {
  for (const kind of ["candidate", "reference"])
    await t.test(kind, async (t) => {
      const f = await fixture(t);
      f.retireActor();
      let changed = false;
      f.setPublicationHook(async () => {
        if (changed) return;
        changed = true;
        const path =
          kind === "candidate"
            ? join(f.host.workspaceRoot, "other.txt")
            : join(f.origin, "reference-only.txt");
        await fs.writeFile(path, "changed during restriction check");
      });
      await assert.rejects(publish(f), /commitment changed|drift/);
      await fenced(f);
      assert.equal(await fs.readFile(f.target, "utf8"), f.content);
    });
});

test("special original permission drift is not lost through normalized W metadata", async (t) => {
  const f = await fixture(t);
  f.retireActor();
  await fs.chmod(join(f.origin, "output.txt"), 0o1644);
  await assert.rejects(publish(f), /original mode changed or unsupported/);
  await fenced(f);
  assert.equal(await fs.readFile(f.target, "utf8"), f.content);
});

test("staging write/close failures preserve both initial evidence and new private staging without a retry", async (t) => {
  const f = await fixture(t);
  f.retireActor();
  let closes = 0,
    writes = 0;
  await patch(
    t,
    "open",
    (original) =>
      async function (path, ...args) {
        const file = await original(path, ...args);
        if (String(path).includes("/uploads/publication-")) {
          const close = file.close.bind(file);
          file.write = async () => {
            writes++;
            throw Error("fixture staging write failed");
          };
          file.close = async () => {
            closes++;
            await close();
            throw Error("fixture staging close failed");
          };
        }
        return file;
      },
  );
  await assert.rejects(
    publish(f),
    (error) =>
      error instanceof AggregateError &&
      error.errors.some((error) =>
        /staging write failed/.test(error.message),
      ) &&
      error.errors.some((error) => /staging close failed/.test(error.message)),
  );
  await fenced(f);
  assert.equal(closes, 1);
  assert.equal(writes, 1);
  assert.equal(
    (await fs.readdir(join(f.root, "artifacts", "uploads"))).filter((name) =>
      name.startsWith("publication-"),
    ).length,
    1,
  );
  assert.equal(await fs.readFile(f.target, "utf8"), f.content);
});

test("a concurrently created null target is preserved and cannot be overwritten by publication", async (t) => {
  const f = await fixture(t);
  f.retireActor();
  const target = join(f.host.workspaceRoot, "missing.txt");
  let created = false;
  await patch(
    t,
    "link",
    (original) =>
      async function (source, destination, ...args) {
        if (
          String(source).includes("/uploads/publication-") &&
          destination === target
        ) {
          created = true;
          await fs.writeFile(target, "foreign null-CAS winner");
        }
        return original(source, destination, ...args);
      },
  );
  await assert.rejects(publish(f, { path: "missing.txt" }), /EEXIST/);
  await fenced(f);
  assert.equal(created, true);
  assert.equal(await fs.readFile(target, "utf8"), "foreign null-CAS winner");
});

test("publication does not recapture uncatalogued artifacts using the retired actor", async (t) => {
  const f = await fixture(t);
  f.retireActor();
  await fs.writeFile(
    join(f.host.workspaceRoot, "other.txt"),
    "uncatalogued\n".repeat(1000),
  );
  const before = f.counts().actorCalls;
  await assert.rejects(publish(f), /previously captured candidate artifacts/);
  await fenced(f);
  assert.equal(f.counts().actorCalls, before);
  assert.equal(await fs.readFile(f.target, "utf8"), f.content);
});
