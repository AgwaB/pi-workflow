// JO: the JM off-thread extension preflight spawned a NEW worker per task launch, which
// re-imports the whole Pi SDK in a fresh isolate (~0.3-0.7 s idle, several seconds under a
// loaded validate) before every launch. The in-thread original cost ~1 ms once warm, so
// timing-bounded launch paths (JD-F1 "run 1 never running", 4 s window) regressed only under
// load. The preflight stays off the host thread but reuses one warm worker, never keeps an
// idle process alive, and a worker that cannot answer is bounded.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { assertSubagentExtensionsLoadable } from "../../.tmp/unit/subagent-backend.js";

const backendUrl = new URL("../../.tmp/unit/subagent-backend.js", import.meta.url).href;

test("JO: repeated extension preflights reuse a warm off-thread loader instead of re-importing the SDK per launch", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "jo-preflight-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = join(cwd, "agent");
	try {
		await assertSubagentExtensionsLoadable({ cwd, extensions: [], noExtensions: true }); // warm-up
		const times = [];
		for (let i = 0; i < 5; i++) {
			const start = performance.now();
			await assertSubagentExtensionsLoadable({ cwd, extensions: [], noExtensions: true });
			times.push(performance.now() - start);
		}
		times.sort((a, b) => a - b);
		const median = times[2];
		// A per-launch worker pays the SDK import every time (>= ~300 ms idle); a warm one only a message round trip.
		assert.ok(median < 150, `warm preflight median ${Math.round(median)} ms (samples ${times.map(Math.round).join(", ")})`);
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("JO: an idle preflight worker never keeps the host process alive", () => {
	const cwd = mkdtempSync(join(tmpdir(), "jo-preflight-exit-"));
	try {
		const script = `const m = await import(${JSON.stringify(backendUrl)});
await m.assertSubagentExtensionsLoadable({ cwd: ${JSON.stringify(cwd)}, extensions: [], noExtensions: true });
globalThis.__joStart = Date.now(); process.on("exit", () => process.stdout.write("exit-after-ms " + (Date.now() - globalThis.__joStart)));`;
		const started = Date.now();
		const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
			cwd: fileURLToPath(new URL("../..", import.meta.url)),
			env: { ...process.env, PI_CODING_AGENT_DIR: join(cwd, "agent") }, encoding: "utf8", timeout: 60_000,
		});
		assert.equal(child.status, 0, `${child.stderr}\n${child.stdout}`);
		const after = Number(/exit-after-ms (\d+)/.exec(child.stdout)?.[1]);
		assert.ok(Number.isFinite(after) && after < 5_000, `process lingered ${after} ms after its last preflight (total ${Date.now() - started} ms)`);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});
