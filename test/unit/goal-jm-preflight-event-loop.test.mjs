// JM: the per-launch subagent extension preflight must not stall the host event loop.
// A live 3-run campaign showed every task launch blocking the single Pi host thread for
// ~25 s (synchronous extension loading), which starved another run's authenticated
// candidate exchange past its 30 s deadline (operation UNKNOWN -> post-producer coverage
// "incomplete"). The preflight result must stay identical; only the host thread stays free.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { assertSubagentExtensionsLoadable } from "../../.tmp/unit/subagent-backend.js";

const BUSY_MS = 3000; // per slow extension; two load in one preflight => >= 6 s on the host thread when in-thread
const extensionSource = (tool, busyMs = 0) => `${busyMs ? `const end = Date.now() + ${busyMs};
while (Date.now() < end) { /* synchronous module evaluation, like a large jiti transform */ }
` : ""}export default function register(pi) {
	pi.registerTool({ name: ${JSON.stringify(tool)}, description: ${JSON.stringify(tool)},
		parameters: { type: "object", properties: {} },
		async execute() { return { content: [{ type: "text", text: ${JSON.stringify(tool)} }], details: {} }; } });
}
`;

async function maxTimerLag(action) {
	let last = performance.now(), max = 0;
	const timer = setInterval(() => { const now = performance.now(); max = Math.max(max, now - last); last = now; }, 20);
	try { await action(); } finally { clearInterval(timer); }
	return Math.max(max, performance.now() - last);
}

test("JM: extension preflight keeps the host event loop responsive and its verdicts unchanged", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "jm-preflight-"));
	const agentDir = join(cwd, "agent");
	mkdirSync(join(agentDir, "extensions"), { recursive: true });
	const ambient = join(agentDir, "extensions", "jm-ambient.mjs");
	writeFileSync(ambient, extensionSource("jm_shared_tool"));
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ extensions: [ambient] }));
	const slowA = join(cwd, "jm-slow-a.mjs"), slowB = join(cwd, "jm-slow-b.mjs");
	writeFileSync(slowA, extensionSource("jm_slow_a_tool", BUSY_MS));
	writeFileSync(slowB, extensionSource("jm_slow_b_tool", BUSY_MS));
	const colliding = join(cwd, "jm-colliding.mjs");
	writeFileSync(colliding, extensionSource("jm_shared_tool"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		const lag = await maxTimerLag(() => assertSubagentExtensionsLoadable({ cwd, extensions: [slowA, slowB], noExtensions: true }));
		// In-thread loading freezes the host for >= 2 x BUSY_MS; a worker leaves only scheduling noise.
		assert.ok(lag < BUSY_MS, `host timer lag ${Math.round(lag)} ms during preflight (sync extension load ${BUSY_MS} ms x2)`);
		await assert.rejects(() => assertSubagentExtensionsLoadable({ cwd, extensions: [colliding] }),
			/Subagent extension preflight failed[\s\S]*jm_shared_tool/, "ambient collision stays fatal");
		await assert.doesNotReject(() => assertSubagentExtensionsLoadable({ cwd, extensions: [colliding], noExtensions: true }));
		await assert.rejects(() => assertSubagentExtensionsLoadable({ cwd, extensions: [join(cwd, "missing.mjs")], noExtensions: true }),
			/Subagent extension preflight failed[\s\S]*missing\.mjs/, "an unloadable extension stays fatal");
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(cwd, { recursive: true, force: true });
	}
});
