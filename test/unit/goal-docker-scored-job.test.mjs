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
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

// Generic injected CLI fixtures only. No daemon, Python, SDK, credentials,
// original operation identity, admission, grants, or scientific qualification.
// Authored for the parent's explicit offline test run; not run by the writer.
const build = resolve(
  process.env.GOAL_EXECUTION_TEST_BUILD_ROOT ?? ".tmp/unit",
);
const {
  goalDockerInputManifestDigest,
  runGoalDockerJob,
  runGoalDockerScoredJob,
  readGoalDockerScoredOutput,
} = await import(pathToFileURL(join(build, "goal-execution-docker.js")));

const IMAGE = `sha256:${"a".repeat(64)}`;
const ID = "b".repeat(64);
const BOOTSTRAP =
  'import runpy,sys; p=sys.argv[1]; sys.argv=[p]; sys.path.insert(0,"/input"); runpy.run_path(p,run_name="__main__")';
const KEEPER = "import time; time.sleep(2147483647)";
const FINAL = Buffer.from(
  JSON.stringify({
    schema: "goal-execution-bridge-v1",
    sequence: 1,
    kind: "final",
    payload: null,
  }) + "\n",
);
const SCORE = Buffer.from('{"value":0.125,"signed":-0}\n');
const CENSUS = "    PID    PPID\n    100      1\n    101    100\n";
const roots = [];
const hash = (value) => createHash("sha256").update(value).digest("hex");
const outcome = (exitCode = 0, extra = {}) => ({
  exitCode,
  signal: null,
  closed: true,
  ...extra,
});
async function unlock(path) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) return;
  await chmod(path, 0o700);
  for (const name of await readdir(path)) await unlock(join(path, name));
}
after(async () => {
  for (const root of roots) {
    await unlock(root);
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture(overrides = {}) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "docker-scored-unit-")),
  );
  roots.push(root);
  const inputRoot = join(root, "input");
  await mkdir(inputRoot);
  const sources = [
    ["entry.py", "# inert entry fixture\n"],
    ["scorer.py", "# inert scorer fixture\n"],
  ];
  const files = [];
  for (const [path, source] of sources) {
    const bytes = Buffer.from(source);
    await writeFile(join(inputRoot, path), bytes, { mode: 0o444 });
    files.push({ path, bytes: bytes.length, sha256: hash(bytes), mode: 0o444 });
  }
  await chmod(inputRoot, 0o555);
  const manifest = { schema: "goal-docker-input-v1", files };
  const input = '{"generic":"é","data":[0.5,-0]}\n';
  let inputCalls = 0;
  const options = {
    dockerExecutable: "/trusted/bin/docker",
    daemonEndpoint: "unix:///trusted/run/docker.sock",
    imageId: IMAGE,
    inputRoot,
    manifest,
    expectedManifestSha256: goalDockerInputManifestDigest(manifest),
    entryPath: "entry.py",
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
    bridge: {
      limits: {
        frameBytes: 1024,
        payloadBytes: 512,
        inputBytes: 4096,
        replyBytes: 4096,
        frames: 8,
        depth: 8,
        sequence: 8,
        wallMs: 5_000,
        operationMs: 500,
      },
      onRequest: () => {
        throw new Error("No request expected in inert fixture");
      },
    },
    scorer: {
      path: "scorer.py",
      sha256: files[1].sha256,
      maximumInputBytes: 1024,
      input() {
        inputCalls++;
        return input;
      },
    },
    ...overrides,
  };
  return { root, options, input, inputCalls: () => inputCalls };
}

class FakeDocker {
  calls = [];
  state = null;
  name = null;
  nonce = null;
  topCount = 0;
  entryDone = false;
  scoreDone = false;
  entryOutput = FINAL;
  entryError = Buffer.from("entry diagnostic\n");
  scoreOutput = SCORE;
  scoreError = Buffer.from("score diagnostic\n");
  entryResult = outcome();
  scoreResult = outcome();
  keeperExit = 143;
  keeperOom = false;
  inputWrites = [];
  inputCloses = [];
  pipeMode = "normal";
  hook;
  constructor(hook) {
    this.hook = hook;
  }
  execs() {
    return this.calls.filter((c) => c.action === "container exec");
  }
  effects() {
    return this.calls.filter((c) =>
      ["container kill", "container stop", "container rm"].includes(c.action),
    );
  }
  run = async (request) => {
    const args = request.argv.slice(4);
    const action = `${args[0]} ${args[1]}`;
    const call = { args, action, request };
    this.calls.push(call);
    if (action === "container create") {
      this.name = args[args.indexOf("--name") + 1];
      this.nonce = args
        .find((value) => value.startsWith("io.pi.goal-execution.nonce="))
        .split("=")[1];
    }
    if (action === "container top") this.topCount++;
    const custom = await this.hook?.(call, this);
    if (custom !== undefined) return custom;
    if (action === "image inspect") {
      request.onStdout(
        Buffer.from(JSON.stringify({ id: IMAGE, os: "linux", volumes: null })),
      );
    } else if (action === "container create") {
      this.state = "created";
      request.onStdout(Buffer.from(`${ID}\n`));
    } else if (action === "container inspect") {
      if (this.state === null) {
        request.onStderr(
          Buffer.from(`Error: No such container: ${args.at(-1)}\n`),
        );
        return outcome(1);
      }
      request.onStdout(
        Buffer.from(
          JSON.stringify({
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
              ExitCode: this.state === "exited" ? this.keeperExit : 0,
              OOMKilled: this.state === "exited" && this.keeperOom,
              Error: "",
            },
          }),
        ),
      );
    } else if (action === "container start") {
      this.state = "running";
      if (args.includes("--attach")) {
        request.onStdout(this.entryOutput);
        request.onStderr(this.entryError);
        this.state = "exited";
        this.keeperExit = 0;
        return outcome();
      }
    } else if (action === "container top") {
      assert.deepEqual(args, ["container", "top", ID, "-eo", "pid,ppid"]);
      request.onStdout(Buffer.from(CENSUS));
    } else if (
      action === "container exec" &&
      args.at(-1) === "/input/entry.py"
    ) {
      if (request.stdin)
        request.stdin.connect({
          write: async () => {
            assert.fail("Final-only entry has no reply write");
          },
          close: () => {},
        });
      request.onStdout(this.entryOutput);
      request.onStderr(this.entryError);
      request.stdin?.end();
      this.entryDone = true;
      return this.entryResult;
    } else if (
      action === "container exec" &&
      args.at(-1) === "/input/scorer.py"
    ) {
      assert.ok(
        request.stdin,
        "Actual scorer exec requires bounded one-shot stdin",
      );
      if (this.pipeMode === "eof") request.stdin.end();
      if (this.pipeMode !== "disconnected")
        await new Promise((resolveClose) => {
          request.stdin.connect({
            write: async (text, signal) => {
              this.inputWrites.push(text);
              assert.equal(typeof text, "string");
              if (this.pipeMode === "reject")
                throw new Error("injected pipe rejection");
              if (signal.aborted) throw new Error("write fenced");
            },
            close: (disposition) => {
              this.inputCloses.push(disposition);
              resolveClose();
            },
          });
        });
      request.onStdout(this.scoreOutput);
      request.onStderr(this.scoreError);
      this.scoreDone = true;
      return this.scoreResult;
    } else if (["container stop", "container kill"].includes(action)) {
      this.state = "exited";
    } else if (action === "container rm") {
      this.state = null;
    } else assert.fail(`Unexpected command ${action}`);
    return outcome();
  };
}
async function failedRead(result) {
  await assert.rejects(readGoalDockerScoredOutput(result));
}
async function sealed(stream, expected) {
  const bytes = await readFile(stream.path);
  const info = await lstat(stream.path);
  assert.deepEqual(bytes, expected);
  assert.equal(stream.bytes, bytes.length);
  assert.equal(stream.observedBytes, bytes.length);
  assert.equal(stream.sha256, hash(bytes));
  assert.equal(stream.complete, true);
  assert.equal(info.nlink, 1);
  assert.equal(info.uid, process.getuid());
  assert.equal(info.mode & 0o7777, 0o400);
}

test("one fixed keeper, real independent entry/scorer commands, exact input and separate sealed output", async () => {
  const f = await fixture();
  const fake = new FakeDocker();
  fake.keeperOom = true; // Shutdown facts are not rewritten to candidate/scorer zero.
  f.options.scorer.input = () => {
    assert.equal(fake.entryDone, true);
    assert.equal(fake.topCount, 2);
    return f.input;
  };
  const result = await runGoalDockerScoredJob(f.options, fake.run);
  assert.equal(result.schema, "goal-docker-scored-job-v1");
  assert.equal(result.job.status, "completed");
  assert.equal(result.job.settled, true);
  assert.equal(result.job.cleanup.status, "removed");
  assert.equal(result.job.exitCode, 143);
  assert.equal(result.job.oomKilled, true);
  assert.deepEqual(result.entry, { exitCode: 0, signal: null, closed: true });
  assert.equal(result.job.bridge.phase, "completed");
  assert.equal(result.scorer.path, "scorer.py");
  assert.equal(result.scorer.sha256, f.options.scorer.sha256);
  assert.equal(result.scorer.inputBytes, Buffer.byteLength(f.input));
  assert.equal(result.scorer.inputSha256, hash(Buffer.from(f.input)));
  assert.deepEqual(fake.inputWrites, [f.input]);
  assert.deepEqual(fake.inputCloses, ["final"]);
  assert.equal(await readGoalDockerScoredOutput(result), SCORE.toString());
  await sealed(result.job.stdout, FINAL);
  await sealed(result.job.stderr, fake.entryError);
  await sealed(result.scorer.stdout, SCORE);
  await sealed(result.scorer.stderr, fake.scoreError);
  assert.notEqual(result.job.stdout.path, result.scorer.stdout.path);
  assert.equal(
    fake.calls.filter((c) => c.action === "container create").length,
    1,
  );
  const create = fake.calls.find((c) => c.action === "container create").args;
  assert.deepEqual(create.slice(-6), [
    "python3",
    IMAGE,
    "-I",
    "-B",
    "-c",
    KEEPER,
  ]);
  for (const arg of [
    "--pull=never",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "no-new-privileges",
    "65534:65534",
  ])
    assert.ok(create.includes(arg));
  assert.equal(create.includes("-i"), false);
  assert.deepEqual(
    fake.calls.find((c) => c.action === "container start").args,
    ["container", "start", ID],
  );
  assert.deepEqual(
    fake.execs().map((c) => c.args),
    [
      [
        "container",
        "exec",
        "-i",
        ID,
        "python3",
        "-I",
        "-B",
        "-c",
        BOOTSTRAP,
        "/input/entry.py",
      ],
      [
        "container",
        "exec",
        "-i",
        ID,
        "python3",
        "-I",
        "-B",
        "-c",
        BOOTSTRAP,
        "/input/scorer.py",
      ],
    ],
  );
  assert.deepEqual(
    fake.calls.map((c) => c.action),
    [
      "image inspect",
      "container create",
      "container inspect",
      "container start",
      "container inspect",
      "container top",
      "container exec",
      "container inspect",
      "container top",
      "container inspect",
      "container top",
      "container exec",
      "container inspect",
      "container top",
      "container inspect",
      "container stop",
      "container inspect",
      "container rm",
      "container inspect",
    ],
  );
  for (const { request } of fake.calls) {
    assert.equal(request.executable, "/trusted/bin/docker");
    assert.deepEqual(request.argv.slice(0, 4), [
      "--config",
      join(f.options.evidenceRoot, "docker-config"),
      "--host",
      f.options.daemonEndpoint,
    ]);
    assert.deepEqual(Object.keys(request.env).sort(), [
      "DOCKER_CONFIG",
      "HOME",
      "LANG",
      "LC_ALL",
      "PATH",
    ]);
  }
  for (const effect of fake.effects()) {
    assert.equal(effect.args.at(-1), ID);
    assert.equal(effect.args.includes("--force"), false);
    assert.equal(
      fake.calls[fake.calls.indexOf(effect) - 1].action,
      "container inspect",
    );
  }
});

test("absent private opt-in retains the exact legacy constructor and attached start", async () => {
  const f = await fixture();
  const { scorer, bridge, ...legacy } = f.options;
  const fake = new FakeDocker();
  const result = await runGoalDockerJob(legacy, fake.run);
  assert.equal(result.status, "completed");
  assert.equal(f.inputCalls(), 0);
  assert.equal(fake.execs().length, 0);
  assert.equal(fake.topCount, 0);
  assert.deepEqual(
    fake.calls.find((c) => c.action === "container start").args,
    ["container", "start", "--attach", ID],
  );
  assert.deepEqual(
    fake.calls.find((c) => c.action === "container create").args,
    [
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
      `type=bind,src=${legacy.inputRoot},dst=/input,readonly,bind-recursive=disabled,bind-propagation=rprivate`,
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
      BOOTSTRAP,
      "/input/entry.py",
    ],
  );
  assert.deepEqual(
    JSON.parse(
      await readFile(join(legacy.evidenceRoot, "receipt.json"), "utf8"),
    ),
    result,
  );
  // A serializable scorer field cannot opt the old callable into the new lifecycle.
  const f2 = await fixture();
  delete f2.options.bridge;
  const fake2 = new FakeDocker();
  const old = await runGoalDockerJob(f2.options, fake2.run);
  assert.equal(old.status, "completed");
  assert.equal(f2.inputCalls(), 0);
  assert.equal(fake2.execs().length, 0);
});

test("exact descriptor ownership, distinct manifest member/hash and explicit finite cap are pre-effect", async () => {
  const f = await fixture();
  const changes = [
    { path: "entry.py" },
    { path: "missing.py" },
    { path: "../scorer.py" },
    { sha256: "c".repeat(64) },
    { maximumInputBytes: undefined },
    { maximumInputBytes: 0 },
    { maximumInputBytes: 1.5 },
    { maximumInputBytes: 64 * 1024 * 1024 + 1 },
    { input: async () => "not synchronous" },
    {
      input: function* () {
        yield "not string";
      },
    },
    { input: new Proxy(() => "data", {}) },
    { extra: true },
  ];
  for (const change of changes) {
    let effects = 0;
    await assert.rejects(
      runGoalDockerScoredJob(
        { ...f.options, scorer: { ...f.options.scorer, ...change } },
        async () => {
          effects++;
          return outcome();
        },
      ),
    );
    assert.equal(effects, 0);
  }
  let touched = 0,
    effects = 0;
  const accessor = { ...f.options.scorer };
  Object.defineProperty(accessor, "path", {
    enumerable: true,
    get() {
      touched++;
      return "scorer.py";
    },
  });
  const transport = async () => {
    effects++;
    return outcome();
  };
  await assert.rejects(
    runGoalDockerScoredJob({ ...f.options, scorer: accessor }, transport),
  );
  const topAccessor = { ...f.options };
  Object.defineProperty(topAccessor, "scorer", {
    enumerable: true,
    get() {
      touched++;
      return f.options.scorer;
    },
  });
  await assert.rejects(runGoalDockerScoredJob(topAccessor, transport));
  const proxy = new Proxy(f.options.scorer, {
    ownKeys() {
      touched++;
      throw new Error("trap");
    },
  });
  await assert.rejects(
    runGoalDockerScoredJob({ ...f.options, scorer: proxy }, transport),
  );
  await assert.rejects(
    runGoalDockerScoredJob({ ...f.options, authorityFlag: true }, transport),
  );
  assert.equal(touched, 0);
  assert.equal(effects, 0);
  assert.equal(f.inputCalls(), 0);
  assert.equal((await readdir(f.root)).includes("evidence"), false);
});

test("input getter effects stay zero before closed zero entry, complete bridge, idle and current checks", async () => {
  for (const mode of [
    "entry-nonzero",
    "entry-disconnected",
    "bridge-incomplete",
    "extra-child",
    "stale",
    "cancelled",
  ]) {
    const controller = new AbortController();
    const f = await fixture({ signal: controller.signal });
    const fake = new FakeDocker(async ({ action, request, args }, daemon) => {
      if (
        mode === "extra-child" &&
        action === "container top" &&
        daemon.topCount === 2
      ) {
        request.onStdout(Buffer.from(CENSUS + "102 100\n"));
        return outcome();
      }
      if (
        mode === "cancelled" &&
        action === "container exec" &&
        args.at(-1) === "/input/entry.py"
      )
        controller.abort();
    });
    if (mode === "entry-nonzero") fake.entryResult = outcome(9);
    if (mode === "entry-disconnected")
      fake.entryResult = outcome(null, { closed: false });
    if (mode === "bridge-incomplete") fake.entryOutput = Buffer.alloc(0);
    if (mode === "stale")
      f.options.assertCurrent = () => {
        if (fake.entryDone) throw new Error("obsolete");
      };
    const result = await runGoalDockerScoredJob(f.options, fake.run);
    assert.notEqual(result.job.status, "completed", mode);
    assert.equal(f.inputCalls(), 0, mode);
    assert.equal(result.scorer, null, mode);
    assert.equal(fake.execs().length, 1, mode);
    assert.equal(result.job.cleanup.status, "removed", mode);
    await failedRead(result);
  }
});

test("synchronous input rejects promises, boxed/coercible strings, lossy UTF8 and byte overflow after entry", async () => {
  let coercions = 0;
  for (const input of [
    () => Promise.resolve("data"),
    () => Promise.reject(new Error("not synchronous")),
    () => new Promise(() => {}),
    () => new String("data"),
    () => ({
      toString() {
        coercions++;
        return "data";
      },
    }),
    () => "\ud800",
    () => "é".repeat(9),
  ]) {
    const f = await fixture();
    let calls = 0;
    f.options.scorer = {
      ...f.options.scorer,
      maximumInputBytes: 16,
      input() {
        calls++;
        return input();
      },
    };
    const fake = new FakeDocker();
    const result = await runGoalDockerScoredJob(f.options, fake.run);
    assert.equal(result.job.status, "failed");
    assert.equal(calls, 1);
    assert.equal(result.entry.exitCode, 0);
    assert.equal(result.scorer, null);
    assert.equal(fake.execs().length, 1);
    assert.equal(result.job.cleanup.status, "removed");
  }
  assert.equal(coercions, 0);
});

test("aggregate stdout and stderr limits are shared by entry plus scorer, not reset", async () => {
  for (const stream of ["stdout", "stderr"]) {
    const f = await fixture();
    const fake = new FakeDocker();
    if (stream === "stdout") {
      f.options.limits = { ...f.options.limits, stdoutBytes: FINAL.length + 3 };
      fake.scoreOutput = Buffer.from("four");
    } else {
      f.options.limits = {
        ...f.options.limits,
        stderrBytes: fake.entryError.length + 3,
      };
      fake.scoreError = Buffer.from("four");
    }
    const result = await runGoalDockerScoredJob(f.options, fake.run);
    const entry = result.job[stream],
      score = result.scorer[stream];
    assert.equal(result.job.status, "output-overflow");
    assert.equal(score.overflow, true);
    assert.equal(score.bytes, 3);
    assert.equal(score.observedBytes, 4);
    assert.equal(entry.bytes + score.bytes, f.options.limits[`${stream}Bytes`]);
    assert.equal(result.job.cleanup.status, "removed");
    assert.equal(fake.execs().length, 2);
    await failedRead(result);
  }
});

test("real nonzero/disconnected scorer and undelivered one-shot stdin cannot complete or replay", async () => {
  for (const mode of [
    "nonzero",
    "disconnected-process",
    "disconnected",
    "reject",
    "eof",
  ]) {
    const f = await fixture();
    const fake = new FakeDocker();
    if (mode === "nonzero") fake.scoreResult = outcome(23);
    else if (mode === "disconnected-process")
      fake.scoreResult = outcome(null, { closed: false });
    else fake.pipeMode = mode;
    const result = await runGoalDockerScoredJob(f.options, fake.run);
    assert.equal(result.job.status, "failed", mode);
    assert.equal(f.inputCalls(), 1);
    assert.equal(result.job.stdout.complete, true);
    assert.equal(result.scorer.stdout.complete, false);
    assert.equal(fake.execs().length, 2);
    assert.equal(result.job.cleanup.status, "removed");
    if (mode === "nonzero") assert.equal(result.scorer.exitCode, 23);
    if (mode === "disconnected-process")
      assert.equal(result.job.settled, false);
    await failedRead(result);
  }
});

test("unknown, extra, duplicate, invalid and changed daemon census refuse with owned cleanup", async () => {
  for (const [at, census] of [
    [1, "unavailable\n"],
    [1, "PID PPID\n100 1\n"],
    [1, CENSUS + "102 100\n"],
    [1, "PID PPID\n100 1\n100 1\n"],
    [1, "PID PPID\n100 101\n101 100\n"],
    [1, "PID PPID\nNaN 1\n101 100\n"],
    [2, "PID PPID\n100 1\n102 100\n"],
    [4, CENSUS + "103 101\n"],
  ]) {
    const f = await fixture();
    const fake = new FakeDocker(({ action, request }, daemon) => {
      if (action === "container top" && daemon.topCount === at) {
        request.onStdout(Buffer.from(census));
        return outcome();
      }
    });
    const result = await runGoalDockerScoredJob(f.options, fake.run);
    assert.equal(result.job.status, "failed");
    assert.equal(result.job.cleanup.status, "removed");
    if (at <= 2) {
      assert.equal(f.inputCalls(), 0);
      assert.equal(result.scorer, null);
    }
    if (at === 4) {
      assert.equal(f.inputCalls(), 1);
      assert.equal(result.scorer.stdout.complete, false);
    }
    for (const effect of fake.effects()) assert.equal(effect.args.at(-1), ID);
    await failedRead(result);
  }
});

test("original cancellation, absolute clock and currentness monitor cover the scorer command", async () => {
  for (const mode of ["cancel", "wall", "current"]) {
    const controller = new AbortController();
    const f = await fixture({ signal: controller.signal });
    if (mode === "wall")
      f.options.limits = { ...f.options.limits, wallMs: 1000 };
    let scoring = false;
    if (mode === "current")
      f.options.assertCurrent = () => {
        if (scoring) throw new Error("stale scorer");
      };
    const fake = new FakeDocker(async ({ action, args, request }) => {
      if (action !== "container exec" || args.at(-1) !== "/input/scorer.py")
        return;
      scoring = true;
      if (mode === "cancel") controller.abort();
      if (!request.signal.aborted)
        await new Promise((resolveAbort) =>
          request.signal.addEventListener("abort", resolveAbort, {
            once: true,
          }),
        );
      return outcome(null, {
        closed: false,
        error: "injected cancelled command",
      });
    });
    const result = await runGoalDockerScoredJob(f.options, fake.run);
    assert.equal(
      result.job.status,
      mode === "cancel" ? "cancelled" : mode === "wall" ? "timed-out" : "stale",
    );
    assert.equal(f.inputCalls(), 1);
    assert.equal(result.job.settled, false);
    assert.equal(result.job.cleanup.status, "removed");
    assert.equal(fake.execs().length, 2);
    assert.ok(fake.calls.some((c) => c.action === "container kill"));
    await failedRead(result);
  }
});

test("one-shot write still pending at command settlement is UNKNOWN, not a cleanup join on outer work", async () => {
  const f = await fixture();
  const fake = new FakeDocker(({ action, args, request }) => {
    if (action !== "container exec" || args.at(-1) !== "/input/scorer.py")
      return;
    request.stdin.connect({
      write: () => new Promise(() => {}),
      close: () => {},
    });
    request.onStdout(SCORE);
    return outcome();
  });
  const result = await runGoalDockerScoredJob(f.options, fake.run);
  assert.equal(result.job.status, "failed");
  assert.equal(result.job.settled, false);
  assert.equal(result.job.cleanup.status, "removed");
  assert.equal(result.scorer.stdout.complete, false);
  await failedRead(result);
});

test("copied and proxy result handles refuse before any caller getters", async () => {
  const f = await fixture();
  const result = await runGoalDockerScoredJob(f.options, new FakeDocker().run);
  assert.equal(await readGoalDockerScoredOutput(result), SCORE.toString());
  await failedRead(JSON.parse(JSON.stringify(result)));
  let touched = 0;
  const copy = {};
  Object.defineProperty(copy, "job", {
    get() {
      touched++;
      throw new Error("getter");
    },
  });
  await failedRead(copy);
  await failedRead(
    new Proxy(result, {
      get() {
        touched++;
        throw new Error("trap");
      },
      ownKeys() {
        touched++;
        throw new Error("trap");
      },
    }),
  );
  assert.equal(touched, 0);
});

test("reader refuses alias, hardlink, same-content replacement, byte/EOF/mode drift and fatal UTF8", async () => {
  for (const mode of [
    "symlink",
    "hardlink",
    "replacement",
    "bytes",
    "eof",
    "mode",
    "utf8",
  ]) {
    const f = await fixture();
    const fake = new FakeDocker();
    if (mode === "utf8") fake.scoreOutput = Buffer.from([0xff]);
    const result = await runGoalDockerScoredJob(f.options, fake.run);
    assert.equal(result.job.status, "completed");
    const path = result.scorer.stdout.path;
    if (mode === "symlink") {
      await chmod(f.options.evidenceRoot, 0o700);
      await rename(path, `${path}.held`);
      await symlink(`${path}.held`, path);
      await chmod(f.options.evidenceRoot, 0o500);
    } else if (mode === "hardlink") {
      await link(path, join(f.root, "alias"));
    } else if (mode === "replacement") {
      await chmod(f.options.evidenceRoot, 0o700);
      await rename(path, `${path}.held`);
      await writeFile(path, SCORE, { mode: 0o400 });
      await chmod(f.options.evidenceRoot, 0o500);
    } else if (["bytes", "eof"].includes(mode)) {
      await chmod(path, 0o600);
      await writeFile(
        path,
        mode === "bytes"
          ? Buffer.alloc(SCORE.length, 0x20)
          : Buffer.concat([SCORE, Buffer.from("x")]),
      );
      await chmod(path, 0o400);
    } else if (mode === "mode") await chmod(path, 0o600);
    await failedRead(result);
  }
});

test("scorer capture creation is exclusive and finalization rejects original descriptor content drift", async () => {
  for (const mode of ["preexisting", "drift", "alias"]) {
    const f = await fixture();
    const fake = new FakeDocker(async ({ action }, daemon) => {
      const path = join(f.options.evidenceRoot, "scorer-stdout.bin");
      if (
        action === "container top" &&
        daemon.topCount === 3 &&
        mode === "preexisting"
      )
        await writeFile(path, "occupied", { flag: "wx", mode: 0o400 });
      if (
        action === "container top" &&
        daemon.topCount === 4 &&
        mode === "drift"
      )
        await writeFile(path, Buffer.alloc(SCORE.length, 0x20));
      if (
        action === "container top" &&
        daemon.topCount === 4 &&
        mode === "alias"
      )
        await link(path, join(f.root, "held-alias"));
    });
    const result = await runGoalDockerScoredJob(f.options, fake.run);
    assert.equal(result.job.status, "failed");
    assert.equal(result.job.cleanup.status, "removed");
    if (mode === "preexisting") assert.equal(result.scorer, null);
    else assert.equal(result.job.evidenceStatus, "failed");
    await failedRead(result);
  }
});
