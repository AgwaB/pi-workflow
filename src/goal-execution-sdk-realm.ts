import { Worker, type MessagePort, MessageChannel } from "node:worker_threads";
import { isAbsolute, normalize } from "node:path";
import { types } from "node:util";
import { captureGoalSdkWorkerAssets, type GoalSdkWorkerAssets } from "./goal-execution-sdk-assets.js";
import { snapshotGoalSdkSourceInstall, type GoalSdkSourceInstall, type GoalSdkSourceProof } from "./goal-execution-sdk-source.js";
export const GOAL_SDK_SOURCE_PROOF_BYTES = 4 * 1024 * 1024;
export const GOAL_SDK_SOURCE_PROOF_CHUNK = 16 * 1024;

/** Private installed-SDK transport component, NOT an approval/admission API.
 * Only an ORIGINAL trusted host may supply sdkRoot, apiKey, onFetch and signal.
 * onFetch owns the consented-envelope check, exact wire qualification, the original physical
 * budget, a one-use physical-send fence, redirect refusal and HTTPS dispatch.
 * This component supplies NONE of those authorities. Never pass actor callbacks.
 * A worker is an import/ambient-state boundary, not an OS security sandbox.
 */
export const GOAL_SDK_REALM_PROTOCOL = "goal-sdk-realm/v1";
export type GoalSdkApi =
	| "anthropic-messages"
	| "openai-responses"
	| "openai-codex-responses"
	| "google-generative-ai";
export type GoalSdkJson =
	| null
	| boolean
	| number
	| string
	| GoalSdkJson[]
	| { [key: string]: GoalSdkJson };
export interface GoalSdkModel {
	id: string;
	name: string;
	api: GoalSdkApi;
	provider: "anthropic" | "openai" | "openai-codex" | "google";
	baseUrl: string;
	type?: "chat";
	reasoning: boolean;
	input: ("text" | "image")[];
	/** Stock SDK 1.5.2 metadata, preserved without relaxation or clamping. */
	inputLimits?: {
		maxRequestBytes?: number;
		images?: {
			maxPerMessage?: number;
			maxPerRequest?: number;
			resize?: { maxWidth?: number; maxHeight?: number; maxBytes?: number; jpegQuality?: number };
		};
	};
	cost: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		tiers?: {
			input: number;
			output: number;
			cacheRead: number;
			cacheWrite: number;
			inputTokensAbove: number;
		}[];
	};
	contextWindow: number;
	maxTokens: number;
	thinkingLevelMap?: { [level: string]: string | null };
	promptCache?: { short?: number; long?: number };
	/** Only the audited boolean subset is accepted. No fallback models, sampling
	 * overrides, headers, arbitrary provider options, env or endpoint templates. */
	compat?: { [key: string]: boolean };
}
export interface GoalSdkContext {
	systemPrompt?: string;
	messages: GoalSdkJson[];
	tools?: GoalSdkJson[];
}
export interface GoalSdkSimpleOptions {
	/** A stock SDK request option, NOT a proven wire/invoice cap. The audited Codex
	 * SSE implementation does not serialize maxTokens; the stock worker adds it as
	 * max_output_tokens and the strict wire guard verifies the exact value. */
	maxTokens: number;
	reasoning?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
	temperature?: number;
	toolChoice?: "auto" | "none";
	/** Required literals: no auto/WebSocket, retries, continuation or deferred work. */
	transport: "sse";
	maxRetries: 0;
	disableContinuation: true;
	cacheRetention: "none";
}
export interface GoalSdkRequest {
	model: GoalSdkModel;
	context: GoalSdkContext;
	options: GoalSdkSimpleOptions;
}
export interface GoalSdkLimits {
	wallMs: number;
	operationMs: number;
	exitMs: number;
	requestBytes: number;
	responseBytes: number;
	chunkBytes: number;
	evidenceBytes: number;
	eventBytes: number;
	events: number;
}
export const GOAL_SDK_DEFAULT_LIMITS: Readonly<GoalSdkLimits> = Object.freeze({
	wallMs: 60_000,
	operationMs: 10_000,
	exitMs: 2_000,
	requestBytes: 256 * 1024,
	responseBytes: 4 * 1024 * 1024,
	chunkBytes: 8 * 1024,
	evidenceBytes: 1024 * 1024,
	eventBytes: 64 * 1024,
	events: 1024,
});
/** Secret-bearing IN-MEMORY DTO for the original callback ONLY. Never journal,
 * stringify for diagnostics, log, return as evidence, or replay this request.
 * Binary (including stock Codex zstd) bytes are preserved, not re-encoded JSON.
 * The host MUST use redirect:error and MUST NOT retry this physical request. */
export interface GoalSdkWireRequest {
	url: string;
	method: "POST";
	headers: [string, string][];
	bodyBase64: string;
	redirect: "error";
}
export type GoalSdkParentFetch = (
	request: GoalSdkWireRequest,
	signal: AbortSignal,
) => Response | Promise<Response>;
export interface GoalSdkRealmOptions {
	/** Exact canonical absolute ORIGINAL pi-ai package root, not the development
	 * package, a staging copy, the coding-agent root or an import specifier. */
	sdkRoot: string;
	apiKey: string;
	request: GoalSdkRequest;
	limits: GoalSdkLimits;
	onFetch: GoalSdkParentFetch;
	/** Inert provenance only. Production must supply original qualified enforce
	 * proof; absent source remains an explicitly unqualified component path. */
	source?: GoalSdkSourceInstall;
}
export interface GoalSdkBrokerEvidence {
	logicalFetches: number;
	forwardedFetches: number;
	responseBytes: number;
	fetchPending: boolean;
	readPending: boolean;
	cancelPending: boolean;
	cleanupFailed: boolean;
	unresolved: boolean;
	responseStatus: number | null;
}
export interface GoalSdkRealmResult {
	outcome: "completed" | "failed" | "cancelled";
	reason: string;
	thread: "exited" | "unresolved" | "not-started";
	terminationRequested: boolean;
	broker: GoalSdkBrokerEvidence;
	/** Data only: NEVER execute a returned tool call or treat it as authority. */
	transcript: { kind: "sdk" | "provider"; value: GoalSdkJson }[];
	message: GoalSdkJson | null;
	sourceProof: GoalSdkSourceProof | null;
	sourceFailure: string | null;
	/** Own original TS/compiled-build observation; not authenticated consent. */
	bootstrapDigest: string;
	usage: {
		state: "unknown" | "provider-observed";
		normalizedIsInvoiceProof: false;
	};
	requestedModel: { api: GoalSdkApi; provider: string; id: string };
	unresolved: boolean;
}
export interface GoalSdkRealm {
	readonly bootstrapDigest: string;
	result: Promise<GoalSdkRealmResult>;
	/** Recheck the SAME original own assets, including after awaited host preparation. */
	assertSourceCurrent(): void;
	/** Idempotent; never relaunches or retries. Does not stringify the reason. */
	stop(): void;
}

const MAX_FRAME_BYTES = 1024 * 1024;
function invalid(): never {
	throw new Error("Goal SDK realm invalid data");
}
export function sdkFields(
	value: unknown,
	required: readonly string[],
	optional: readonly string[] = [],
): Record<string, unknown> {
	if (
		!value ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		types.isProxy(value)
	)
		invalid();
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) invalid();
	const descriptors = Object.getOwnPropertyDescriptors(value);
	const keys = Reflect.ownKeys(descriptors);
	if (
		required.some((k) => !Object.hasOwn(descriptors, k)) ||
		keys.some(
			(k) =>
				typeof k !== "string" ||
				(!required.includes(k) && !optional.includes(k)) ||
				!descriptors[k].enumerable ||
				!("value" in descriptors[k]),
		)
	)
		invalid();
	return value as Record<string, unknown>; // Validated data only, never a capability.
}
export function sdkInteger(
	value: unknown,
	low: number,
	high: number,
): value is number {
	return (
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value >= low &&
		value <= high &&
		!Object.is(value, -0)
	);
}
function text(value: unknown, max = 16_384, empty = false): value is string {
	return (
		typeof value === "string" &&
		(empty || value.length > 0) &&
		value.length <= max &&
		!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
			value,
		)
	);
}
/** Strict bounded finite JSON; no getters, toJSON, proxy traps, prototypes,
 * symbols, holes or coercion. The private wire permits larger base64 strings
 * than Goal authority JSON; it deliberately grants no authority at all. */
export function goalSdkJson(value: unknown, maximum = MAX_FRAME_BYTES): string {
	let nodes = 0,
		bytes = 0;
	const seen = new Set<object>();
	const visit = (v: unknown, depth: number): string => {
		if (++nodes > 25_000 || depth > 24) invalid();
		if (v === null || typeof v === "boolean") return String(v);
		if (typeof v === "number") {
			if (!Number.isFinite(v)) invalid();
			return JSON.stringify(v);
		}
		if (typeof v === "string") {
			if (!text(v, maximum, true) || (bytes += Buffer.byteLength(v)) > maximum)
				invalid();
			return JSON.stringify(v);
		}
		if (!v || typeof v !== "object" || types.isProxy(v) || seen.has(v)) invalid();
		seen.add(v);
		const array = Array.isArray(v),
			d = Object.getOwnPropertyDescriptors(v),
			keys = Reflect.ownKeys(d);
		if (
			keys.some(
				(k) =>
					typeof k !== "string" ||
					!("value" in d[k]) ||
					(!d[k].enumerable && !(array && k === "length")),
			)
		)
			invalid();
		let result: string;
		if (array) {
			if (
				Object.getPrototypeOf(v) !== Array.prototype ||
				v.length > 4096 ||
				keys.length !== v.length + 1 ||
				keys.some((k, i) => k !== (i === v.length ? "length" : String(i)))
			)
				invalid();
			result = `[${Array.from({ length: v.length }, (_, i) => visit(d[String(i)].value, depth + 1)).join(",")}]`;
		} else {
			if (
				Object.getPrototypeOf(v) !== Object.prototype &&
				Object.getPrototypeOf(v) !== null
			)
				invalid();
			const parts: string[] = [];
			for (const k of Object.keys(d)) {
				if (k === "__proto__" || k === "constructor" || k === "prototype")
					invalid();
				parts.push(`${visit(k, depth + 1)}:${visit(d[k].value, depth + 1)}`);
			}
			result = `{${parts.join(",")}}`;
		}
		seen.delete(v);
		if (Buffer.byteLength(result) > maximum) invalid();
		return result;
	};
	const result = visit(value, 0);
	if (Buffer.byteLength(result) > maximum) invalid();
	return result;
}
export function parseGoalSdkFrame(value: unknown): Record<string, unknown> {
	if (typeof value !== "string" || Buffer.byteLength(value) > MAX_FRAME_BYTES)
		invalid();
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		invalid();
	}
	// Exact spelling also rejects duplicate/escaped-alias keys and noncanonical data.
	if (goalSdkJson(parsed) !== value) invalid();
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) invalid();
	return parsed as Record<string, unknown>;
}
export function validateGoalSdkLimits(value: unknown): GoalSdkLimits {
	const d = sdkFields(value, Object.keys(GOAL_SDK_DEFAULT_LIMITS));
	const caps: GoalSdkLimits = {
		// SDK work is OUTSIDE short authenticated handlers. The fixed factory
		// must bind this to the declared agent and original per-job deadline.
		wallMs: 3_600_000,
		operationMs: 30_000,
		exitMs: 10_000,
		requestBytes: 512 * 1024,
		responseBytes: 16 * 1024 * 1024,
		chunkBytes: 16 * 1024,
		evidenceBytes: 4 * 1024 * 1024,
		eventBytes: 256 * 1024,
		events: 4096,
	};
	for (const key of Object.keys(caps) as (keyof GoalSdkLimits)[])
		if (!sdkInteger(d[key], 1, caps[key])) invalid();
	if (
		Number(d.operationMs) > Number(d.wallMs) ||
		Number(d.chunkBytes) > Number(d.responseBytes) ||
		Number(d.eventBytes) > Number(d.evidenceBytes)
	)
		invalid();
	return JSON.parse(goalSdkJson(d)) as GoalSdkLimits;
}
const ENDPOINTS: Record<
	GoalSdkApi,
	{ provider: GoalSdkModel["provider"]; baseUrl: string }
> = {
	"anthropic-messages": {
		provider: "anthropic",
		baseUrl: "https://api.anthropic.com",
	},
	"openai-responses": {
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
	},
	"openai-codex-responses": {
		provider: "openai-codex",
		baseUrl: "https://chatgpt.com/backend-api",
	},
	"google-generative-ai": {
		provider: "google",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
	},
};
function cost(value: unknown, tier = false): void {
	const d = sdkFields(
		value,
		[
			"input",
			"output",
			"cacheRead",
			"cacheWrite",
			...(tier ? ["inputTokensAbove"] : []),
		],
		tier ? [] : ["tiers"],
	);
	for (const k of ["input", "output", "cacheRead", "cacheWrite"])
		if (typeof d[k] !== "number" || !Number.isFinite(d[k]) || Number(d[k]) < 0)
			invalid();
	if (tier && !sdkInteger(d.inputTokensAbove, 0, 100_000_000)) invalid();
	if (d.tiers !== undefined) {
		if (!Array.isArray(d.tiers) || d.tiers.length > 16) invalid();
		let previous = -1;
		for (const t of d.tiers) {
			cost(t, true);
			if (t.inputTokensAbove <= previous) invalid();
			previous = t.inputTokensAbove;
		}
	}
}
function content(value: unknown, allowed: readonly string[]): void {
	if (!Array.isArray(value) || value.length > 128) invalid();
	for (const entry of value) {
		const b = sdkFields(
			entry,
			["type"],
			[
				"text",
				"textSignature",
				"thinking",
				"thinkingSignature",
				"redacted",
				"id",
				"name",
				"arguments",
				"thoughtSignature",
				"namespace",
				"data",
				"mimeType",
			],
		);
		if (typeof b.type !== "string" || !allowed.includes(b.type)) invalid();
		if (b.type === "text") {
			sdkFields(b, ["type", "text"], ["textSignature"]);
			if (!text(b.text, 16_384, true)) invalid();
			if (b.textSignature !== undefined && !text(b.textSignature)) invalid();
		} else if (b.type === "thinking") {
			sdkFields(b, ["type", "thinking"], ["thinkingSignature", "redacted"]);
			if (!text(b.thinking, 16_384, true)) invalid();
			if (b.thinkingSignature !== undefined && !text(b.thinkingSignature))
				invalid();
			if (b.redacted !== undefined && typeof b.redacted !== "boolean") invalid();
		} else if (b.type === "image") {
			sdkFields(b, ["type", "data", "mimeType"]);
			if (
				!text(b.data, 64 * 1024) ||
				!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
					b.data,
				) ||
				!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(
					String(b.mimeType),
				)
			)
				invalid();
		} else {
			sdkFields(
				b,
				["type", "id", "name", "arguments"],
				["thoughtSignature", "namespace"],
			);
			if (
				!text(b.id, 256) ||
				!text(b.name, 128) ||
				!b.arguments ||
				typeof b.arguments !== "object" ||
				Array.isArray(b.arguments)
			)
				invalid();
			for (const k of ["thoughtSignature", "namespace"])
				if (b[k] !== undefined && !text(b[k])) invalid();
		}
	}
}
function tools(value: unknown): void {
	if (!Array.isArray(value) || value.length > 64) invalid();
	const names = new Set<string>();
	for (const item of value) {
		const t = sdkFields(
			item,
			["name", "description", "parameters"],
			["constrainedSampling"],
		);
		if (
			!text(t.name, 64) ||
			!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(t.name) ||
			names.has(t.name) ||
			!text(t.description, 4096, true)
		)
			invalid();
		names.add(t.name);
		const p = sdkFields(
			t.parameters,
			["type"],
			[
				"properties",
				"required",
				"additionalProperties",
				"$defs",
				"definitions",
				"description",
			],
		);
		if (p.type !== "object") invalid();
		if (t.constrainedSampling !== undefined && t.constrainedSampling !== false) {
			const c = sdkFields(t.constrainedSampling, ["type", "strict"]);
			// Require strict or fail: never invoke Anthropic's preferred-strict fallback.
			if (c.type !== "json_schema" || c.strict !== "require") invalid();
		}
	}
}
function usage(value: unknown): void {
	const u = sdkFields(
		value,
		["input", "output", "cacheRead", "cacheWrite", "totalTokens", "cost"],
		["cacheWrite1h", "reasoning"],
	);
	for (const k of Object.keys(u))
		if (k !== "cost" && !sdkInteger(u[k], 0, 100_000_000)) invalid();
	const c = sdkFields(
		u.cost,
		["input", "output", "cacheRead", "cacheWrite", "total"],
		["totalFromProvider"],
	);
	for (const k of ["input", "output", "cacheRead", "cacheWrite", "total"])
		if (typeof c[k] !== "number" || !Number.isFinite(c[k]) || Number(c[k]) < 0)
			invalid();
	if (
		c.totalFromProvider !== undefined &&
		typeof c.totalFromProvider !== "boolean"
	)
		invalid();
}
export function validateGoalSdkRequest(value: unknown): GoalSdkRequest {
	// Validate first without evaluating even one user getter; then inspect a fresh clone.
	const d = sdkFields(JSON.parse(goalSdkJson(value, 256 * 1024)), [
		"model",
		"context",
		"options",
	]);
	const m = sdkFields(
		d.model,
		[
			"id",
			"name",
			"api",
			"provider",
			"baseUrl",
			"reasoning",
			"input",
			"cost",
			"contextWindow",
			"maxTokens",
		],
		["type", "thinkingLevelMap", "promptCache", "compat", "inputLimits"],
	);
	if (typeof m.api !== "string" || !Object.hasOwn(ENDPOINTS, m.api)) invalid();
	const endpoint = ENDPOINTS[m.api as GoalSdkApi];
	if (
		m.provider !== endpoint.provider ||
		m.baseUrl !== endpoint.baseUrl ||
		!text(m.id, 200) ||
		!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(m.id) ||
		!text(m.name, 256) ||
		typeof m.reasoning !== "boolean" ||
		(m.type !== undefined && m.type !== "chat") ||
		!sdkInteger(m.contextWindow, 1, 100_000_000) ||
		!sdkInteger(m.maxTokens, 1, 10_000_000) ||
		m.maxTokens > m.contextWindow ||
		!Array.isArray(m.input) ||
		m.input.length < 1 ||
		m.input.length > 2 ||
		m.input[0] !== "text" ||
		(m.input.length === 2 && m.input[1] !== "image")
	)
		invalid();
	cost(m.cost);
	if (m.thinkingLevelMap !== undefined) {
		const levels = sdkFields(
			m.thinkingLevelMap,
			[],
			["off", "minimal", "low", "medium", "high", "xhigh", "max"],
		);
		for (const v of Object.values(levels))
			if (v !== null && (!text(v, 32) || !/^[A-Za-z0-9_-]+$/.test(v))) invalid();
	}
	if (m.inputLimits !== undefined) {
		// Exact public SDK model-schema.js shape. Unknown future preprocessing
		// semantics refuse, rather than disappearing from the qualified DTO.
		const inputLimits = sdkFields(m.inputLimits, [], ["maxRequestBytes", "images"]);
		if (inputLimits.maxRequestBytes !== undefined && !sdkInteger(inputLimits.maxRequestBytes, 1, Number.MAX_SAFE_INTEGER)) invalid();
		if (inputLimits.images !== undefined) {
			const images = sdkFields(inputLimits.images, [], ["maxPerMessage", "maxPerRequest", "resize"]);
			for (const key of ["maxPerMessage", "maxPerRequest"])
				if (images[key] !== undefined && !sdkInteger(images[key], 1, Number.MAX_SAFE_INTEGER)) invalid();
			if (images.resize !== undefined) {
				const resize = sdkFields(images.resize, [], ["maxWidth", "maxHeight", "maxBytes", "jpegQuality"]);
				for (const [key, v] of Object.entries(resize))
					if (!sdkInteger(v, 1, key === "jpegQuality" ? 100 : Number.MAX_SAFE_INTEGER)) invalid();
			}
		}
	}
	if (m.promptCache !== undefined) {
		const p = sdkFields(m.promptCache, [], ["short", "long"]);
		for (const v of Object.values(p)) if (!sdkInteger(v, 0, 86400)) invalid();
	}
	if (m.compat !== undefined) {
		const common = ["supportsMidConvoSystemMessages"];
		const anthropic = [
			"supportsEagerToolInputStreaming",
			"supportsLongCacheRetention",
			"supportsCacheControlOnTools",
			"supportsTemperature",
			"allowEmptySignature",
			"supportsStrictTools",
			"supportsMidConvoToolChanges",
			"supportsMidConvoEffort",
			"forceAdaptiveThinking",
		];
		const openai = [
			"supportsDeveloperRole",
			"supportsLongCacheRetention",
			"supportsStrictMode",
			"supportsOpenAIGrammarTools",
			"supportsAdditionalTools",
			"supportsToolSearch",
			"supportsExplicitPromptCacheMode",
			"supportsMaxOutputTokens",
			"supportsMidConvoEffort",
		];
		const c = sdkFields(
			m.compat,
			[],
			m.api === "google-generative-ai"
				? []
				: [...common, ...(m.api === "anthropic-messages" ? anthropic : openai)],
		);
		if (Object.values(c).some((v) => typeof v !== "boolean")) invalid();
	}
	const c = sdkFields(d.context, ["messages"], ["systemPrompt", "tools"]);
	if (c.systemPrompt !== undefined && !text(c.systemPrompt, 16_384, true))
		invalid();
	if (c.tools !== undefined) tools(c.tools);
	if (!Array.isArray(c.messages) || c.messages.length > 256) invalid();
	let requestImages = 0;
	for (const item of c.messages) {
		const msg = sdkFields(
			item,
			["role", "content", "timestamp"],
			[
				"sections",
				"toolsAdded",
				"toolsRemoved",
				"api",
				"provider",
				"model",
				"responseModel",
				"responseId",
				"providerThinkingLevel",
				"thinkingLevel",
				"usage",
				"stopReason",
				"rawStopReason",
				"endTurn",
				"durationMs",
				"toolCallId",
				"toolName",
				"isError",
			],
		);
		if (!sdkInteger(msg.timestamp, 0, Number.MAX_SAFE_INTEGER)) invalid();
		if (msg.role === "user") {
			sdkFields(msg, ["role", "content", "timestamp"]);
			if (typeof msg.content === "string") {
				if (!text(msg.content, 16_384, true)) invalid();
			} else content(msg.content, ["text", "image"]);
		} else if (msg.role === "system") {
			sdkFields(
				msg,
				["role", "content", "timestamp"],
				["sections", "toolsAdded", "toolsRemoved"],
			);
			if (typeof msg.content === "string") {
				if (!text(msg.content, 16_384, true)) invalid();
			} else content(msg.content, ["text"]);
			if (msg.sections !== undefined) {
				if (
					!msg.sections ||
					typeof msg.sections !== "object" ||
					Array.isArray(msg.sections)
				)
					invalid();
				for (const [k, v] of Object.entries(msg.sections))
					if (!text(k, 128) || (v !== null && !text(v, 16_384, true))) invalid();
			}
			if (msg.toolsAdded !== undefined) tools(msg.toolsAdded);
			if (msg.toolsRemoved !== undefined) {
				if (!Array.isArray(msg.toolsRemoved) || msg.toolsRemoved.length > 64)
					invalid();
				for (const t of msg.toolsRemoved)
					if (!text(sdkFields(t, ["name"]).name, 64)) invalid();
			}
		} else if (msg.role === "toolResult") {
			sdkFields(
				msg,
				["role", "content", "timestamp", "toolCallId", "toolName", "isError"],
				["durationMs"],
			);
			content(msg.content, ["text", "image"]);
			if (
				!text(msg.toolCallId, 256) ||
				!text(msg.toolName, 128) ||
				typeof msg.isError !== "boolean"
			)
				invalid();
		} else if (msg.role === "assistant") {
			sdkFields(
				msg,
				[
					"role",
					"content",
					"timestamp",
					"api",
					"provider",
					"model",
					"usage",
					"stopReason",
				],
				[
					"responseModel",
					"responseId",
					"providerThinkingLevel",
					"thinkingLevel",
					"rawStopReason",
					"endTurn",
					"durationMs",
				],
			);
			content(msg.content, ["text", "thinking", "toolCall"]);
			usage(msg.usage);
			for (const k of [
				"api",
				"provider",
				"model",
				"responseModel",
				"responseId",
				"providerThinkingLevel",
				"thinkingLevel",
				"rawStopReason",
			])
				if (msg[k] !== undefined && !text(msg[k], 256)) invalid();
			if (
				!["stop", "length", "toolUse", "error", "aborted"].includes(
					String(msg.stopReason),
				) ||
				(msg.endTurn !== undefined && typeof msg.endTurn !== "boolean")
			)
				invalid();
		} else invalid();
		if ((msg.role === "user" || msg.role === "toolResult") && Array.isArray(msg.content)) {
			const count = msg.content.filter(block => block.type === "image").length;
			requestImages += count;
			const imageLimits = (m.inputLimits as GoalSdkModel["inputLimits"])?.images;
			if (count && !(m.input as string[]).includes("image")) invalid();
			// Cache-safe preprocessing must happen before history insertion in the
			// SDK agent. This direct stream component cannot pretend to perform it.
			if (count && imageLimits?.resize !== undefined)
				throw new Error("Goal SDK image preprocessing is not qualified; request refused before SDK execution");
			// Provider serializers can group distinct context/tool messages. Do not
			// claim that a per-context count proves the native per-message bound.
			if (count && imageLimits?.maxPerMessage !== undefined)
				throw new Error("Goal SDK provider-message image grouping is not qualified; request refused before SDK execution");
			if (imageLimits?.maxPerRequest !== undefined && requestImages > imageLimits.maxPerRequest) invalid();
		}
		if (
			msg.durationMs !== undefined &&
			(typeof msg.durationMs !== "number" ||
				!Number.isFinite(msg.durationMs) ||
				msg.durationMs < 0)
		)
			invalid();
	}
	const o = sdkFields(
		d.options,
		[
			"maxTokens",
			"transport",
			"maxRetries",
			"disableContinuation",
			"cacheRetention",
		],
		["reasoning", "temperature", "toolChoice"],
	);
	if (
		!sdkInteger(o.maxTokens, 16, m.maxTokens) ||
		o.transport !== "sse" ||
		o.maxRetries !== 0 ||
		o.disableContinuation !== true ||
		o.cacheRetention !== "none"
	)
		invalid();
	if (o.reasoning !== undefined) {
		if (
			typeof o.reasoning !== "string" ||
			!["minimal", "low", "medium", "high", "xhigh", "max"].includes(
				o.reasoning,
			) ||
			m.reasoning !== true
		)
			invalid();
		const mapping =
			m.thinkingLevelMap === undefined
				? undefined
				: sdkFields(
						m.thinkingLevelMap,
						[],
						["off", "minimal", "low", "medium", "high", "xhigh", "max"],
					)[o.reasoning];
		if (
			mapping === null ||
			((o.reasoning === "xhigh" || o.reasoning === "max") && mapping === undefined)
		)
			invalid();
		if (
			m.api === "google-generative-ai" &&
			typeof mapping === "string" &&
			!["minimal", "low", "medium", "high"].includes(mapping.toLowerCase())
		)
			invalid();
	}
	if (
		o.temperature !== undefined &&
		(typeof o.temperature !== "number" ||
			!Number.isFinite(o.temperature) ||
			o.temperature < 0 ||
			o.temperature > 2)
	)
		invalid();
	if (
		o.toolChoice !== undefined &&
		o.toolChoice !== "auto" &&
		o.toolChoice !== "none"
	)
		invalid();
	// SAFETY: every field above is schema-checked, bounded inert JSON, not a capability.
	return d as unknown as GoalSdkRequest;
}
export function validateGoalSdkWire(
	value: unknown,
	model: GoalSdkModel,
	limits: GoalSdkLimits,
): GoalSdkWireRequest {
	const d = sdkFields(value, [
		"url",
		"method",
		"headers",
		"bodyBase64",
		"redirect",
	]);
	if (!text(d.url, 8192) || d.method !== "POST" || d.redirect !== "error")
		invalid();
	let url: URL, base: URL;
	try {
		url = new URL(d.url);
		base = new URL(model.baseUrl);
	} catch {
		invalid();
	}
	const path =
		model.api === "anthropic-messages"
			? "/v1/messages"
			: model.api === "openai-responses"
				? "/v1/responses"
				: model.api === "openai-codex-responses"
					? "/backend-api/codex/responses"
					: `/v1beta/models/${model.id}:streamGenerateContent`;
	if (
		url.protocol !== "https:" ||
		url.origin !== base.origin ||
		url.pathname !== path ||
		url.username ||
		url.password ||
		url.hash
	)
		invalid();
	const seen = new Set<string>();
	for (const [k, v] of url.searchParams) {
		if (seen.has(k)) invalid();
		seen.add(k);
		if (
			!(model.api === "anthropic-messages" && k === "beta" && v === "true") &&
			!(
				model.api === "google-generative-ai" &&
				((k === "alt" && v === "sse") ||
					(k === "key" && v.length > 0 && v.length <= 8192))
			)
		)
			invalid();
	}
	validateGoalSdkHeaders(d.headers);
	const body = decodeGoalSdkBytes(d.bodyBase64, limits.requestBytes);
	if (model.inputLimits?.maxRequestBytes !== undefined && body.byteLength > model.inputLimits.maxRequestBytes) invalid();
	// SAFETY: exact fields, endpoint, headers and canonical bounded bytes were checked.
	return d as unknown as GoalSdkWireRequest;
}
export function validateGoalSdkHeaders(
	value: unknown,
	response = false,
): asserts value is [string, string][] {
	if (!Array.isArray(value) || value.length > 96) invalid();
	let bytes = 0;
	const names = new Set<string>();
	for (const pair of value) {
		if (
			!Array.isArray(pair) ||
			pair.length !== 2 ||
			!text(pair[0], 128) ||
			!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(pair[0]) ||
			!text(pair[1], 8192, true) ||
			/[\r\n\0]/.test(pair[1]) ||
			(names.has(pair[0]) && !(response && pair[0] === "set-cookie"))
		)
			invalid();
		names.add(pair[0]);
		bytes += Buffer.byteLength(pair[0]) + Buffer.byteLength(pair[1]);
	}
	if (bytes > 32 * 1024) invalid();
}
export function decodeGoalSdkBytes(
	value: unknown,
	maximum: number,
): Uint8Array {
	if (
		typeof value !== "string" ||
		value.length > Math.ceil(maximum / 3) * 4 ||
		!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
			value,
		)
	)
		invalid();
	const bytes = Buffer.from(value, "base64");
	if (bytes.byteLength > maximum || bytes.toString("base64") !== value)
		invalid();
	return bytes;
}

/** Component-level parent half. Call only on a newly owned private port. Exposed
 * for component tests, not as a restoration/activation API. Frames cannot select
 * callbacks, roots, credentials, models, limits, or termination targets. */
export function createGoalSdkParentBroker(input: {
	port: MessagePort;
	model: GoalSdkModel;
	limits: GoalSdkLimits;
	onFetch: GoalSdkParentFetch;
	onFault: (code: string) => void;
}) {
	const { port, model, limits, onFetch, onFault } = input;
	const deadline = performance.now() + limits.wallMs;
	const life = new AbortController();
	let stopped = false,
		logicalFetches = 0,
		forwardedFetches = 0,
		responseBytes = 0;
	let fetchPending = false,
		readPending = false,
		cancelPending = false,
		cleanupFailed = false,
		responseStatus: number | null = null;
	let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
	let carry: Uint8Array | null = null,
		offset = 0,
		sequence = 0,
		pulling = false,
		responseClosed = false;
	const timers = new Set<ReturnType<typeof setTimeout>>();
	let cancelDone: Promise<void> = Promise.resolve();
	const send = (data: unknown) => {
		if (!stopped) port.postMessage(goalSdkJson(data));
	};
	const fail = (code: string) => {
		if (!stopped) onFault(code);
	};
	const watch = () => {
		const timer = setTimeout(() => {
			timers.delete(timer);
			fail("broker-timeout");
		}, Math.max(1, Math.ceil(deadline - performance.now())));
		timers.add(timer);
		return timer;
	};
	const clear = (timer: ReturnType<typeof setTimeout>) => {
		clearTimeout(timer);
		timers.delete(timer);
	};
	const cancel = () => {
		if (responseClosed) return;
		responseClosed = true;
		carry = null;
		const owned = reader;
		if (!owned) return;
		cancelPending = true;
		// Never await arbitrary transport completion as worker cleanup. Cancellation
		// itself is observed separately, under a finite drain deadline.
		cancelDone = new Promise<void>((resolve) => {
			try {
				const pending = owned.cancel();
				Promise.prototype.then.call(
					pending,
					() => {
						cancelPending = false;
						try {
							owned.releaseLock();
						} catch {
							cleanupFailed = true;
						}
						resolve();
					},
					() => {
						cancelPending = false;
						cleanupFailed = true;
						resolve();
					},
				);
			} catch {
				cancelPending = false;
				cleanupFailed = true;
				resolve();
			}
		});
	};
	const lateResponse = (value: unknown) => {
		// Only the original trusted callback's native Response is touched, never
		// a message-supplied response/thenable or arbitrary cleanup function.
		if (!(value instanceof Response) || types.isProxy(value)) return;
		try {
			const body = value.body;
			if (body && !body.locked) {
				cancelPending = true;
				cancelDone = new Promise<void>((resolve) => {
					try {
						Promise.prototype.then.call(
							body.cancel(),
							() => {
								cancelPending = false;
								resolve();
							},
							() => {
								cancelPending = false;
								cleanupFailed = true;
								resolve();
							},
						);
					} catch {
						cancelPending = false;
						cleanupFailed = true;
						resolve();
					}
				});
			} else if (body) cleanupFailed = true;
		} catch {
			cleanupFailed = true;
		}
	};
	const begin = (request: GoalSdkWireRequest) => {
		fetchPending = true;
		const timer = watch();
		queueMicrotask(() => {
			if (stopped || life.signal.aborted) {
				fetchPending = false;
				clear(timer);
				return;
			}
			let result: unknown;
			try {
				forwardedFetches++;
				result = onFetch(request, life.signal);
			} catch {
				fetchPending = false;
				clear(timer);
				fail("parent-fetch-error");
				return;
			}
			const received = (response: unknown) => {
				fetchPending = false;
				clear(timer);
				if (stopped || life.signal.aborted) {
					lateResponse(response);
					return;
				}
				try {
					if (!(response instanceof Response) || types.isProxy(response)) invalid();
					responseStatus = response.status;
					if (
						response.redirected ||
						!sdkInteger(responseStatus, 200, 599) ||
						(responseStatus >= 300 && responseStatus < 400)
					)
						invalid();
					const headers: [string, string][] = [...response.headers.entries()];
					validateGoalSdkHeaders(headers, true);
					if (!text(response.statusText, 256, true)) invalid();
					const length = response.headers.get("content-length");
					if (
						length !== null &&
						(!/^\d+$/.test(length) || Number(length) > limits.responseBytes)
					)
						invalid();
					if (response.body) reader = response.body.getReader();
					send({
						type: "head",
						status: responseStatus,
						statusText: response.statusText,
						headers,
						body: reader !== null,
					});
				} catch {
					lateResponse(response);
					fail("response-metadata-invalid");
				}
			};
			if (types.isPromise(result) && result instanceof Promise) {
				try {
					Promise.prototype.then.call(result, received, () => {
						fetchPending = false;
						clear(timer);
						fail("parent-fetch-error");
					});
				} catch {
					fetchPending = false;
					cleanupFailed = true;
					clear(timer);
					fail("parent-fetch-contract");
				}
			} else if (result instanceof Response) received(result);
			else {
				fetchPending = false;
				clear(timer);
				fail("parent-fetch-contract");
			}
		});
	};
	const pull = async (next: number) => {
		if (pulling || responseClosed || next !== sequence + 1 || !reader) {
			fail("response-pull-invalid");
			return;
		}
		pulling = true;
		sequence = next;
		const timer = watch();
		try {
			if (!carry) {
				readPending = true;
				const item = await reader.read(); // watchdog + stop fence; never joined by drain
				readPending = false;
				if (stopped || responseClosed) return;
				if (item.done) {
					responseClosed = true;
					reader.releaseLock();
					send({ type: "end", sequence });
					return;
				}
				if (!(item.value instanceof Uint8Array) || item.value.byteLength === 0)
					invalid();
				responseBytes += item.value.byteLength;
				if (responseBytes > limits.responseBytes) invalid();
				carry = item.value;
				offset = 0;
			}
			const chunk = carry.subarray(offset, offset + limits.chunkBytes);
			offset += chunk.byteLength;
			const bodyBase64 = Buffer.from(chunk).toString("base64");
			if (offset === carry.byteLength) carry = null;
			send({ type: "chunk", sequence, bodyBase64 });
		} catch {
			readPending = false;
			fail("response-body-error");
		} finally {
			clear(timer);
			pulling = false;
		}
	};
	return {
		receive(frame: Record<string, unknown>): void {
			if (stopped) return;
			try {
				if (frame.type === "fetch") {
					sdkFields(frame, ["type", "request"]);
					if (++logicalFetches !== 1) {
						fail("second-logical-fetch");
						return;
					}
					begin(validateGoalSdkWire(frame.request, model, limits));
				} else if (frame.type === "pull") {
					sdkFields(frame, ["type", "sequence"]);
					if (!sdkInteger(frame.sequence, 1, limits.responseBytes + 1)) invalid();
					void pull(frame.sequence);
				} else if (frame.type === "cancel-response") {
					sdkFields(frame, ["type"]);
					cancel();
					if (!life.signal.aborted)
						life.abort(new Error("Goal SDK response cancelled"));
					send({ type: "cancelled" });
				} else invalid();
			} catch {
				fail("broker-frame-invalid");
			}
		},
		stop(reason?: unknown): void {
			if (stopped) return;
			stopped = true;
			for (const timer of timers) clearTimeout(timer);
			timers.clear();
			if (!life.signal.aborted) life.abort(reason);
			cancel();
		},
		async drain(): Promise<void> {
			// Only cancellation, never onFetch or an arbitrary parent operation.
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([
				cancelDone,
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, limits.exitMs);
				}),
			]);
			if (timer) clearTimeout(timer);
		},
		status(): GoalSdkBrokerEvidence {
			return {
				logicalFetches,
				forwardedFetches,
				responseBytes,
				fetchPending,
				readPending,
				cancelPending,
				responseStatus,
				cleanupFailed,
				unresolved: fetchPending || readPending || cancelPending || cleanupFailed,
			};
		},
	};
}

/** Public own-build metadata only; no worker, SDK import, credentials or consent. */
export function captureGoalSdkRealmAssets(): GoalSdkWorkerAssets {
	return captureGoalSdkWorkerAssets(import.meta.url);
}

export interface GoalSdkSourceProofReceiver {
	/** Inert immutable metadata, not original proof custody or permission. */
	readonly source: GoalSdkSourceInstall;
	receive(frame: unknown): GoalSdkSourceProof | null;
	requireComplete(): GoalSdkSourceProof;
	revoke(): void;
}
/** The same bounded metadata state machine used by the original private port.
 * This public data validator never constructs a worker, peer or authority. */
export function createGoalSdkSourceProofReceiver(input: unknown): GoalSdkSourceProofReceiver {
	const source = snapshotGoalSdkSourceInstall(input), chunks: Uint8Array[] = [];
	let bytes = 0, total: number | null = null, proof: GoalSdkSourceProof | null = null, failed = false;
	const reject = (): never => { failed = true; chunks.length = 0; throw new Error("Goal SDK source proof frame invalid or retired"); };
	return Object.freeze({ source,
		receive(value: unknown) {
			if (failed || proof) return reject();
			try {
				const f = sdkFields(value, ["type", "sequence", "totalBytes", "bodyBase64"]);
				if (f.type !== "source-proof" || !sdkInteger(f.sequence, 0, 255) || f.sequence !== chunks.length ||
					!sdkInteger(f.totalBytes, 1, GOAL_SDK_SOURCE_PROOF_BYTES) || (total !== null && total !== f.totalBytes)) return reject();
				total = f.totalBytes as number;
				const chunk = decodeGoalSdkBytes(f.bodyBase64, GOAL_SDK_SOURCE_PROOF_CHUNK);
				if (!chunk.length || bytes + chunk.length > total) return reject();
				chunks.push(chunk); bytes += chunk.length;
				if (bytes === total) {
					const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
					const parsed: unknown = JSON.parse(text);
					if (JSON.stringify(parsed) !== text) return reject();
					const checked = snapshotGoalSdkSourceInstall({ catalog: source.catalog, entryParentURL: source.entryParentURL,
						mode: "enforce", proof: parsed });
					if (checked.mode !== "enforce" || (source.mode === "enforce" && checked.proof.digest !== source.proof.digest)) return reject();
					proof = checked.proof; chunks.length = 0;
				}
				return proof;
			} catch { return reject(); }
		},
		requireComplete() { if (failed || !proof || bytes !== total) return reject(); return proof; },
		revoke() { failed = true; chunks.length = 0; },
	});
}

export function createGoalSdkRealm(
	input: GoalSdkRealmOptions,
	signal?: AbortSignal,
): GoalSdkRealm {
	// Callback identity is captured synchronously, separately from inert JSON.
	const d = sdkFields(input, [
		"sdkRoot",
		"apiKey",
		"request",
		"limits",
		"onFetch",
	], ["source"]);
	const callback = d.onFetch;
	if (
		typeof callback !== "function" ||
		types.isProxy(callback) ||
		!text(d.apiKey, 8192) ||
		!d.apiKey.trim() ||
		d.apiKey.trim() !== d.apiKey ||
		/[\r\n\0]/.test(d.apiKey) ||
		!text(d.sdkRoot, 4096) ||
		!isAbsolute(d.sdkRoot) ||
		normalize(d.sdkRoot) !== d.sdkRoot ||
		d.sdkRoot.endsWith("/")
	)
		invalid();
	const request = validateGoalSdkRequest(d.request),
		limits = validateGoalSdkLimits(d.limits);
	const apiKey = d.apiKey,
		sdkRoot = d.sdkRoot;
	const assets = captureGoalSdkRealmAssets();
	const sourceReceiver = d.source === undefined ? undefined : createGoalSdkSourceProofReceiver(d.source);
	const source = sourceReceiver?.source;
	if (source && source.entryParentURL !== assets.workerURL) invalid();
	let sourceProof: GoalSdkSourceProof | null = null, sourceFailure: string | null = null;
	let resolveResult!: (value: GoalSdkRealmResult) => void;
	const result = new Promise<GoalSdkRealmResult>((resolve) => {
		resolveResult = resolve;
	});
	let worker: Worker | null = null,
		port: MessagePort | null = null,
		bootstrapPort: MessagePort | null = null;
	let stopped = false,
		exited = false,
		terminationRequested = false;
	let outcome: GoalSdkRealmResult["outcome"] = "failed",
		reason = "worker-start-error";
	let message: GoalSdkJson | null = null,
		usageObserved = false,
		evidenceBytes = 0;
	const transcript: GoalSdkRealmResult["transcript"] = [];
	let exitResolve!: () => void;
	const exit = new Promise<void>((resolve) => {
		exitResolve = resolve;
	});
	let broker: ReturnType<typeof createGoalSdkParentBroker> | null = null;
	let deadline: ReturnType<typeof setTimeout> | undefined;
	const originalAbort = () =>
		finish("cancelled", "original-cancellation", signal?.reason);
	const snapshot = (): GoalSdkRealmResult => {
		const b = broker?.status() ?? {
			logicalFetches: 0,
			forwardedFetches: 0,
			responseBytes: 0,
			fetchPending: false,
			readPending: false,
			cancelPending: false,
			cleanupFailed: false,
			responseStatus: null,
			unresolved: false,
		};
		return {
			outcome,
			reason,
			thread: !worker ? "not-started" : exited ? "exited" : "unresolved",
			terminationRequested,
			broker: b,
			transcript,
			message,
			sourceProof,
			sourceFailure,
			bootstrapDigest: assets.digest,
			usage: {
				state: usageObserved ? "provider-observed" : "unknown",
				normalizedIsInvoiceProof: false,
			},
			requestedModel: {
				api: request.model.api,
				provider: request.model.provider,
				id: request.model.id,
			},
			unresolved: (!!worker && !exited) || b.unresolved,
		};
	};
	const finish = (
		next: GoalSdkRealmResult["outcome"],
		code: string,
		abortReason?: unknown,
	) => {
		if (stopped) return;
		stopped = true;
		sourceReceiver?.revoke();
		outcome = next;
		reason = code;
		if (deadline) clearTimeout(deadline);
		signal?.removeEventListener("abort", originalAbort);
		// Fence every queued callback BEFORE sending cancellation or retiring handles.
		broker?.stop(
			code === "original-cancellation"
				? abortReason
				: new Error("Goal SDK realm stopped"),
		);
		try {
			port?.postMessage(goalSdkJson({ type: "stop" }));
		} catch {
			/* A closed port is already fenced. */
		}
		try {
			port?.close();
			bootstrapPort?.close();
		} catch {
			/* No messages are forwarded after stopped. */
		}
		port = null;
		bootstrapPort = null;
		if (worker && !exited && !terminationRequested) {
			terminationRequested = true;
			try {
				void worker.terminate().catch(() => {
					/* Only exit event proves termination. */
				});
			} catch {
				/* No retry: exit deadline will report unresolved. */
			}
		}
		void (async () => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.all([
				!worker || exited
					? Promise.resolve()
					: Promise.race([
							exit,
							new Promise<void>((resolve) => {
								timer = setTimeout(resolve, limits.exitMs);
							}),
						]),
				broker?.drain() ?? Promise.resolve(),
			]);
			if (timer) clearTimeout(timer);
			if (worker && !exited) worker.unref(); // Still owned, explicitly unresolved, not exited.
			if (
				outcome === "completed" &&
				((worker && !exited) || broker?.status().unresolved)
			) {
				outcome = "failed";
				reason = "cleanup-unresolved";
			}
			resolveResult(snapshot()); // Unresolved thread/fetch/cancellation is NOT clean.
		})();
	};
	if (signal?.aborted) {
		originalAbort();
		return { result, bootstrapDigest: assets.digest, assertSourceCurrent: assets.assertCurrent, stop: () => {} };
	}
	try {
		const channel = new MessageChannel();
		port = channel.port1;
		bootstrapPort = channel.port2;
		broker = createGoalSdkParentBroker({
			port,
			model: request.model,
			limits,
			onFetch: (wire, abort) => { assets.assertCurrent(); return callback(wire, abort); },
			onFault: (code) => finish("failed", code),
		});
		deadline = setTimeout(() => finish("failed", "realm-timeout"), limits.wallMs);
		signal?.addEventListener("abort", originalAbort, { once: true });
		assets.assertCurrent();
		worker = new Worker(
			new URL(assets.workerURL),
			{
				env: {},
				execArgv: [],
				workerData: GOAL_SDK_REALM_PROTOCOL,
				stdout: true,
				stderr: true,
				stdin: false,
				resourceLimits: {
					maxOldGenerationSizeMb: 128,
					maxYoungGenerationSizeMb: 32,
					stackSizeMb: 4,
				},
			},
		);
		// Discard, never forward/log SDK diagnostics (including errors with secrets).
		worker.stdout?.resume();
		worker.stderr?.resume();
		worker.on("error", () => finish("failed", "worker-error"));
		worker.on("exit", () => {
			exited = true;
			exitResolve();
			if (!stopped) finish("failed", "worker-exit-without-result");
		});
		worker.on("messageerror", () => finish("failed", "worker-message-error"));
		port.on("messageerror", () => finish("failed", "port-message-error"));
		port.on("close", () => {
			if (!stopped) finish("failed", "port-closed-without-result");
		});
		port.on("message", (value: unknown) => {
			if (stopped) return;
			try {
				const frame = parseGoalSdkFrame(value);
				if (
					frame.type === "fetch" ||
					frame.type === "pull" ||
					frame.type === "cancel-response"
				)
					broker?.receive(frame);
				else if (frame.type === "evidence") {
					sdkFields(frame, ["type", "kind", "value", "usageObserved"]);
					if (
						(frame.kind !== "sdk" && frame.kind !== "provider") ||
						typeof frame.usageObserved !== "boolean"
					)
						invalid();
					usageObserved ||= frame.usageObserved;
					const size = Buffer.byteLength(
						goalSdkJson(frame.value, limits.eventBytes),
					);
					evidenceBytes += size;
					if (
						evidenceBytes > limits.evidenceBytes ||
						transcript.length >= limits.events
					)
						invalid();
					transcript.push({ kind: frame.kind, value: frame.value as GoalSdkJson });
				} else if (frame.type === "source-proof") {
					if (!sourceReceiver) invalid();
					sourceProof = sourceReceiver.receive(frame);
				} else if (frame.type === "done") {
					sdkFields(frame, ["type", "outcome", "message", "usageObserved"]);
					if (sourceReceiver) sourceProof = sourceReceiver.requireComplete();
					if (
						(frame.outcome !== "completed" && frame.outcome !== "sdk-error") ||
						typeof frame.usageObserved !== "boolean"
					)
						invalid();
					if (
						frame.message !== null &&
						(!frame.message ||
							typeof frame.message !== "object" ||
							Array.isArray(frame.message))
					)
						invalid();
					goalSdkJson(frame.message, limits.eventBytes);
					message = frame.message as GoalSdkJson;
					usageObserved ||= frame.usageObserved;
					finish(
						frame.outcome === "completed" ? "completed" : "failed",
						frame.outcome === "completed" ? "sdk-completed" : "sdk-error",
					);
				} else if (frame.type === "fault") {
					sdkFields(frame, ["type", "code"], ["sourceFailure"]);
					if (frame.sourceFailure !== undefined) {
						if (!source || typeof frame.sourceFailure !== "string" || !/^GOAL_SDK_SOURCE_[A-Z_]{1,100}$/.test(frame.sourceFailure)) invalid();
						sourceFailure = frame.sourceFailure;
					}
					// Codes are not echoed from worker data or SDK error strings.
					const codes = [
						"sdk-source-mismatch",
						"sdk-error",
						"worker-protocol",
						"worker-timeout",
						"second-logical-fetch",
						"fetch-aborted",
						"request-invalid",
						"evidence-limit",
						"broker-timeout",
					];
					finish(
						"failed",
						typeof frame.code === "string" && codes.includes(frame.code)
							? frame.code
							: "worker-protocol",
					);
				} else invalid();
			} catch {
				finish("failed", "worker-frame-invalid");
			}
		});
		// Only this original Worker gets this original private port and in-memory
		// key. No file, command line, env, restored JSON or public channel holds it.
		worker.postMessage(
			{
				schema: GOAL_SDK_REALM_PROTOCOL,
				port: channel.port2,
				sdkRoot,
				apiKey,
				request: goalSdkJson(request, 256 * 1024),
				limits: goalSdkJson(limits),
				...(source ? { source } : {}),
			},
			[channel.port2],
		);
		bootstrapPort = null; // Transfer succeeded; only the original Worker owns the far end.
	} catch {
		finish("failed", "worker-start-error");
	}
	return { result, bootstrapDigest: assets.digest, assertSourceCurrent: assets.assertCurrent, stop: () => finish("cancelled", "host-stop") };
}
