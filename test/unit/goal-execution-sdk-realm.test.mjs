// COMPONENT ONLY. Synthetic in-memory HTTP responses and trusted broker fixtures.
// These tests do NOT establish paid approval, consent, native SDK/provider wire
// qualification, UI/peer/context activation, invoice caps or genuine Goal success.
import test from "node:test";
import assert from "node:assert/strict";
import { MessageChannel, Worker } from "node:worker_threads";
import {
	GOAL_SDK_DEFAULT_LIMITS,
	createGoalSdkRealm,
	createGoalSdkParentBroker,
	goalSdkJson,
	parseGoalSdkFrame,
	validateGoalSdkRequest,
	validateGoalSdkLimits,
	validateGoalSdkWire,
	decodeGoalSdkBytes,
} from "../../.tmp/unit/goal-execution-sdk-realm.js";
import {
	createGoalSdkFetchBroker,
	createGoalSdkEvidenceFilter,
	goalSdkObservedUsage,
} from "../../.tmp/unit/goal-execution-sdk-worker.js";

const model = {
	id: "component-model",
	name: "COMPONENT ONLY",
	api: "openai-responses",
	provider: "openai",
	baseUrl: "https://api.openai.com/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 1.25 },
	contextWindow: 32_768,
	maxTokens: 1024,
};
const request = () => ({
	model: structuredClone(model),
	context: {
		messages: [{ role: "user", content: "component only", timestamp: 0 }],
	},
	options: {
		maxTokens: 32,
		maxRetries: 0,
		transport: "sse",
		disableContinuation: true,
		cacheRetention: "none",
	},
});
const limits = (extra) => ({
	...GOAL_SDK_DEFAULT_LIMITS,
	operationMs: 500,
	wallMs: 3000,
	exitMs: 50,
	...extra,
});
const wire = (extra) => ({
	url: "https://api.openai.com/v1/responses",
	method: "POST",
	headers: [["content-type", "application/json"]],
	bodyBase64: Buffer.from('{"componentOnly":true}').toString("base64"),
	redirect: "error",
	...extra,
});
function deferred() {
	let resolve, reject;
	const promise = new Promise((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}
async function bounded(promise, ms = 3000) {
	let timer;
	try {
		return await Promise.race([
			promise,
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error("component test deadline")), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}
function setup(t, onFetch, extra = {}) {
	const channel = new MessageChannel(),
		life = new AbortController(),
		faults = [],
		failed = deferred();
	const l = limits(extra);
	let parent;
	parent = createGoalSdkParentBroker({
		port: channel.port1,
		model,
		limits: l,
		onFetch,
		onFault(code) {
			faults.push(code);
			parent.stop();
			failed.resolve(code);
		},
	});
	channel.port1.on("message", (value) => {
		try {
			parent.receive(parseGoalSdkFrame(value));
		} catch {
			faults.push("invalid-component-frame");
			parent.stop();
			failed.resolve("invalid-component-frame");
		}
	});
	const workerFaults = [],
		workerFailed = deferred();
	const worker = createGoalSdkFetchBroker({
		port: channel.port2,
		model,
		limits: l,
		signal: life.signal,
		onFault(code) {
			workerFaults.push(code);
			workerFailed.resolve(code);
		},
	});
	t.after(async () => {
		worker.stop();
		parent.stop();
		await parent.drain();
		channel.port1.close();
		channel.port2.close();
	});
	return {
		parent,
		worker,
		life,
		faults,
		workerFaults,
		failed: failed.promise,
		workerFailed: workerFailed.promise,
		channel,
		limits: l,
	};
}

test("component: strict DTO snapshots reject executable/non-data values without getter effects", () => {
	let effects = 0;
	const data = request();
	Object.defineProperty(data.context, "systemPrompt", {
		enumerable: true,
		get() {
			effects++;
			return "never";
		},
	});
	assert.throws(() => validateGoalSdkRequest(data), /invalid data/);
	const proxy = new Proxy(
		{},
		{
			ownKeys() {
				effects++;
				return [];
			},
			get() {
				effects++;
			},
		},
	);
	assert.throws(() => goalSdkJson(proxy), /invalid data/);
	assert.equal(effects, 0);
	assert.throws(
		() =>
			goalSdkJson({
				toJSON() {
					effects++;
				},
			}),
		/invalid data/,
	);
	assert.equal(effects, 0);
	assert.throws(() => parseGoalSdkFrame('{"type":"pull","type":"fetch"}'));
	assert.throws(() => parseGoalSdkFrame('{"__proto__":{"polluted":true}}'));
	assert.equal({}.polluted, undefined);
	assert.throws(() => goalSdkJson([, 1]));
	assert.throws(() => goalSdkJson({ n: Infinity }));
	assert.throws(() => goalSdkJson({ s: "x".repeat(100) }, 40));
});

test("component: no unsupported API, endpoint, auth header override, retry, transport or fallback substitution", () => {
	const valid = validateGoalSdkRequest(request());
	assert.deepEqual(valid, request());
	for (const change of [
		(d) => {
			d.model.api = "openai-completions";
		},
		(d) => {
			d.model.provider = "github-copilot";
		},
		(d) => {
			d.model.baseUrl += "?key=component-only";
		},
		(d) => {
			d.model.baseUrl = "http://api.openai.com/v1";
		},
		(d) => {
			d.model.headers = { authorization: "COMPONENT ONLY" };
		},
		(d) => {
			d.model.samplingParams = { stream: false };
		},
		(d) => {
			d.model.compat = { allowedFallbackModels: [] };
		},
		(d) => {
			d.options.transport = "auto";
		},
		(d) => {
			d.options.maxRetries = 1;
		},
		(d) => {
			d.options.disableContinuation = false;
		},
		(d) => {
			d.options.fetch = "restored capability";
		},
		(d) => {
			d.options.env = {};
		},
		(d) => {
			d.context.tools = [
				{
					name: "component",
					description: "test",
					parameters: { type: "object" },
					constrainedSampling: { type: "json_schema", strict: "prefer" },
				},
			];
		},
	]) {
		const d = request();
		change(d);
		assert.throws(() => validateGoalSdkRequest(d));
	}
	assert.throws(() => validateGoalSdkLimits(limits({ operationMs: 0 })));
	assert.throws(() =>
		validateGoalSdkLimits(limits({ chunkBytes: 1024 * 1024 })),
	);
	for (const change of [
		{ url: "https://other.invalid/v1/responses" },
		{ url: "https://api.openai.com/v1/responses?key=component" },
		{ method: "GET" },
		{ redirect: "follow" },
		{ headers: [["Authorization", "COMPONENT ONLY"]] },
		{ headers: [["x-test", "line\r\nbreak"]] },
		{ bodyBase64: "not base64" },
	])
		assert.throws(() => validateGoalSdkWire(wire(change), model, limits()));
	assert.throws(() => decodeGoalSdkBytes("Zh==", 10)); // noncanonical padding bits
});

test("component: bounded binary request and demand-driven original response streaming", async (t) => {
	let calls = 0,
		gotSignal,
		gotWire,
		reads = 0;
	const h = setup(
		t,
		(w, s) => {
			calls++;
			gotWire = w;
			gotSignal = s;
			return new Response(
				new ReadableStream(
					{
						pull(controller) {
							reads++;
							controller.enqueue(new Uint8Array([0, 255, 1, 2, 3, 4, 5]));
							controller.close();
						},
					},
					{ highWaterMark: 0 },
				),
				{
					status: 201,
					statusText: "Created",
					headers: {
						"content-type": "application/octet-stream",
						"x-component": "yes",
					},
				},
			);
		},
		{ chunkBytes: 3 },
	);
	const body = new Uint8Array([0, 255, 4, 0]);
	const response = await bounded(
		h.worker.fetch("https://api.openai.com/v1/responses", {
			method: "POST",
			body,
			headers: {
				"content-type": "application/octet-stream",
				"content-encoding": "zstd",
			},
		}),
	);
	assert.equal(calls, 1);
	assert.equal(gotSignal.aborted, false);
	assert.deepEqual([...decodeGoalSdkBytes(gotWire.bodyBase64, 100)], [...body]);
	assert.equal(gotWire.redirect, "error");
	assert.equal(response.status, 201);
	assert.equal(response.headers.get("x-component"), "yes");
	assert.equal(reads, 0);
	const reader = response.body.getReader(),
		chunks = [];
	while (true) {
		const item = await bounded(reader.read());
		if (item.done) break;
		assert.ok(item.value.length <= 3);
		chunks.push(...item.value);
	}
	reader.releaseLock();
	assert.deepEqual(chunks, [0, 255, 1, 2, 3, 4, 5]);
	assert.equal(reads, 1);
	assert.equal(h.parent.status().responseBytes, 7);
	assert.equal(h.parent.status().forwardedFetches, 1);
	assert.deepEqual(h.faults, []);
	assert.deepEqual(h.workerFaults, []);
});

test("component: second logical fetch is rejected before forwarding (even after the first completes)", async (t) => {
	let calls = 0;
	const h = setup(t, () => {
		calls++;
		return new Response("first");
	});
	const response = await bounded(
		h.worker.fetch(wire().url, { method: "POST", body: "{}" }),
	);
	assert.equal(await bounded(response.text()), "first");
	await assert.rejects(
		h.worker.fetch(wire().url, { method: "POST", body: "{}" }),
		/private transport stopped/,
	);
	assert.equal(calls, 1);
	assert.deepEqual(h.workerFaults, ["second-logical-fetch"]);
});

test("component: queued parent callback is fenced after stop", async (t) => {
	let calls = 0;
	const h = setup(t, () => {
		calls++;
		return new Response("never");
	});
	h.parent.receive({ type: "fetch", request: wire() });
	h.parent.stop();
	await Promise.resolve();
	await h.parent.drain();
	assert.equal(calls, 0);
	assert.equal(h.parent.status().forwardedFetches, 0);
	assert.equal(h.parent.status().unresolved, false);
});

test("component: parent independently refuses a second message before either queued send", async (t) => {
	let calls = 0;
	const h = setup(t, () => {
		calls++;
		return new Response("never");
	});
	h.parent.receive({ type: "fetch", request: wire() });
	h.parent.receive({ type: "fetch", request: wire() });
	await Promise.resolve();
	assert.equal(calls, 0);
	assert.deepEqual(h.faults, ["second-logical-fetch"]);
});

test("component: parent callback errors are fixed categories, not raw SDK/transport strings", async (t) => {
	const raw = "COMPONENT-ONLY-ERROR-MUST-NOT-BE-RETURNED";
	const h = setup(t, () => {
		throw new Error(raw);
	});
	const pending = h.worker.fetch(wire().url, { method: "POST", body: "{}" });
	assert.equal(await bounded(h.failed), "parent-fetch-error");
	h.worker.stop();
	await assert.rejects(pending, (error) => !error.message.includes(raw));
	assert.equal(h.parent.status().forwardedFetches, 1);
});

test("component: a supplied thenable is not assimilated", async (t) => {
	let effects = 0;
	const h = setup(t, () =>
		Object.defineProperty({}, "then", {
			get() {
				effects++;
				throw new Error("never");
			},
		}),
	);
	const pending = h.worker.fetch(wire().url, { method: "POST", body: "{}" });
	assert.equal(await bounded(h.failed), "parent-fetch-contract");
	h.worker.stop();
	await assert.rejects(pending);
	assert.equal(effects, 0);
});

test("component: response metadata and total bytes fail closed", async (t) => {
	for (const response of [
		new Response("redirect", {
			status: 302,
			headers: { location: "https://other.invalid" },
		}),
		new Response("large", { headers: { "content-length": "999999" } }),
	]) {
		const h = setup(t, () => response, { responseBytes: 8, chunkBytes: 4 });
		const pending = h.worker.fetch(wire().url, { method: "POST", body: "{}" });
		assert.equal(await bounded(h.failed), "response-metadata-invalid");
		h.worker.stop();
		await assert.rejects(pending);
	}
	const h = setup(t, () => new Response(new Uint8Array(9)), {
		responseBytes: 8,
		chunkBytes: 4,
	});
	const response = await bounded(
		h.worker.fetch(wire().url, { method: "POST", body: "{}" }),
	);
	const pending = response.arrayBuffer();
	assert.equal(await bounded(h.failed), "response-body-error");
	h.worker.stop();
	await assert.rejects(pending);
});

test("component: oversized request does not reach original callback", async (t) => {
	let calls = 0;
	const h = setup(
		t,
		() => {
			calls++;
			return new Response("never");
		},
		{ requestBytes: 4 },
	);
	await assert.rejects(
		h.worker.fetch(wire().url, { method: "POST", body: "12345" }),
	);
	assert.equal(calls, 0);
	assert.deepEqual(h.workerFaults, ["request-invalid"]);
});

test("component: stopping preserves original cancellation identity and never joins arbitrary fetch completion", async (t) => {
	const pending = deferred(),
		entered = deferred();
	let signal;
	const h = setup(t, (_wire, s) => {
		signal = s;
		entered.resolve();
		return pending.promise;
	});
	const responsePromise = h.worker.fetch(wire().url, {
		method: "POST",
		body: "{}",
	});
	const rejected = assert.rejects(responsePromise);
	await bounded(entered.promise);
	const original = { componentOnly: true };
	h.parent.stop(original);
	h.worker.stop();
	await bounded(h.parent.drain(), 200);
	assert.equal(signal.reason, original);
	assert.equal(h.parent.status().fetchPending, true);
	assert.equal(h.parent.status().unresolved, true);
	await rejected;
	let lateCancelled = false;
	pending.resolve(
		new Response(
			new ReadableStream({
				cancel() {
					lateCancelled = true;
				},
			}),
		),
	);
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(lateCancelled, true);
	assert.equal(h.parent.status().forwardedFetches, 1);
});

test("component: stalled body cancellation stays unresolved under bounded drain", async (t) => {
	const entered = deferred();
	let cancels = 0;
	const h = setup(
		t,
		() =>
			new Response(
				new ReadableStream(
					{
						pull() {
							entered.resolve();
							return new Promise(() => {});
						},
						cancel() {
							cancels++;
							return new Promise(() => {});
						},
					},
					{ highWaterMark: 0 },
				),
			),
		{ operationMs: 100, exitMs: 20 },
	);
	const response = await bounded(
		h.worker.fetch(wire().url, { method: "POST", body: "{}" }),
	);
	const rejected = assert.rejects(response.body.getReader().read());
	await bounded(entered.promise);
	h.parent.stop();
	h.worker.stop();
	await bounded(h.parent.drain(), 200);
	await rejected;
	assert.equal(cancels, 1);
	assert.equal(h.parent.status().cancelPending, true);
	assert.equal(h.parent.status().unresolved, true);
});

test("component: cancellation rejection is not reported as clean", async (t) => {
	const h = setup(
		t,
		() =>
			new Response(
				new ReadableStream({
					cancel() {
						return Promise.reject(new Error("COMPONENT ONLY"));
					},
				}),
			),
	);
	const response = await bounded(
		h.worker.fetch(wire().url, { method: "POST", body: "{}" }),
	);
	await bounded(response.body.cancel());
	await h.parent.drain();
	assert.equal(h.parent.status().unresolved, true);
});

test("component: broker timeout does not infer that the original operation stopped or usage is zero", async (t) => {
	const entered = deferred();
	const h = setup(
		t,
		() => {
			entered.resolve();
			return new Promise(() => {});
		},
		{ operationMs: 40, wallMs: 40, exitMs: 10 },
	);
	const rejected = assert.rejects(
		h.worker.fetch(wire().url, { method: "POST", body: "{}" }),
	);
	await bounded(entered.promise);
	assert.equal(await bounded(h.failed), "broker-timeout");
	h.worker.stop();
	await rejected;
	await bounded(h.parent.drain(), 200);
	assert.equal(h.parent.status().unresolved, true);
});

test("component: bounded descriptor evidence omits raw errors, HTTP metadata, known secrets and URLs", () => {
	const synthetic = "COMPONENT-ONLY-NOT-A-CREDENTIAL";
	const filter = createGoalSdkEvidenceFilter([synthetic]);
	filter.addSecret("COMPONENT-ONLY-ACCOUNT");
	const value = filter.snapshot(
		{
			role: "assistant",
			model: "reported-model",
			responseModel: "reported-different-model",
			usage: { input: 7, output: 3, cost: { total: 0.125 } },
			text: `${synthetic} https://example.invalid/?key=${synthetic}`,
			headers: { authorization: synthetic },
			errorMessage: "raw provider error",
			diagnostics: [{ error: "raw" }],
			optional: undefined,
		},
		4096,
	);
	const json = goalSdkJson(value);
	assert.equal(json.includes(synthetic), false);
	assert.equal(json.includes("https:"), false);
	assert.equal(json.includes("raw provider error"), false);
	assert.equal(json.includes("authorization"), false);
	assert.equal(value.responseModel, "reported-different-model");
	assert.equal(value.usage.cost.total, 0.125);
	assert.deepEqual(
		filter.snapshot({ type: "error", message: "raw provider text" }, 4096),
		{ type: "error", detailsOmitted: true },
	);
	let reads = 0;
	assert.throws(() =>
		filter.snapshot(
			{
				get text() {
					reads++;
					return "never";
				},
			},
			4096,
		),
	);
	assert.equal(reads, 0);
	assert.throws(() => filter.snapshot({ text: "x".repeat(8192) }, 4096));
});

test("component: missing raw usage stays unknown; explicit provider zero is an observation, not an invoice", () => {
	for (const api of [
		"anthropic-messages",
		"openai-responses",
		"openai-codex-responses",
		"google-generative-ai",
	]) {
		assert.equal(goalSdkObservedUsage(api, {}), false);
		assert.equal(
			goalSdkObservedUsage(api, { partial: { usage: { input: 0, output: 0 } } }),
			false,
		);
	}
	assert.equal(
		goalSdkObservedUsage("anthropic-messages", {
			message: { usage: { input_tokens: 0 } },
		}),
		true,
	);
	assert.equal(
		goalSdkObservedUsage("openai-responses", {
			response: { usage: { output_tokens: 3 } },
		}),
		true,
	);
	assert.equal(
		goalSdkObservedUsage("google-generative-ai", {
			usageMetadata: { promptTokenCount: 0 },
		}),
		true,
	);
	assert.equal(
		goalSdkObservedUsage("google-generative-ai", {
			usageMetadata: { promptTokenCount: "0" },
		}),
		false,
	);
	let reads = 0;
	assert.equal(
		goalSdkObservedUsage("openai-responses", {
			get response() {
				reads++;
				return {};
			},
		}),
		false,
	);
	assert.equal(reads, 0);
});

test("component: unsolicited private response frames cannot cause a parent callback", async (t) => {
	let calls = 0;
	const h = setup(t, () => {
		calls++;
		return new Response("never");
	});
	h.channel.port1.postMessage(
		goalSdkJson({ type: "chunk", sequence: 1, bodyBase64: "eA==" }),
	);
	assert.equal(await bounded(h.workerFailed), "worker-protocol");
	assert.equal(calls, 0);
});

test("component: SDK request cancellation fences response delivery without another fetch", async (t) => {
	const entered = deferred();
	let originalSignal;
	const h = setup(t, (_wire, signal) => {
		originalSignal = signal;
		entered.resolve();
		return new Promise(() => {});
	});
	const abort = new AbortController();
	const rejected = assert.rejects(
		h.worker.fetch(wire().url, {
			method: "POST",
			body: "{}",
			signal: abort.signal,
		}),
	);
	await bounded(entered.promise);
	abort.abort();
	assert.equal(await bounded(h.workerFailed), "fetch-aborted");
	await rejected;
	// Wait for the private cancellation message, not arbitrary fetch completion.
	await bounded(
		new Promise((resolve) => {
			if (originalSignal.aborted) resolve();
			else originalSignal.addEventListener("abort", resolve, { once: true });
		}),
	);
	assert.equal(h.parent.status().forwardedFetches, 1);
	assert.equal(h.parent.status().unresolved, true);
});

test("component: pre-cancelled original request launches nothing and keeps usage unknown", async () => {
	const abort = new AbortController();
	abort.abort({ componentOnly: true });
	let calls = 0;
	const realm = createGoalSdkRealm(
		{
			sdkRoot: "/__component_only_no_installed_sdk__",
			apiKey: "COMPONENT ONLY NOT A CREDENTIAL",
			request: request(),
			limits: limits(),
			onFetch() {
				calls++;
				throw new Error("never");
			},
		},
		abort.signal,
	);
	realm.stop();
	realm.stop();
	const result = await bounded(realm.result);
	assert.equal(result.outcome, "cancelled");
	assert.equal(result.thread, "not-started");
	assert.equal(result.terminationRequested, false);
	assert.equal(result.usage.state, "unknown");
	assert.equal(result.broker.forwardedFetches, 0);
	assert.equal(calls, 0);
});

test("component: production worker rejects unavailable stock sources without any provider call", async () => {
	let calls = 0;
	const realm = createGoalSdkRealm({
		sdkRoot: "/__component_only_no_installed_sdk__",
		apiKey: "COMPONENT ONLY NOT A CREDENTIAL",
		request: request(),
		limits: limits({ wallMs: 10_000, operationMs: 1000, exitMs: 1000 }),
		onFetch() {
			calls++;
			throw new Error("never");
		},
	});
	const result = await bounded(realm.result, 15_000);
	realm.stop();
	assert.equal(result.reason, "sdk-source-mismatch");
	assert.equal(result.outcome, "failed");
	assert.equal(result.thread, "exited");
	assert.equal(result.terminationRequested, true);
	assert.equal(result.usage.state, "unknown");
	assert.equal(calls, 0);
	assert.equal(result.broker.forwardedFetches, 0);
});

test("component: an ORIGINAL private fixture thread has empty env and realm-local global fetch only", async (t) => {
	// Trusted fixture code, NOT a fake SDK and NOT native/provider qualification.
	const before = globalThis.fetch,
		channel = new MessageChannel(),
		done = deferred();
	const l = limits({ wallMs: 10_000, operationMs: 2000 });
	let calls = 0;
	const parent = createGoalSdkParentBroker({
		port: channel.port1,
		model,
		limits: l,
		onFetch(wire) {
			calls++;
			assert.equal(wire.method, "POST");
			return new Response("component-original-response");
		},
		onFault(code) {
			parent.stop();
			done.reject(new Error(code));
		},
	});
	channel.port1.on("message", (value) =>
		parent.receive(parseGoalSdkFrame(value)),
	);
	const worker = new Worker(
		new URL("./helpers/goal-sdk-realm-broker-worker.mjs", import.meta.url),
		{
			env: {},
			execArgv: [],
			stdout: true,
			stderr: true,
			workerData: { componentOnly: true, model, limits: l },
		},
	);
	worker.stdout.resume();
	worker.stderr.resume();
	worker.once("error", () => done.reject(new Error("component fixture failed")));
	worker.once("message", (value) => done.resolve(value));
	t.after(async () => {
		parent.stop();
		channel.port1.close();
		await parent.drain();
		await bounded(worker.terminate());
	});
	worker.postMessage({ port: channel.port2 }, [channel.port2]);
	const evidence = await bounded(done.promise, 15_000);
	assert.deepEqual(evidence, {
		componentOnly: true,
		body: "component-original-response",
		emptyEnvironment: true,
		sameFetch: true,
	});
	assert.equal(calls, 1);
	assert.equal(globalThis.fetch, before);
});

test("component: SDK response wait uses the declared absolute request wall, not a short IPC watchdog", async t => {
	const h = setup(t, async () => {
		await new Promise(resolve => setTimeout(resolve, 60));
		return new Response("delayed but within the original request wall");
	}, { operationMs: 10, wallMs: 500, exitMs: 30 });
	const response = await bounded(h.worker.fetch(wire().url, { method: "POST", body: "{}" }));
	assert.equal(await bounded(response.text()), "delayed but within the original request wall");
	assert.equal(h.parent.status().forwardedFetches, 1);
});
