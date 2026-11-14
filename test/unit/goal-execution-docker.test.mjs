import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
// Native TS stripping is available at the package's Node >=22.19 baseline.
// This standalone module's tests need no ignored dependencies, build, or daemon.
import {
  goalDockerInputManifestDigest,
  runGoalDockerJob,
} from "../../src/goal-execution-docker.ts";

const IMAGE = `sha256:${"a".repeat(64)}`;
const ID = "b".repeat(64);
const roots = [];
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
async function unlock(path) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) return;
  await chmod(path, 0o700);
  for (const child of await readdir(path)) await unlock(join(path, child));
}
after(async () => {
  for (const root of roots) {
    await unlock(root);
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture(overrides = {}) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "goal-docker-unit-")),
  );
  roots.push(root);
  const inputRoot = join(root, "input");
  await mkdir(join(inputRoot, "src"), { recursive: true });
  const source = Buffer.from('print("hello")\n');
  await writeFile(join(inputRoot, "src", "main.py"), source, { mode: 0o444 });
  await chmod(join(inputRoot, "src"), 0o555);
  await chmod(inputRoot, 0o555);
  const manifest = {
    schema: "goal-docker-input-v1",
    files: [
      {
        path: "src/main.py",
        bytes: source.length,
        sha256: sha256(source),
        mode: 0o444,
      },
    ],
  };
  return {
    root,
    options: {
      dockerExecutable: "/trusted/bin/docker",
      daemonEndpoint: "unix:///trusted/run/docker.sock",
      imageId: IMAGE,
      inputRoot,
      manifest,
      expectedManifestSha256: goalDockerInputManifestDigest(manifest),
      entryPath: "src/main.py",
      evidenceRoot: join(root, "evidence"),
      assertCurrent: () => {},
      limits: {
        cpus: 0.5,
        memoryBytes: 64 * 1024 * 1024,
        pids: 32,
        scratchBytes: 8 * 1024 * 1024,
        wallMs: 5_000,
        stdoutBytes: 4096,
        stderrBytes: 4096,
        controlTimeoutMs: 500,
      },
      ...overrides,
    },
  };
}
const outcome = (exitCode = 0, extra = {}) => ({
  exitCode,
  signal: null,
  closed: true,
  ...extra,
});
async function untilAborted(signal) {
  if (!signal.aborted)
    await new Promise((resolve) =>
      signal.addEventListener("abort", resolve, { once: true }),
    );
}
class FakeDocker {
  calls = [];
  state = null;
  name = null;
  nonce = null;
  inspectionCount = 0;
  output = Buffer.from("hello\n");
  stderr = Buffer.from([0xff, 0x00, 0x0a]);
  code = 0;
  hook;
  constructor(hook) {
    this.hook = hook;
  }
  run = async (request) => {
    const args = request.argv.slice(4);
    const call = { request, args, action: `${args[0]} ${args[1]}` };
    this.calls.push(call);
    if (call.action === "container create") {
      this.name = args[args.indexOf("--name") + 1];
      this.nonce = args
        .filter((value, index) => args[index - 1] === "--label")
        .find((value) => value.startsWith("io.pi.goal-execution.nonce="))
        .split("=")[1];
    }
    if (call.action === "container inspect") this.inspectionCount++;
    const custom = await this.hook?.(call, this);
    if (custom !== undefined) return custom;
    if (call.action === "image inspect") {
      request.onStdout(
        Buffer.from(JSON.stringify({ id: IMAGE, os: "linux", volumes: null })),
      );
      return outcome();
    }
    if (call.action === "container create") {
      this.state = "created";
      request.onStdout(Buffer.from(`${ID}\n`));
      return outcome();
    }
    if (call.action === "container inspect") {
      const target = args.at(-1);
      if (this.state === null) {
        request.onStderr(Buffer.from(`Error: No such container: ${target}\n`));
        return outcome(1);
      }
      this.emitInspection(request);
      return outcome();
    }
    if (call.action === "container start") {
      this.state = "running";
      request.onStdout(this.output);
      request.onStderr(this.stderr);
      this.state = "exited";
      return outcome(this.code);
    }
    if (call.action === "container kill" || call.action === "container stop") {
      this.state = "exited";
      request.onStdout(Buffer.from(`${ID}\n`));
      return outcome();
    }
    if (call.action === "container rm") {
      this.state = null;
      request.onStdout(Buffer.from(`${ID}\n`));
      return outcome();
    }
    assert.fail(`Unexpected command ${call.action}`);
  };
  inspection(extra = {}) {
    return {
      id: ID,
      name: `/${this.name}`,
      image: IMAGE,
      labels: {
        "io.pi.goal-execution.backend": "python-docker-v1",
        "io.pi.goal-execution.nonce": this.nonce,
      },
      state: {
        Status: this.state,
        Running: this.state === "running",
        Dead: false,
        ExitCode: this.code,
        OOMKilled: false,
        Error: "",
      },
      ...extra,
    };
  }
  emitInspection(request, extra = {}) {
    request.onStdout(Buffer.from(JSON.stringify(this.inspection(extra))));
  }
  effects() {
    return this.calls.filter((call) =>
      ["container kill", "container stop", "container rm"].includes(
        call.action,
      ),
    );
  }
}

async function evidenceMatches(result) {
  for (const stream of [result.stdout, result.stderr]) {
    const bytes = await readFile(stream.path),
      info = await lstat(stream.path);
    assert.equal(bytes.length, stream.bytes);
    assert.equal(sha256(bytes), stream.sha256);
    assert.equal(info.mode & 0o7777, 0o400);
    assert.equal(info.nlink, 1);
    assert.equal(info.uid, process.getuid());
  }
}

test("exact fixed argv and scrubbed environment; binary complete evidence is sealed with a receipt", async () => {
  const { options } = await fixture();
  const envKeys = [
    "DOCKER_HOST",
    "DOCKER_CONTEXT",
    "DOCKER_CONFIG",
    "DOCKER_AUTH_CONFIG",
    "OPENAI_API_KEY",
    "SSH_AUTH_SOCK",
    "HTTP_PROXY",
  ];
  const saved = envKeys.map((key) => process.env[key]);
  envKeys.forEach((key) => {
    process.env[key] = "must-not-propagate";
  });
  const fake = new FakeDocker();
  let result;
  try {
    result = await runGoalDockerJob(options, fake.run);
  } finally {
    envKeys.forEach((key, index) => {
      if (saved[index] === undefined) delete process.env[key];
      else process.env[key] = saved[index];
    });
  }
  assert.equal(result.status, "completed");
  assert.equal(result.exitCode, 0);
  assert.equal(result.settled, true);
  assert.equal(result.cleanup.status, "removed");
  assert.equal(result.stdout.complete, true);
  assert.equal(result.stderr.complete, true);
  const config = join(options.evidenceRoot, "docker-config");
  for (const { request } of fake.calls) {
    assert.equal(request.executable, options.dockerExecutable);
    assert.deepEqual(request.argv.slice(0, 4), [
      "--config",
      config,
      "--host",
      options.daemonEndpoint,
    ]);
    assert.equal(request.cwd, config);
    assert.deepEqual(request.env, {
      PATH: "/usr/bin:/bin",
      HOME: config,
      DOCKER_CONFIG: config,
      LANG: "C",
      LC_ALL: "C",
    });
    assert.equal(Object.isFrozen(request), true);
    assert.equal(Object.isFrozen(request.argv), true);
  }
  const create = fake.calls.find(
    (call) => call.action === "container create",
  ).args;
  assert.deepEqual(create, [
    "container",
    "create",
    "--pull=never",
    "--name",
    result.containerName,
    "--label",
    "io.pi.goal-execution.backend=python-docker-v1",
    "--label",
    `io.pi.goal-execution.nonce=${fake.nonce}`,
    "--network=none",
    "--read-only",
    "--user",
    "65534:65534",
    "--cap-drop=ALL",
    "--security-opt",
    "no-new-privileges",
    "--init",
    "--cpus",
    "0.5",
    "--memory",
    "67108864",
    "--memory-swap",
    "67108864",
    "--pids-limit",
    "32",
    "--ipc=none",
    "--cgroupns=private",
    "--restart=no",
    "--log-driver=none",
    "--no-healthcheck",
    "--stop-timeout=1",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,nodev,size=8388608,nr_inodes=4096,mode=1777",
    "--mount",
    `type=bind,src=${options.inputRoot},dst=/input,readonly,bind-recursive=disabled,bind-propagation=rprivate`,
    "--workdir",
    "/input",
    "--env",
    "PATH=/usr/local/bin:/usr/bin:/bin",
    "--env",
    "HOME=/tmp",
    "--env",
    "TMPDIR=/tmp",
    "--entrypoint",
    "python3",
    IMAGE,
    "-I",
    "-B",
    "-c",
    'import runpy,sys; p=sys.argv[1]; sys.argv=[p]; sys.path.insert(0,"/input"); runpy.run_path(p,run_name="__main__")',
    "/input/src/main.py",
  ]);
  assert.deepEqual(
    fake.calls.find((call) => call.action === "container start").args,
    ["container", "start", "--attach", ID],
  );
  assert.match(result.containerName, /^pi-goal-[a-f0-9]{48}$/);
  for (const effect of fake.effects()) {
    assert.equal(effect.args.at(-1), ID);
    assert.equal(
      fake.calls[fake.calls.indexOf(effect) - 1].action,
      "container inspect",
    );
    assert.ok(!effect.args.includes("--force"));
  }
  await evidenceMatches(result);
  assert.deepEqual(
    JSON.parse(
      await readFile(join(options.evidenceRoot, "receipt.json"), "utf8"),
    ),
    result,
  );
  assert.equal((await lstat(options.evidenceRoot)).mode & 0o7777, 0o500);
  assert.equal((await lstat(config)).mode & 0o7777, 0o500);
  assert.equal((await lstat(join(config, "config.json"))).mode & 0o7777, 0o400);
});

test("invalid image, entry, roots, endpoint and unbounded limits are rejected before any transport", async () => {
  const { options } = await fixture();
  const bad = [
    { imageId: "python:latest" },
    { imageId: `sha256:${"A".repeat(64)}` },
    { imageId: IMAGE + "\n" },
    ...[
      "../main.py",
      "/src/main.py",
      "src//main.py",
      "src/./main.py",
      "src/main.py;echo",
      "src/other.py",
      "src/main.py\0",
    ].map((entryPath) => ({ entryPath })),
    { daemonEndpoint: "tcp://127.0.0.1:2375" },
    { daemonEndpoint: "unix://relative.sock" },
    { daemonEndpoint: "unix:///a/../docker.sock" },
    { dockerExecutable: "docker" },
    { inputRoot: options.inputRoot + ",target=/home" },
    { evidenceRoot: join(options.inputRoot, "evidence") },
    { expectedManifestSha256: "0".repeat(64) },
    { assertCurrent: undefined },
    ...[NaN, Infinity, 0, -1].map((cpus) => ({
      limits: { ...options.limits, cpus },
    })),
    ...[
      "memoryBytes",
      "pids",
      "scratchBytes",
      "wallMs",
      "stdoutBytes",
      "stderrBytes",
      "controlTimeoutMs",
    ].map((key) => ({ limits: { ...options.limits, [key]: Infinity } })),
  ];
  for (const override of bad) {
    const fake = new FakeDocker();
    await assert.rejects(
      runGoalDockerJob({ ...options, ...override }, fake.run),
    );
    assert.equal(fake.calls.length, 0);
  }
});

test("manifest rejects unsorted, duplicate, aliased, accessor and incomplete commitments", async () => {
  const { options } = await fixture();
  const file = options.manifest.files[0];
  for (const files of [
    [],
    [file, file],
    [{ ...file, path: "z.py" }, file],
    [{ ...file, path: "src" }, file],
    [{ ...file, mode: 0o644 }],
    [{ ...file, path: ".pi/private.py" }],
    [{ ...file, sha256: "not-hash" }],
  ]) {
    assert.throws(() =>
      goalDockerInputManifestDigest({ schema: "goal-docker-input-v1", files }),
    );
  }
  let invoked = false;
  const files = [];
  Object.defineProperty(files, "0", {
    enumerable: true,
    get() {
      invoked = true;
      throw new Error("must not execute");
    },
  });
  assert.throws(() =>
    goalDockerInputManifestDigest({ schema: "goal-docker-input-v1", files }),
  );
  assert.equal(invoked, false);
});

test("full materialization rejects writable files/directories, missing/extra entries, content/mode drift and aliases", async () => {
  for (const kind of [
    "writable-file",
    "writable-directory",
    "extra-file",
    "extra-directory",
    "missing",
    "bytes",
    "symlink-file",
    "symlink-directory",
    "hardlink",
    "root-alias",
  ]) {
    const { root, options } = await fixture();
    const file = join(options.inputRoot, "src", "main.py"),
      src = join(options.inputRoot, "src");
    await chmod(options.inputRoot, 0o755);
    await chmod(src, 0o755);
    if (kind === "writable-file") await chmod(file, 0o644);
    if (kind === "extra-file")
      await writeFile(join(src, "extra.py"), "x", { mode: 0o444 });
    if (kind === "extra-directory")
      await mkdir(join(src, "extra"), { mode: 0o555 });
    if (kind === "missing") await rm(file);
    if (kind === "bytes") {
      await chmod(file, 0o644);
      await writeFile(file, Buffer.alloc(options.manifest.files[0].bytes, 120));
      await chmod(file, 0o444);
    }
    if (kind === "symlink-file") {
      await rm(file);
      await symlink(join(root, "outside.py"), file);
    }
    if (kind === "hardlink") await link(file, join(root, "linked.py"));
    if (kind === "symlink-directory") {
      await rename(src, join(root, "moved-src"));
      await symlink(join(root, "moved-src"), src);
    } else await chmod(src, kind === "writable-directory" ? 0o755 : 0o555);
    await chmod(options.inputRoot, 0o555);
    if (kind === "root-alias") {
      await symlink(options.inputRoot, join(root, "alias"));
      options.inputRoot = join(root, "alias");
    }
    const fake = new FakeDocker();
    await assert.rejects(runGoalDockerJob(options, fake.run), undefined, kind);
    assert.equal(fake.calls.length, 0, kind);
  }
});

test("existing evidence roots and symlinked parents are never overwritten", async () => {
  const { root, options } = await fixture();
  await mkdir(options.evidenceRoot);
  await writeFile(join(options.evidenceRoot, "keep"), "owner");
  const fake = new FakeDocker();
  await assert.rejects(runGoalDockerJob(options, fake.run));
  assert.equal(
    await readFile(join(options.evidenceRoot, "keep"), "utf8"),
    "owner",
  );
  await symlink(root, join(root, "alias-parent"));
  await assert.rejects(
    runGoalDockerJob(
      { ...options, evidenceRoot: join(root, "alias-parent", "new") },
      fake.run,
    ),
  );
  assert.equal(fake.calls.length, 0);
});

test("missing daemon/image and forbidden image volumes fail without create, pull/build/tag or alternate backend", async () => {
  for (const kind of [
    "missing-daemon",
    "missing-image",
    "volumes",
    "different-id",
    "not-linux",
  ]) {
    const { options } = await fixture();
    const fake = new FakeDocker(({ action, request }) => {
      if (action !== "image inspect") return;
      if (kind.startsWith("missing")) {
        request.onStderr(Buffer.from(kind));
        return outcome(1);
      }
      request.onStdout(
        Buffer.from(
          JSON.stringify({
            id: kind === "different-id" ? `sha256:${"c".repeat(64)}` : IMAGE,
            os: kind === "not-linux" ? "windows" : "linux",
            volumes: kind === "volumes" ? { "/writable": {} } : null,
          }),
        ),
      );
      return outcome();
    });
    const result = await runGoalDockerJob(options, fake.run);
    assert.equal(result.status, "failed");
    assert.equal(result.started, false);
    assert.equal(result.cleanup.status, "not-created");
    assert.deepEqual(
      fake.calls.map((call) => call.action),
      ["image inspect"],
    );
    await evidenceMatches(result);
  }
});

test("cancel before preparation invokes no transport", async () => {
  const { options } = await fixture(),
    stop = new AbortController(),
    fake = new FakeDocker();
  stop.abort(new Error("unit stop"));
  await assert.rejects(
    runGoalDockerJob({ ...options, signal: stop.signal }, fake.run),
    /unit stop/,
  );
  assert.equal(fake.calls.length, 0);
});

for (const reason of [
  "abort",
  "timeout",
  "stdout-overflow",
  "stderr-overflow",
]) {
  test(`${reason} terminates only the owned ID and retains truthful bounded partial output`, async () => {
    const { options } = await fixture(),
      stop = new AbortController();
    options.signal = stop.signal;
    if (reason === "timeout") options.limits.wallMs = 100;
    options.limits.stdoutBytes = 8;
    options.limits.stderrBytes = 8;
    const fake = new FakeDocker(async ({ action, request }, docker) => {
      if (action !== "container start") return;
      docker.state = "running";
      request.onStdout(Buffer.from("partial"));
      if (reason === "abort") stop.abort();
      if (reason === "stdout-overflow")
        request.onStdout(Buffer.alloc(1000, 120));
      if (reason === "stderr-overflow")
        request.onStderr(Buffer.alloc(1000, 121));
      await untilAborted(request.signal);
      return outcome(null, { signal: "SIGKILL" });
    });
    const result = await runGoalDockerJob(options, fake.run);
    assert.equal(
      result.status,
      {
        abort: "cancelled",
        timeout: "timed-out",
        "stdout-overflow": "output-overflow",
        "stderr-overflow": "output-overflow",
      }[reason],
    );
    assert.equal(result.settled, true);
    assert.equal(result.cleanup.status, "removed");
    assert.equal(result.stdout.complete, false);
    assert.equal(result.stdout.truncated, true);
    assert.ok(result.stdout.bytes <= 8 && result.stderr.bytes <= 8);
    if (reason.endsWith("overflow")) {
      const stream = reason.startsWith("stdout")
        ? result.stdout
        : result.stderr;
      assert.equal(stream.overflow, true);
      assert.equal(stream.bytes, 8);
      assert.ok(stream.observedBytes >= 1000);
    }
    assert.deepEqual(
      fake.effects().map((call) => call.action),
      ["container kill", "container rm"],
    );
    assert.ok(fake.effects().every((call) => call.args.at(-1) === ID));
    await evidenceMatches(result);
  });
}

test("currentness failure before creation denies effects; revocation during execution aborts without model polling", async () => {
  {
    const { options } = await fixture();
    options.assertCurrent = () => {
      throw new Error("revoked");
    };
    const fake = new FakeDocker(),
      result = await runGoalDockerJob(options, fake.run);
    assert.equal(result.status, "stale");
    assert.equal(fake.calls.length, 0);
    assert.equal(result.started, false);
  }
  {
    const { options } = await fixture();
    let running = false;
    options.assertCurrent = () => {
      if (running) throw new Error("revoked");
    };
    const fake = new FakeDocker(async ({ action, request }, docker) => {
      if (action !== "container start") return;
      running = true;
      docker.state = "running";
      request.onStdout(Buffer.from("before revoke"));
      await untilAborted(request.signal);
      return outcome(null);
    });
    const result = await runGoalDockerJob(options, fake.run);
    assert.equal(result.status, "stale");
    assert.equal(result.cleanup.status, "removed");
    assert.equal(
      fake.calls.filter((call) => call.action === "container start").length,
      1,
    );
    await evidenceMatches(result);
  }
});

test("bounded currentness callback cannot hang the host or launch a job", async () => {
  const { options } = await fixture();
  options.limits.controlTimeoutMs = 20;
  options.assertCurrent = () => new Promise(() => {});
  const fake = new FakeDocker(),
    result = await runGoalDockerJob(options, fake.run);
  assert.equal(result.status, "stale");
  assert.equal(result.started, false);
  assert.equal(fake.calls.length, 0);
});

test("snapshot replacement between create and start is denied even if bytes are identical", async () => {
  const { options } = await fixture();
  const fake = new FakeDocker(async ({ action, request }, docker) => {
    if (action !== "container create") return;
    docker.state = "created";
    request.onStdout(Buffer.from(`${ID}\n`));
    const path = join(options.inputRoot, "src", "main.py"),
      contents = await readFile(path);
    await chmod(join(options.inputRoot, "src"), 0o755);
    await rename(path, join(options.inputRoot, "src", "old.py"));
    await writeFile(path, contents, { mode: 0o444 });
    await rm(join(options.inputRoot, "src", "old.py"));
    await chmod(join(options.inputRoot, "src"), 0o555);
    return outcome();
  });
  const result = await runGoalDockerJob(options, fake.run);
  assert.equal(result.status, "failed");
  assert.equal(result.started, false);
  assert.equal(result.cleanup.status, "removed");
  assert.ok(!fake.calls.some((call) => call.action === "container start"));
});

test("ownership mismatch in ID/name/image/labels never causes foreign kill, stop, or removal", async () => {
  for (const field of ["id", "name", "image", "labels"]) {
    const { options } = await fixture();
    const foreign = {
      id: "c".repeat(64),
      name: "/foreign",
      image: `sha256:${"c".repeat(64)}`,
      labels: {},
    };
    const fake = new FakeDocker(({ action, request }, docker) => {
      if (action === "container inspect" && docker.state !== null) {
        docker.emitInspection(request, { [field]: foreign[field] });
        return outcome();
      }
    });
    const result = await runGoalDockerJob(options, fake.run);
    assert.equal(result.status, "failed");
    assert.equal(result.started, false);
    assert.equal(result.settled, false);
    assert.equal(result.cleanup.status, "retained");
    assert.equal(fake.effects().length, 0);
  }
});

test("ownership is revalidated immediately before removal; a changed owner is retained", async () => {
  const { options } = await fixture();
  const fake = new FakeDocker(({ action, request }, docker) => {
    if (action === "container inspect" && docker.inspectionCount === 4) {
      docker.emitInspection(request, { labels: {} });
      return outcome();
    }
  });
  const result = await runGoalDockerJob(options, fake.run);
  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, 0);
  assert.equal(result.settled, false);
  assert.equal(result.cleanup.status, "retained");
  assert.equal(fake.effects().length, 0);
});

test("lost or malformed create replies recover only an exact nonce-owned full ID, with no retry", async () => {
  for (const kind of [
    "failed-without-container",
    "malformed-with-container",
    "abort-with-container",
  ]) {
    const { options } = await fixture(),
      stop = new AbortController();
    options.signal = stop.signal;
    const fake = new FakeDocker(async ({ action, request }, docker) => {
      if (action !== "container create") return;
      if (kind === "failed-without-container") return outcome(1);
      docker.state = "created";
      if (kind === "abort-with-container") {
        stop.abort();
        await untilAborted(request.signal);
        return outcome(null);
      }
      request.onStdout(Buffer.from("short-id\n"));
      return outcome();
    });
    const result = await runGoalDockerJob(options, fake.run);
    assert.equal(result.started, false);
    assert.equal(
      fake.calls.filter((call) => call.action === "container create").length,
      1,
    );
    if (kind === "failed-without-container") {
      assert.equal(result.cleanup.status, "uncertain");
      assert.equal(result.settled, false);
      assert.equal(fake.effects().length, 0);
    } else {
      assert.equal(result.cleanup.status, "removed");
      assert.equal(result.containerId, ID);
      assert.ok(fake.effects().every((call) => call.args.at(-1) === ID));
    }
  }
});

test("start and inspect errors cannot become a successful exit, and daemon errors do not prove absence", async () => {
  for (const kind of ["start", "inspect", "remove-confirmation"]) {
    const { options } = await fixture();
    const fake = new FakeDocker(({ action, request }, docker) => {
      if (kind === "start" && action === "container start") return outcome(1);
      if (
        action === "container inspect" &&
        ((kind === "inspect" && docker.inspectionCount >= 2) ||
          (kind === "remove-confirmation" && docker.state === null))
      ) {
        request.onStderr(Buffer.from("Cannot connect to the Docker daemon"));
        return outcome(1);
      }
    });
    const result = await runGoalDockerJob(options, fake.run);
    assert.equal(result.status, "failed");
    if (kind !== "start") {
      assert.equal(result.settled, false);
      assert.equal(result.cleanup.status, "retained");
    }
  }
});

test("termination/removal failures retain uncertainty instead of claiming exit0 settled the job", async () => {
  for (const kind of ["kill", "stop", "rm"]) {
    const { options } = await fixture(),
      stop = new AbortController();
    options.signal = stop.signal;
    const fake = new FakeDocker(async ({ action, request }, docker) => {
      if (kind === "kill" && action === "container start") {
        docker.state = "running";
        stop.abort();
        await untilAborted(request.signal);
        return outcome(null);
      }
      if (
        kind === "stop" &&
        action === "container inspect" &&
        docker.inspectionCount === 3
      )
        docker.state = "running";
      if (action === `container ${kind}`) return outcome(1);
    });
    const result = await runGoalDockerJob(options, fake.run);
    assert.notEqual(result.status, "completed");
    assert.equal(result.settled, false);
    assert.equal(result.cleanup.status, "retained");
    assert.ok(fake.calls.some((call) => call.action === `container ${kind}`));
    if (kind !== "kill") assert.equal(result.exitCode, 0);
  }
});

test("nonzero container exit retains known cleanup and raw captures without claiming attachment completeness", async () => {
  const { options } = await fixture(),
    fake = new FakeDocker();
  fake.code = 7;
  const result = await runGoalDockerJob(options, fake.run);
  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, 7);
  assert.equal(result.settled, true);
  assert.equal(result.stdout.complete, false);
  assert.equal(result.stderr.complete, false);
  assert.equal(result.cleanup.status, "removed");
  await evidenceMatches(result);
});

test("attached start uses supported start flags rather than attach-only sig-proxy flags", async () => {
  const { options } = await fixture();
  const fake = new FakeDocker(({ action, args, request }) => {
    if (action === "container start" && args.includes("--sig-proxy=false")) {
      request.onStderr(Buffer.from("unknown flag: --sig-proxy"));
      return outcome(1);
    }
  });
  const result = await runGoalDockerJob(options, fake.run);
  assert.equal(result.status, "completed");
  assert.equal(result.exitCode, 0);
  assert.equal(result.cleanup.status, "removed");
});

test("exact daemon not-found with CLI newline confirms one removal, but mixed errors never do", async () => {
  for (const mixed of [false, true]) {
    const { options } = await fixture();
    const fake = new FakeDocker(({ action, args, request }, docker) => {
      if (action !== "container inspect" || docker.state !== null) return;
      request.onStdout(Buffer.from("\n"));
      request.onStderr(Buffer.from(`Error response from daemon: No such container: ${args.at(-1)}\n${mixed ? "Cannot connect to daemon\n" : ""}`));
      return outcome(1);
    });
    const result = await runGoalDockerJob(options, fake.run);
    assert.equal(result.cleanup.status, mixed ? "retained" : "removed");
    assert.equal(result.settled, !mixed);
    assert.equal(fake.calls.filter(call => call.action === "container rm").length, 1, "no removal retry");
  }
});

test("installed images may omit the optional Volumes map key without a template error", async () => {
  const { options } = await fixture();
  const fake = new FakeDocker(({ action, args, request }) => {
    if (action !== "image inspect") return;
    const format = args[args.indexOf("--format") + 1];
    // Docker's Go template uses strict missing-map lookup for .Config.Volumes.
    if (!format.includes('index .Config "Volumes"')) {
      request.onStderr(Buffer.from("map has no entry for key Volumes"));
      return outcome(1);
    }
  });
  const result = await runGoalDockerJob(options, fake.run);
  assert.equal(result.status, "completed");
  assert.equal(result.exitCode, 0);
  assert.equal(result.cleanup.status, "removed");
});

test("matching CLI failure and container exit codes never certify complete candidate streams", async () => {
  const { options } = await fixture();
  const fake = new FakeDocker(({ action, request }, docker) => {
    if (action !== "container start") return;
    docker.state = "exited";
    docker.code = 1;
    request.onStdout(Buffer.from("retained prefix only\n"));
    request.onStderr(Buffer.from("docker: error waiting for container\n"));
    return outcome(1);
  });
  const result = await runGoalDockerJob(options, fake.run);
  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, 1);
  assert.equal(result.settled, true);
  assert.equal(result.cleanup.status, "removed");
  assert.equal(result.stdout.complete, false);
  assert.equal(result.stderr.complete, false);
  assert.equal(result.evidenceStatus, "sealed");
  await evidenceMatches(result);
});

test("control-output overflow is bounded and never parsed as ownership or a new command", async () => {
  const { options } = await fixture();
  const fake = new FakeDocker(({ action, request }) => {
    if (action === "image inspect") {
      request.onStdout(Buffer.alloc(1024 * 1024, 120));
      return outcome();
    }
  });
  const result = await runGoalDockerJob(options, fake.run);
  assert.equal(result.status, "failed");
  assert.equal(result.started, false);
  assert.deepEqual(
    fake.calls.map((call) => call.action),
    ["image inspect"],
  );
});

test("tampered evidence is reported failed, not re-hashed into authoritative output", async () => {
  for (const kind of ["content", "symlink", "receipt-symlink"]) {
    const { root, options } = await fixture();
    const outside = join(root, "outside.txt");
    await writeFile(outside, "untouched", { mode: 0o644 });
    const fake = new FakeDocker(async ({ action, request }, docker) => {
      if (action !== "container start") return;
      docker.state = "running";
      request.onStdout(Buffer.from("actual-output"));
      if (kind === "content")
        await writeFile(
          join(options.evidenceRoot, "stdout.bin"),
          "forged-output",
        );
      if (kind === "symlink") {
        await rm(join(options.evidenceRoot, "stdout.bin"));
        await symlink(outside, join(options.evidenceRoot, "stdout.bin"));
      }
      if (kind === "receipt-symlink")
        await symlink(outside, join(options.evidenceRoot, "receipt.json"));
      docker.state = "exited";
      return outcome();
    });
    const result = await runGoalDockerJob(options, fake.run);
    assert.equal(result.status, "failed");
    assert.equal(result.evidenceStatus, "failed");
    assert.equal(result.cleanup.status, "removed");
    assert.equal(result.settled, true);
    if (kind !== "receipt-symlink") {
      assert.equal(result.stdout.complete, false);
      assert.equal(result.stdout.sha256, null);
      assert.match(result.stdout.failure, /finalization failed/);
    }
    assert.equal(await readFile(outside, "utf8"), "untouched");
    assert.equal((await lstat(outside)).mode & 0o7777, 0o644);
  }
});

test("a timed-out transport with an unclosed create cannot produce a settled receipt", async () => {
  const { options } = await fixture();
  options.limits.controlTimeoutMs = 20;
  const fake = new FakeDocker(async ({ action, request }, docker) => {
    if (action !== "container create") return;
    docker.state = "created";
    await untilAborted(request.signal);
    return outcome(null, { closed: false, error: "lost CLI" });
  });
  const result = await runGoalDockerJob(options, fake.run);
  assert.equal(result.status, "failed");
  assert.equal(result.cleanup.status, "removed");
  assert.equal(result.settled, false);
  assert.equal(
    fake.calls.filter((call) => call.action === "container create").length,
    1,
  );
});

test("two executions get distinct unpredictable names and private evidence, without global cleanup", async () => {
  const first = await fixture(),
    second = await fixture();
  const a = await runGoalDockerJob(first.options, new FakeDocker().run),
    b = await runGoalDockerJob(second.options, new FakeDocker().run);
  assert.notEqual(a.containerName, b.containerName);
  assert.notEqual(a.stdout.path, b.stdout.path);
});
