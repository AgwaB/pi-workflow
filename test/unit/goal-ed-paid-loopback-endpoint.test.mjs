// ED-PAID endpoint qualification probe. NOT paid approval, NOT a positive paid run.
// Documents, against the ORIGINAL production validators and HTTPS constructor, that
// a CT-host registry model whose baseUrl targets a 127.0.0.1 fake OpenAI-Responses
// server cannot reach the original paid wire without a production code change.
// Loopback only; the server records requests; no external network or credentials.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
	GOAL_SDK_DEFAULT_LIMITS,
	validateGoalSdkRequest,
	validateGoalSdkWire,
} from "../../.tmp/unit/goal-execution-sdk-realm.js";
import { createGoalSdkHttpsRequest } from "../../.tmp/unit/goal-execution-https.js";

const fixtureKey = "sk-ED_NONSECRET_FIXTURE_NEVER_VALID";
async function loopback() {
	const requests = [];
	const server = createServer((req, res) => {
		requests.push({ method: req.method, url: req.url, auth: req.headers.authorization === `Bearer ${fixtureKey}` });
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end('data: {"type":"response.completed"}\n\n');
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address();
	return { requests, base: `http://127.0.0.1:${port}/v1`, close: () => new Promise((r) => server.close(r)) };
}
const model = (baseUrl) => ({
	id: "ed-loopback-fixture", name: "ED NONSECRET FIXTURE", api: "openai-responses", provider: "openai",
	baseUrl, reasoning: false, input: ["text"], cost: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 1.25 },
	contextWindow: 32_768, maxTokens: 1024,
});
const request = (baseUrl) => ({
	model: model(baseUrl),
	context: { messages: [{ role: "user", content: "ed loopback", timestamp: 0 }] },
	options: { maxTokens: 32, maxRetries: 0, transport: "sse", disableContinuation: true, cacheRetention: "none" },
});
const wire = (url) => ({ url, method: "POST", headers: [["content-type", "application/json"]],
	bodyBase64: Buffer.from('{"model":"ed-loopback-fixture"}').toString("base64"), redirect: "error" });
const limits = { ...GOAL_SDK_DEFAULT_LIMITS, wallMs: 1000, operationMs: 100, exitMs: 20 };

test("ED-1 original request validator pins openai-responses baseUrl to https://api.openai.com/v1", async () => {
	const server = await loopback();
	try {
		assert.doesNotThrow(() => validateGoalSdkRequest(request("https://api.openai.com/v1")));
		for (const base of [server.base, server.base.replace("http:", "https:"), "http://localhost/v1"])
			assert.throws(() => validateGoalSdkRequest(request(base)), /invalid data/, base);
		assert.equal(server.requests.length, 0);
	} finally { await server.close(); }
});

test("ED-2 original wire validator requires https and the pinned origin", async () => {
	const server = await loopback();
	try {
		const loop = model(server.base);
		assert.throws(() => validateGoalSdkWire(wire(`${server.base}/responses`), loop, limits), /invalid data/);
		const pinned = model("https://api.openai.com/v1");
		assert.throws(() => validateGoalSdkWire(wire(`${server.base}/responses`), pinned, limits), /invalid data/);
		assert.doesNotThrow(() => validateGoalSdkWire(wire("https://api.openai.com/v1/responses"), pinned, limits));
		assert.equal(server.requests.length, 0);
	} finally { await server.close(); }
});

test("ED-3 original HTTPS constructor refuses a loopback wire before prepare/dispatch; 0 loopback requests", async () => {
	const server = await loopback();
	try {
		let guards = 0;
		assert.throws(() => createGoalSdkHttpsRequest({ wire: wire(`${server.base}/responses`), model: model(server.base), limits,
			async prepare() { guards++; }, assertDispatchCurrent() { guards++; } }, new AbortController().signal), /invalid data/);
		assert.equal(guards, 0);
		await new Promise((r) => setTimeout(r, 50));
		assert.equal(server.requests.length, 0);
	} finally { await server.close(); }
});
