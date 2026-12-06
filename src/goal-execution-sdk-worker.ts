import {
	isMainThread,
	MessagePort,
	parentPort,
	workerData,
} from "node:worker_threads";
import { realpath } from "node:fs/promises";
import { readGoalSdkAssetBytes } from "./goal-execution-sdk-assets.js";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { types } from "node:util";
import {
	GOAL_SDK_REALM_PROTOCOL,
	GOAL_SDK_SOURCE_PROOF_BYTES,
	GOAL_SDK_SOURCE_PROOF_CHUNK,
	goalSdkJson,
	parseGoalSdkFrame,
	sdkFields,
	sdkInteger,
	validateGoalSdkRequest,
	validateGoalSdkLimits,
	validateGoalSdkWire,
	validateGoalSdkHeaders,
	decodeGoalSdkBytes,
	type GoalSdkJson,
	type GoalSdkLimits,
	type GoalSdkModel,
} from "./goal-execution-sdk-realm.js";
import { installGoalSdkSourceGuard, snapshotGoalSdkSourceInstall, type GoalSdkSourceGuard } from "./goal-execution-sdk-source.js";

/** Exact original pi-ai 1.5.2 source receipts from the staged MANIFEST. Only the
 * fixed direct API and transcript modules are explicitly imported. Stock APIs
 * transitively import helper definitions (including models/auth definitions),
 * but no collection/provider is constructed and no auth/discovery API invoked.
 * These hashes pin the inspected seam, not the entire transitive dependency tree.
 * ORIGINAL trusted host owns installation custody and dependency qualification. */
const SOURCES = {
	"package.json":
		"db02f15488aa28c3cce6bbdeabab7d3a43eaea8b293a9688570bc0b43b15f1b0",
	"dist/models.js":
		"f23dda9e5a472f9556c9b834d924504b771af8275d17a49496100a4f4b91e2dc",
	"dist/utils/transcript.js":
		"f01f0d0350ad47b6b91ce5ff788a3321deb40f3a7ac657cce360a91e1590f74d",
	"dist/utils/provider-retry.js":
		"46da2f14c0f5d58164a44c1b2837d8ab7674ded3ae4c732d02ae62c87b39b939",
	"dist/api/anthropic-messages.js":
		"47cce5fb2770f6ffde0268cfb6549c4839af04129f776149bd60e04555c584dc",
	"dist/api/openai-responses.js":
		"c35b80b2eb7f84b0ea1d939784943038956aefec7b624ed7862ebe2fd9d40c4b",
	"dist/api/openai-codex-responses.js":
		"4a756bd6c87a6357a811ee512f47d5c3991026bcd213e00a4330be7b0fb4a80d",
	"dist/api/google-generative-ai.js":
		"44beb6dfb5a9f8ce35eee4121473af2fc23456b12e5992b94d98c57f68d3a867",
	"dist/api/google-shared.js":
		"10b7a76cdf73ad10eb09054623d403f85f7c600c46a1654d232f8c68e16ba61c",
	"dist/api/openai-responses-shared.js":
		"00796997da00cd4cb77ae8c1c4bb92a3d4a4a4dd5bea18524de7173e4f877e4c",
	"dist/api/simple-options.js":
		"7e80e985f50d968dfd4422ed501d87280236470bff996c8f05f18d220dce1e53",
};
const API_FILES = {
	"anthropic-messages": "dist/api/anthropic-messages.js",
	"openai-responses": "dist/api/openai-responses.js",
	"openai-codex-responses": "dist/api/openai-codex-responses.js",
	"google-generative-ai": "dist/api/google-generative-ai.js",
} as const;
export async function verifyGoalSdkPinnedSources(root: string): Promise<void> {
	if ((await realpath(root)) !== root)
		throw new Error("Goal SDK source mismatch");
	for (const [relative, digest] of Object.entries(SOURCES)) {
		const path = join(root, relative);
		if ((await realpath(path)) !== path)
			throw new Error("Goal SDK source mismatch");
		const data = readGoalSdkAssetBytes(path, 128 * 1024);
		if (createHash("sha256").update(data).digest("hex") !== digest)
			throw new Error("Goal SDK source mismatch");
	}
}
function brokerError(): Error {
	return new Error("Goal SDK private transport stopped");
}

/** The pinned Codex adapter builds its Responses body without the output cap.
 * Add the declared cap as `max_output_tokens` (the Codex backend honors it as a
 * hard cap that includes reasoning) so the strict wire guard can still verify the
 * exact value before any HTTPS request. A body that is not a plain object or
 * already carries a different value is refused; nothing else is changed. */
export function goalSdkCodexDeclaredCapPayload(body: unknown, maxTokens: unknown): Record<string, unknown> {
	if (
		body === null ||
		typeof body !== "object" ||
		Array.isArray(body) ||
		Object.getPrototypeOf(body) !== Object.prototype ||
		typeof maxTokens !== "number" ||
		!Number.isSafeInteger(maxTokens) ||
		maxTokens < 1
	)
		throw brokerError();
	const existing = Object.getOwnPropertyDescriptor(body, "max_output_tokens");
	if (existing && (!("value" in existing) || !Object.is(existing.value, maxTokens)))
		throw brokerError();
	return { ...(body as Record<string, unknown>), max_output_tokens: maxTokens };
}

/** Realm-local broker. Native fetch is never saved or called. The only outbound
 * transport is this ORIGINAL private port. Exported solely for component tests;
 * production installs it before importing any stock SDK module. */
export function createGoalSdkFetchBroker(input: {
	port: MessagePort;
	model: GoalSdkModel;
	limits: GoalSdkLimits;
	signal: AbortSignal;
	onFault: (code: string) => void;
	addSecret?: (value: string) => void;
}) {
	const { port, model, limits, signal, onFault } = input;
	const deadline = performance.now() + limits.wallMs;
	const responseWaitMs = () => Math.max(1, Math.ceil(deadline - performance.now()));
	let stopped = false,
		fetches = 0,
		total = 0,
		sequence = 0;
	let headPending = false,
		headResolve: ((value: Response) => void) | null = null,
		headReject: ((error: Error) => void) | null = null;
	let streamController: ReadableStreamDefaultController<Uint8Array> | null =
		null;
	let pullResolve: (() => void) | null = null,
		pullReject: ((error: Error) => void) | null = null;
	let cancelResolve: (() => void) | null = null;
	let headTimer: ReturnType<typeof setTimeout> | undefined,
		pullTimer: ReturnType<typeof setTimeout> | undefined;
	let cancelTimer: ReturnType<typeof setTimeout> | undefined;
	let responseClosed = false;
	let requestAbort: (() => void) | null = null,
		requestSignal: AbortSignal | null = null;
	const send = (value: unknown) => {
		if (!stopped) port.postMessage(goalSdkJson(value));
	};
	const detachRequest = () => {
		if (requestSignal && requestAbort)
			requestSignal.removeEventListener("abort", requestAbort);
		requestAbort = null;
		requestSignal = null;
	};
	const stop = () => {
		if (stopped) return;
		stopped = true;
		responseClosed = true;
		clearTimeout(headTimer);
		clearTimeout(pullTimer);
		clearTimeout(cancelTimer);
		headReject?.(brokerError());
		headResolve = null;
		headReject = null;
		headPending = false;
		pullReject?.(brokerError());
		pullResolve = null;
		pullReject = null;
		cancelResolve?.();
		cancelResolve = null;
		try {
			streamController?.error(brokerError());
		} catch {
			/* Already closed or cancelled. */
		}
		detachRequest();
		signal.removeEventListener("abort", onAbort);
		port.removeListener("message", receive);
		port.removeListener("close", onClose);
	};
	// Removing the last message listener auto-unrefs a MessagePort. A terminal
	// frame uses this SAME FIFO port, not Worker.parentPort: keep the thread
	// alive until the original parent receives it and performs its existing
	// stop/terminate. No timer extension, new acknowledgement or request retry.
	const stopForTerminal = () => {
		stop();
		port.ref();
	};
	const fault = (code: string) => {
		if (!stopped) {
			onFault(code);
			stop();
		}
	};
	const onAbort = () => fault("fetch-aborted");
	const onClose = () => fault("worker-protocol");
	const cancelResponse = (): Promise<void> => {
		if (stopped || responseClosed) return Promise.resolve();
		responseClosed = true;
		detachRequest();
		clearTimeout(pullTimer);
		pullResolve?.();
		pullResolve = null;
		pullReject = null;
		return new Promise<void>((resolve) => {
			cancelResolve = resolve;
			cancelTimer = setTimeout(() => {
				resolve();
				cancelResolve = null;
				fault("broker-timeout");
			}, limits.operationMs);
			send({ type: "cancel-response" });
		});
	};
	const receive = (value: unknown) => {
		if (stopped) return;
		try {
			const frame = parseGoalSdkFrame(value);
			if (frame.type === "head") {
				sdkFields(frame, ["type", "status", "statusText", "headers", "body"]);
				if (
					!headPending ||
					!sdkInteger(frame.status, 200, 599) ||
					(frame.status >= 300 && frame.status < 400) ||
					typeof frame.statusText !== "string" ||
					frame.statusText.length > 256 ||
					typeof frame.body !== "boolean"
				)
					throw brokerError();
				validateGoalSdkHeaders(frame.headers, true);
				clearTimeout(headTimer);
				headPending = false;
				const body = frame.body
					? new ReadableStream<Uint8Array>(
							{
								start(controller) {
									streamController = controller;
								},
								pull() {
									if (stopped || responseClosed || pullResolve)
										return Promise.reject(brokerError());
									return new Promise<void>((resolve, reject) => {
										pullResolve = resolve;
										pullReject = reject;
										pullTimer = setTimeout(
											() => fault("broker-timeout"),
											responseWaitMs(),
										);
										send({ type: "pull", sequence: ++sequence });
									});
								},
								cancel() {
									return cancelResponse();
								},
							},
							{ highWaterMark: 0 },
						)
					: null;
				if (!frame.body) {
					responseClosed = true;
					detachRequest();
				}
				headResolve?.(
					new Response(body, {
						status: frame.status,
						statusText: frame.statusText,
						headers: frame.headers,
					}),
				);
				headResolve = null;
				headReject = null;
			} else if (frame.type === "chunk" || frame.type === "end") {
				sdkFields(
					frame,
					frame.type === "chunk"
						? ["type", "sequence", "bodyBase64"]
						: ["type", "sequence"],
				);
				if (
					responseClosed ||
					!pullResolve ||
					frame.sequence !== sequence ||
					!streamController
				)
					throw brokerError();
				clearTimeout(pullTimer);
				if (frame.type === "chunk") {
					const bytes = decodeGoalSdkBytes(frame.bodyBase64, limits.chunkBytes);
					total += bytes.byteLength;
					if (!bytes.byteLength || total > limits.responseBytes) throw brokerError();
					streamController.enqueue(bytes);
				} else {
					responseClosed = true;
					detachRequest();
					streamController.close();
				}
				pullResolve();
				pullResolve = null;
				pullReject = null;
			} else if (frame.type === "cancelled") {
				sdkFields(frame, ["type"]);
				if (!cancelResolve) throw brokerError();
				clearTimeout(cancelTimer);
				cancelResolve();
				cancelResolve = null;
			} else if (frame.type === "stop") {
				sdkFields(frame, ["type"]);
				stop();
			} else throw brokerError();
		} catch {
			fault("worker-protocol");
		}
	};
	port.on("message", receive);
	port.on("close", onClose);
	signal.addEventListener("abort", onAbort, { once: true });
	if (signal.aborted) stop();
	const fetch: typeof globalThis.fetch = async (resource, init) => {
		if (stopped || signal.aborted) throw brokerError();
		// One-use logical fence is consumed BEFORE construction, body reading,
		// awaits or forwarding. Even a caught/rejected second call fails the run.
		if (++fetches !== 1) {
			fault("second-logical-fetch");
			throw brokerError();
		}
		try {
			const request = new Request(resource, init);
			requestSignal = request.signal;
			requestAbort = () => {
				if (!stopped) {
					send({ type: "cancel-response" });
					fault("fetch-aborted");
				}
			};
			request.signal.addEventListener("abort", requestAbort, { once: true });
			if (request.signal.aborted) {
				requestAbort();
				throw brokerError();
			}
			const bodyReader = request.body?.getReader();
			const chunks: Uint8Array[] = [];
			let bytes = 0;
			if (bodyReader) {
				try {
					while (true) {
						let timer: ReturnType<typeof setTimeout> | undefined;
						const item = await Promise.race([
							bodyReader.read(),
							new Promise<never>((_, reject) => {
								timer = setTimeout(() => reject(brokerError()), limits.operationMs);
							}),
						]).finally(() => clearTimeout(timer));
						if (stopped || signal.aborted) throw brokerError();
						if (item.done) break;
						bytes += item.value.byteLength;
						if (bytes > limits.requestBytes || chunks.length >= 4096)
							throw brokerError();
						chunks.push(item.value);
					}
				} finally {
					// No unbounded cancellation join, even for an unexpected SDK body.
					void bodyReader.cancel().catch(() => {});
					try {
						bodyReader.releaseLock();
					} catch {
						/* Pending read is bounded by realm lifetime. */
					}
				}
			}
			const headers: [string, string][] = [...request.headers.entries()];
			const wire = validateGoalSdkWire(
				{
					url: request.url,
					method: request.method,
					headers,
					bodyBase64: Buffer.concat(chunks).toString("base64"),
					redirect: "error",
				},
				model,
				limits,
			);
			for (const [name, value] of headers)
				if (/authorization|api[-_]?key|account-id|cookie|token|secret/i.test(name))
					input.addSecret?.(value);
			for (const [name, value] of new URL(wire.url).searchParams)
				if (/key|token|auth/i.test(name)) input.addSecret?.(value);
			if (stopped || signal.aborted) throw brokerError();
			return await new Promise<Response>((resolve, reject) => {
				headPending = true;
				headResolve = resolve;
				headReject = reject;
				headTimer = setTimeout(() => fault("broker-timeout"), responseWaitMs());
				send({ type: "fetch", request: wire });
			});
		} catch {
			if (!stopped) fault("request-invalid");
			throw brokerError();
		}
	};
	return { fetch, stop, stopForTerminal };
}

/** Descriptor-only projection of trusted SDK observations. Undefined optional
 * fields are omitted; SDK error bodies/messages/diagnostics and HTTP metadata
 * never leave as evidence. Known secrets (including escaped/encoded variants)
 * and credential-bearing URLs are removed from generated text. Public source
 * citations remain byte-for-byte intact. Over-limit evidence fails, it
 * is never silently truncated or claimed complete. */
export function createGoalSdkEvidenceFilter(initialSecrets: readonly string[]) {
	const secrets = new Set<string>();
	const addSecret = (value: string) => {
		if (!value) return;
		secrets.add(value);
		secrets.add(encodeURIComponent(value));
		secrets.add(Buffer.from(value).toString("base64"));
		const escaped = JSON.stringify(value).slice(1, -1);
		if (escaped) secrets.add(escaped);
	};
	initialSecrets.forEach(addSecret);
	const redact = (text: string) => {
		let result = text;
		for (const secret of [...secrets].sort((a, b) => b.length - a.length))
			result = result.split(secret).join("[secret omitted]");
		return result.replace(/https?:\/\/[^\s"'<>]+/giu, candidate => {
			try {
				const url = new URL(candidate);
				const sensitive = /^(?:key|api[-_]?key|token|access[-_]?token|refresh[-_]?token|authorization|signature|sig|x-amz-(?:credential|signature|security-token))$/i;
				if (url.username || url.password || [...url.searchParams.keys()].some(key => sensitive.test(key)) ||
					/(?:^|[?#&;])(?:key|api[-_]?key|token|access[-_]?token|refresh[-_]?token|authorization|signature|sig)=/i.test(url.hash))
					return "[credential URL omitted]";
			} catch {
				// Unknown malformed URL data is not reinterpreted or normalised.
				if (/(?:[?&#])(?:key|api[-_]?key|token|access[-_]?token|authorization)=/i.test(candidate))
					return "[credential URL omitted]";
			}
			return candidate;
		});
	};
	const snapshot = (input: unknown, maximum: number): GoalSdkJson => {
		// Provider error events can put an untyped raw error string in `message`.
		if (own(input, "type").value === "error") {
			const masked = { type: "error", detailsOmitted: true };
			goalSdkJson(masked, maximum);
			return masked;
		}
		let nodes = 0;
		const seen = new Set<object>();
		const visit = (v: unknown, depth: number, semantic = false): GoalSdkJson => {
			if (++nodes > 25_000 || depth > 24) throw brokerError();
			if (v === null || typeof v === "boolean") return v;
			if (typeof v === "string") return redact(v);
			if (typeof v === "number" && Number.isFinite(v)) return v;
			if (
				!v ||
				typeof v !== "object" ||
				types.isProxy(v) ||
				seen.has(v) ||
				v instanceof Error
			)
				throw brokerError();
			seen.add(v);
			const descriptors = Object.getOwnPropertyDescriptors(v);
			const entries: [string, GoalSdkJson][] = [];
			for (const [key, d] of Object.entries(descriptors)) {
				if (Array.isArray(v) && key === "length") continue;
				if (!("value" in d) || !d.enumerable) throw brokerError();
				if (d.value === undefined) continue;
				if (!semantic && /^(?:error|errorMessage|argumentsError|diagnostics)$/i.test(key)) {
					// Retain the fact that important SDK validation/error evidence was
					// omitted, without exposing its potentially secret raw message.
					entries.push([`${key}Omitted`, true]);
					continue;
				}
				if (!semantic && /^(?:cause|stack|headers|apiKey|authorization)$/i.test(key)) {
					entries.push([`${key}Omitted`, true]);
					continue;
				}
				if (key === "__proto__" || key === "constructor" || key === "prototype")
					throw brokerError();
				// Generated arguments are arbitrary task data, NOT HTTP metadata.
				// Keep their field names; redact actual known secrets/credential URLs
				// in values. Public citation URL fields remain intact everywhere.
				const childSemantic = semantic || key === "arguments" || key === "args" ||
					(key === "input" && own(v, "type").value === "tool_use");
				entries.push([redact(key), visit(d.value, depth + 1, childSemantic)]);
			}
			seen.delete(v);
			if (Array.isArray(v)) {
				if (
					entries.length !== v.length ||
					entries.some(([k], i) => k !== String(i))
				)
					throw brokerError();
				return entries.map(([, value]) => value);
			}
			if (new Set(entries.map(([key]) => key)).size !== entries.length) throw brokerError();
			return Object.fromEntries(entries);
		};
		const value = visit(input, 0);
		goalSdkJson(value, maximum);
		return value;
	};
	return { snapshot, addSecret };
}
/** SDK deltas carry a growing diagnostic copy of the WHOLE partial message.
 * Preserve the event's delta and the final message, not O(n²) duplicated state.
 * Raw provider events are never passed through this projection. */
export function projectGoalSdkEvent(value: unknown): unknown {
	if (!value || typeof value !== "object" || types.isProxy(value)) throw brokerError();
	const descriptors = Object.getOwnPropertyDescriptors(value);
	if (!Object.hasOwn(descriptors, "partial")) return value;
	const entries: Array<[string, unknown]> = [];
	for (const [key, descriptor] of Object.entries(descriptors)) {
		if (!descriptor.enumerable || !("value" in descriptor)) throw brokerError();
		if (key !== "partial") entries.push([key, descriptor.value]);
	}
	entries.push(["partialStateOmitted", true]);
	return Object.fromEntries(entries);
}

interface SdkObservationField {
	readonly present: boolean;
	readonly value: unknown;
}
// Descriptor reads do not invoke SDK/prototype accessors. A field's value stays
// unknown until its particular observation site checks the expected primitive.
function own(value: unknown, key: string): SdkObservationField {
	if (!value || typeof value !== "object" || types.isProxy(value))
		return { present: false, value: undefined };
	const descriptor = Object.getOwnPropertyDescriptor(value, key);
	return descriptor && "value" in descriptor
		? { present: true, value: descriptor.value }
		: { present: false, value: undefined };
}
/** Pure component observation; never a cost estimate, complete accounting or authority. */
export function goalSdkObservedUsage(
	api: GoalSdkModel["api"],
	event: unknown,
): boolean {
	const raw =
		api === "google-generative-ai"
			? own(event, "usageMetadata").value
			: api === "anthropic-messages"
				? (own(own(event, "message").value, "usage").value ??
					own(event, "usage").value)
				: own(own(event, "response").value, "usage").value;
	const keys =
		api === "google-generative-ai"
			? ["promptTokenCount", "candidatesTokenCount", "totalTokenCount"]
			: ["input_tokens", "output_tokens", "total_tokens"];
	return keys.some((key) => sdkInteger(own(raw, key).value, 0, 100_000_000));
}
async function runOriginalWorker(value: unknown): Promise<void> {
	let port: MessagePort | null = null;
	let broker: ReturnType<typeof createGoalSdkFetchBroker> | null = null;
	let sourceGuard: GoalSdkSourceGuard | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let finished = false;
	const life = new AbortController();
	const fault = (code: string) => {
		if (finished) return;
		finished = true;
		try {
			const sourceFailure = sourceGuard?.failureCode();
			port?.postMessage(goalSdkJson({ type: "fault", code, ...(sourceFailure ? { sourceFailure } : {}) }));
		} catch {
			/* Original parent may already have retired the port. */
		}
		life.abort();
		if (broker) broker.stopForTerminal(); else port?.ref();
		clearTimeout(timer);
	};
	try {
		const d = sdkFields(value, [
			"schema",
			"port",
			"sdkRoot",
			"apiKey",
			"request",
			"limits",
		], ["source"]);
		if (
			d.schema !== GOAL_SDK_REALM_PROTOCOL ||
			!(d.port instanceof MessagePort) ||
			typeof d.sdkRoot !== "string" ||
			typeof d.apiKey !== "string" ||
			!d.apiKey ||
			d.apiKey.length > 8192 ||
			typeof d.request !== "string" ||
			typeof d.limits !== "string"
		)
			throw brokerError();
		port = d.port;
		const request = validateGoalSdkRequest(JSON.parse(d.request)),
			limits = validateGoalSdkLimits(JSON.parse(d.limits));
		timer = setTimeout(() => fault("worker-timeout"), limits.wallMs);
		const filter = createGoalSdkEvidenceFilter([d.apiKey]);
		broker = createGoalSdkFetchBroker({
			port,
			model: request.model,
			limits,
			signal: life.signal,
			onFault: fault,
			addSecret: filter.addSecret,
		});
		Object.defineProperty(globalThis, "fetch", {
			value: broker.fetch,
			writable: false,
			configurable: false,
		});
		Object.defineProperty(globalThis, "WebSocket", {
			value: class {
				constructor() {
					fault("worker-protocol");
					throw brokerError();
				}
			},
			writable: false,
			configurable: false,
		});
		// SDK diagnostics can include raw credentials/errors. Parent also discards
		// both owned worker output streams; no raw errors are returned or logged.
		for (const key of ["log", "info", "warn", "error", "debug", "trace"] as const)
			console[key] = () => {};
		try {
			if (d.source !== undefined) {
				const prepared = snapshotGoalSdkSourceInstall(d.source);
				if (prepared.entryParentURL !== import.meta.url) throw brokerError();
				sourceGuard = installGoalSdkSourceGuard(prepared);
			}
			await verifyGoalSdkPinnedSources(d.sdkRoot);
		} catch {
			fault("sdk-source-mismatch");
			return;
		}
		if (finished || life.signal.aborted) return;
		const transcriptModule = await import(
			pathToFileURL(join(d.sdkRoot, "dist/utils/transcript.js")).href
		);
		const apiModule = await import(
			pathToFileURL(join(d.sdkRoot, API_FILES[request.model.api])).href
		);
		if (finished || life.signal.aborted) return;
		// These functions come ONLY from the fixed source-verified original modules,
		// never restored JSON or a supplied function/capability/type cast.
		if (
			typeof transcriptModule.normalizeContext !== "function" ||
			typeof apiModule.streamSimple !== "function"
		) {
			fault("sdk-source-mismatch");
			return;
		}
		let events = 0,
			bytes = 0,
			usageObserved = false;
		const record = (kind: "sdk" | "provider", value: unknown) => {
			if (finished || life.signal.aborted) throw brokerError();
			let snapshot: GoalSdkJson;
			try {
				snapshot = filter.snapshot(kind === "sdk" ? projectGoalSdkEvent(value) : value, limits.eventBytes);
				bytes += Buffer.byteLength(goalSdkJson(snapshot, limits.eventBytes));
				if (++events > limits.events || bytes > limits.evidenceBytes)
					throw brokerError();
			} catch {
				fault("evidence-limit");
				throw brokerError();
			}
			port?.postMessage(
				goalSdkJson({ type: "evidence", kind, value: snapshot, usageObserved }),
			);
		};
		const stream = apiModule.streamSimple(
			request.model,
			transcriptModule.normalizeContext(request.context),
			{
				...request.options,
				apiKey: d.apiKey,
				env: {},
				fetch: broker.fetch,
				signal: life.signal,
				maxRetries: 0,
				transport: "sse",
				disableContinuation: true,
				cacheRetention: "none",
				timeoutMs: limits.wallMs,
				...(request.model.api === "openai-codex-responses"
					? { onPayload: (body: unknown) => goalSdkCodexDeclaredCapPayload(body, request.options.maxTokens) }
					: {}),
				onProviderStreamEvent: (event: unknown) => {
					usageObserved ||= goalSdkObservedUsage(request.model.api, event);
					record("provider", event);
				},
			},
		);
		let terminal = false;
		for await (const event of stream) {
			if (finished || life.signal.aborted) return;
			record("sdk", event);
			const type = own(event, "type").value;
			if (type === "done" || type === "error") {
				const message = own(event, type === "done" ? "message" : "error").value;
				const safeMessage = filter.snapshot(message, limits.eventBytes);
				// Source proof is a separately bounded metadata transfer, not model
				// output and NEVER consent. Same original port preserves FIFO before done.
				if (sourceGuard) {
					try {
						const proof = Buffer.from(JSON.stringify(sourceGuard.snapshot()), "utf8");
						if (!proof.length || proof.length > GOAL_SDK_SOURCE_PROOF_BYTES) throw brokerError();
						for (let offset = 0, sequence = 0; offset < proof.length; offset += GOAL_SDK_SOURCE_PROOF_CHUNK, sequence++) {
							if (finished || life.signal.aborted) throw brokerError();
							port.postMessage(goalSdkJson({ type: "source-proof", sequence, totalBytes: proof.length,
								bodyBase64: proof.subarray(offset, offset + GOAL_SDK_SOURCE_PROOF_CHUNK).toString("base64") }));
						}
					} catch { fault("sdk-source-mismatch"); return; }
				}
				// SDK initializes Usage with zeroes. Only raw provider observations can
				// change UNKNOWN; normalized usage is never invoice/cap evidence.
				port.postMessage(
					goalSdkJson({
						type: "done",
						outcome: type === "done" ? "completed" : "sdk-error",
						message: safeMessage,
						usageObserved,
					}),
				);
				terminal = true;
				finished = true;
				clearTimeout(timer);
				// for-await break can await iterator.return() before finally.
				// Retain terminal custody BEFORE entering that external close.
				broker.stopForTerminal();
				break;
			}
		}
		if (!terminal && !finished) fault("sdk-error");
	} catch {
		fault("sdk-error");
	} finally {
		clearTimeout(timer);
		if (finished) {
			if (broker) broker.stopForTerminal(); else port?.ref();
		} else broker?.stop();
	}
}

// No import-time worker on the host and no user/runner code loader. A component
// fixture imports exports with a different workerData tag; it is not SDK proof.
if (!isMainThread && parentPort && workerData === GOAL_SDK_REALM_PROTOCOL) {
	const bootstrap = setTimeout(() => {
		parentPort?.close();
	}, 10_000);
	parentPort.once("message", (value: unknown) => {
		clearTimeout(bootstrap);
		void runOriginalWorker(value);
	});
}
