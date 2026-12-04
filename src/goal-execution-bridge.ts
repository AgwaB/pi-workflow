import { types } from "node:util";
import {
	GOAL_MAX_BYTES,
	GOAL_MAX_EVENTS,
	goalJson,
	parseGoalJsonTextWithCanonical,
} from "./goal-json.js";

export const GOAL_EXECUTION_BRIDGE_SCHEMA = "goal-execution-bridge-v1";
export type GoalExecutionBridgeData =
	| null
	| boolean
	| number
	| string
	| readonly GoalExecutionBridgeData[]
	| { readonly [key: string]: GoalExecutionBridgeData };
export interface GoalExecutionBridgeFrame {
	readonly schema: typeof GOAL_EXECUTION_BRIDGE_SCHEMA;
	/** Starts at 1, increases by exactly 1, including final. Never an authority token. */
	readonly sequence: number;
	readonly kind: "request" | "final";
	readonly payload: GoalExecutionBridgeData;
}
export interface GoalExecutionBridgeResponse {
	readonly outcome: "known" | "refused" | "unknown";
	readonly payload: GoalExecutionBridgeData;
}
export interface GoalExecutionBridgeReply extends GoalExecutionBridgeResponse {
	readonly schema: typeof GOAL_EXECUTION_BRIDGE_SCHEMA;
	readonly sequence: number;
	readonly kind: "reply";
}
export interface GoalExecutionBridgeLimits {
	/** Whole UTF-8 line INCLUDING LF, in either direction; no truncation/chunking. */
	readonly frameBytes: number;
	/** Canonical strict Goal JSON bytes of payload, in either direction. */
	readonly payloadBytes: number;
	readonly inputBytes: number;
	readonly replyBytes: number;
	/** Includes final. Also bounded by the existing Goal event limit. */
	readonly frames: number;
	/** Payload depth, primitive root = 0; strict Goal envelope limits still apply. */
	readonly depth: number;
	readonly sequence: number;
	readonly wallMs: number;
	/** Includes handler AND backpressured reply delivery. */
	readonly operationMs: number;
}
/** Trusted ORIGINAL host callbacks only. A frame is inert data, not a peer,
 * permission, admission, credential selector, or model-send capability. The host
 * must independently bind schedule/profile/inputs/limits and root request tokens.
 * Callbacks must honor cancellation; uncooperative operations stay UNKNOWN.
 * Promises must be native (Node context symbol data is allowed), not thenables.
 * SDK/provider loops, pause/resume and approval lifetimes are NOT implemented;
 * hosts must fit the finite operation/job deadlines, never extend them via frames.
 */
/** Host-only restriction, never serialized into a frame/reply or an authority
 * token. Exact monotonic min(wall, operation) deadline, including reply delivery.
 * Captured before callback scheduling; delayed work/turns cannot renew it. */
export interface GoalExecutionBridgeOperationContext {
	readonly deadline: number;
}
export interface GoalExecutionBridgeOptions {
	readonly limits: GoalExecutionBridgeLimits;
	readonly onRequest: (
		frame: GoalExecutionBridgeFrame,
		signal: AbortSignal,
		operation: Readonly<GoalExecutionBridgeOperationContext>,
	) => GoalExecutionBridgeResponse | Promise<GoalExecutionBridgeResponse>;
}
/** Trusted non-TTY pipe implementation. write resolves only after write callback
 * AND backpressure drain. close must synchronously fence queued writes; failed
 * close must discard them, not flush them. No actor-supplied functions here.
 */
export interface GoalExecutionBridgeWritePort {
	readonly write: (line: string, signal: AbortSignal) => Promise<void>;
	readonly close: (disposition: "final" | "failed") => void;
}
export interface GoalExecutionBridgeEvidence {
	readonly phase:
		| "open"
		| "handling"
		| "writing"
		| "final"
		| "completed"
		| "failed";
	readonly limits: GoalExecutionBridgeLimits;
	readonly reason: string | null;
	readonly frames: number;
	readonly inputBytes: number;
	readonly replyBytes: number;
	readonly finalPayload: GoalExecutionBridgeData | null;
	/** UNKNOWN means no safe replay, refund or known-success inference. A known
	 * handler result is not promoted to a delivered reply until write settles. */
	readonly operations: readonly Readonly<{
		sequence: number;
		outcome: "known" | "refused" | "unknown";
		replyWritten: boolean;
	}>[];
	readonly unresolved: boolean;
}
export interface GoalExecutionBridge {
	connect(port: GoalExecutionBridgeWritePort): void;
	/** Strict sequential protocol: no pipelining, even during a reply write. */
	receive(chunk: Buffer): boolean;
	/** EOF must follow final, with no pending handler/write or partial line. */
	end(): void;
	abort(reason?: string): void;
	status(): GoalExecutionBridgeEvidence;
	/** Bounded join of bridge-owned work. Does not claim an uncooperative original
	 * operation was terminated; unresolved evidence remains explicit. */
	drain(): Promise<GoalExecutionBridgeEvidence>;
}

function fields(
	value: unknown,
	keys: readonly string[],
): Record<string, unknown> {
	if (
		!value ||
		typeof value !== "object" ||
		types.isProxy(value) ||
		(Object.getPrototypeOf(value) !== Object.prototype &&
			Object.getPrototypeOf(value) !== null)
	)
		throw new Error("Bridge plain fields required");
	const descriptors = Object.getOwnPropertyDescriptors(value);
	if (
		Reflect.ownKeys(descriptors).length !== keys.length ||
		keys.some(
			(key) =>
				!Object.hasOwn(descriptors, key) ||
				!descriptors[key].enumerable ||
				!("value" in descriptors[key]),
		)
	)
		throw new Error("Bridge unknown/missing/accessor fields");
	return value as Record<string, unknown>;
}
function bounded(value: unknown, maximum: number): value is number {
	return (
		Number.isSafeInteger(value) &&
		(value as number) >= 1 &&
		(value as number) <= maximum
	);
}
/** Snapshot trusted function identities before any async work; no getters/proxies. */
export function snapshotGoalExecutionBridgeOptions(
	input: GoalExecutionBridgeOptions,
): GoalExecutionBridgeOptions {
	const data = fields(input, ["limits", "onRequest"]);
	const l = fields(data.limits, [
		"frameBytes",
		"payloadBytes",
		"inputBytes",
		"replyBytes",
		"frames",
		"depth",
		"sequence",
		"wallMs",
		"operationMs",
	]);
	if (
		!bounded(l.frameBytes, GOAL_MAX_BYTES) ||
		!bounded(l.payloadBytes, GOAL_MAX_BYTES) ||
		!bounded(l.inputBytes, 64 * 1024 * 1024) ||
		!bounded(l.replyBytes, 64 * 1024 * 1024) ||
		!bounded(l.frames, GOAL_MAX_EVENTS) ||
		!bounded(l.depth, 24) ||
		!bounded(l.sequence, Number.MAX_SAFE_INTEGER) ||
		!bounded(l.wallMs, 3_600_000) ||
		!bounded(l.operationMs, 30_000) ||
		typeof data.onRequest !== "function" ||
		types.isProxy(data.onRequest)
	)
		throw new Error("Finite host-selected bridge limits/callback required");
	return Object.freeze({
		// SAFETY: every exact limit field above was validated as a bounded integer.
		limits: Object.freeze({ ...l }) as unknown as GoalExecutionBridgeLimits,
		onRequest: data.onRequest as GoalExecutionBridgeOptions["onRequest"],
	});
}
function payload(value: unknown, limits: GoalExecutionBridgeLimits): void {
	if (Buffer.byteLength(goalJson(value)) > limits.payloadBytes)
		throw new Error("Bridge payload bytes exceeded");
	const visit = (data: unknown, depth: number): void => {
		if (depth > limits.depth) throw new Error("Bridge payload depth exceeded");
		if (data && typeof data === "object")
			for (const child of Object.values(data)) visit(child, depth + 1);
	};
	visit(value, 0);
}

/** Bounded sequential data transport, deliberately unrelated to approval APIs.
 * Actor stdout is exclusively UTF-8 JSON lines; diagnostics belong on stderr.
 * Final has no reply, closes stdin, and requires EOF before completion.
 */
export function createGoalExecutionBridge(
	input: GoalExecutionBridgeOptions,
	signal?: AbortSignal,
): GoalExecutionBridge {
	const options = snapshotGoalExecutionBridgeOptions(input),
		limits = options.limits;
	const onRequest = options.onRequest;
	const deadline = performance.now() + limits.wallMs;
	let operationDeadline = Infinity;
	const life = new AbortController();
	let phase: GoalExecutionBridgeEvidence["phase"] = "open",
		reason: string | null = null;
	let buffer = Buffer.alloc(0),
		inputBytes = 0,
		replyBytes = 0,
		frames = 0;
	let finalPayload: GoalExecutionBridgeData | null = null;
	let port: GoalExecutionBridgeWritePort | undefined,
		portClosed = false;
	let active = false,
		unresolved = false,
		handling = false;
	const operations: {
		sequence: number;
		outcome: "known" | "refused" | "unknown";
		replyWritten: boolean;
	}[] = [];
	let settle!: () => void;
	const done = new Promise<void>((resolve) => {
		settle = resolve;
	});
	const terminal = () => phase === "failed" || phase === "completed";
	const status = (): GoalExecutionBridgeEvidence =>
		Object.freeze({
			phase,
			limits,
			reason,
			frames,
			inputBytes,
			replyBytes,
			finalPayload,
			operations: Object.freeze(
				operations.map((operation) => Object.freeze({ ...operation })),
			),
			unresolved,
		});
	const closePort = (disposition: "final" | "failed") => {
		if (!port || portClosed) return;
		portClosed = true;
		port.close(disposition);
	};
	const retire = () => {
		clearTimeout(timer);
		signal?.removeEventListener("abort", stopped);
		if (!active) settle();
	};
	const fail = (message: string) => {
		if (terminal()) return;
		reason = message;
		phase = "failed";
		unresolved ||= active;
		const operation = operations.at(-1);
		if (active && operation && !operation.replyWritten)
			operation.outcome = "unknown";
		buffer = Buffer.alloc(0);
		life.abort();
		try {
			closePort("failed");
		} catch {
			/* Already failed; never retry a close. */
		}
		retire();
	};
	const stopped = () => fail("Bridge cancelled; pending outcomes UNKNOWN");
	const timer = setTimeout(
		() => fail("Bridge wall deadline expired"),
		limits.wallMs,
	);
	signal?.addEventListener("abort", stopped, { once: true });
	if (signal?.aborted) stopped();

	const live = () => {
		if (signal?.aborted) stopped();
		if (performance.now() >= deadline) fail("Bridge wall deadline expired");
		if (active && performance.now() >= operationDeadline)
			fail("Bridge operation deadline expired; outcome UNKNOWN");
		life.signal.throwIfAborted();
		if (terminal()) throw new Error("Bridge retired");
	};
	// The abort race joins our continuation, not an arbitrary uncooperative host
	// operation. Its eventual rejection is observed, with no late write/dispatch.
	const wait = async <T>(run: () => T | Promise<T>): Promise<T> => {
		live();
		let rejectStopped!: (error: Error) => void;
		const cancelled = new Promise<never>((_, reject) => {
			rejectStopped = reject;
		});
		const abort = () => rejectStopped(new Error("Bridge operation fenced"));
		life.signal.addEventListener("abort", abort, { once: true });
		try {
			return await Promise.race([
				Promise.resolve().then(() => {
					live();
					return run();
				}),
				cancelled,
			]);
		} finally {
			life.signal.removeEventListener("abort", abort);
		}
	};
	const responseCopy = (value: unknown) => {
		// Validate BEFORE promise assimilation can read an actor-like `then` getter.
		const data = parseGoalJsonTextWithCanonical(goalJson(value)).value;
		return fields(data, ["outcome", "payload"]);
	};
	const nativePromise = (value: unknown): value is Promise<unknown> => {
		if (types.isProxy(value)) throw new Error("Bridge proxy result refused");
		if (!types.isPromise(value)) return false;
		// Node async context may add inert symbol data to an otherwise native promise.
		const prototype = Object.getPrototypeOf(value);
		const descriptors = Object.getOwnPropertyDescriptors(value);
		if (
			prototype !== Promise.prototype ||
			Reflect.ownKeys(descriptors).some(
				(key) => typeof key === "string" || !("value" in Object.getOwnPropertyDescriptor(value, key)!),
			)
		) {
			// Refusal must still observe an ordinary rejected promise. Intrinsic
			// then bypasses an own `then` getter; never assimilate an untrusted
			// constructor/prototype. Those remain outside the trusted port contract.
			if (prototype === Promise.prototype && !Object.hasOwn(descriptors, "constructor"))
				void Promise.prototype.then.call(value, undefined, () => undefined);
			throw new Error("Bridge native unmodified promise required");
		}
		return true;
	};
	const operate = async (frame: GoalExecutionBridgeFrame) => {
		const operation = {
			sequence: frame.sequence,
			outcome: "unknown" as GoalExecutionBridgeResponse["outcome"],
			replyWritten: false,
		};
		operations.push(operation);
		operationDeadline = performance.now() + limits.operationMs;
		const context: Readonly<GoalExecutionBridgeOperationContext> = Object.freeze({
			deadline: Math.min(deadline, operationDeadline),
		});
		const cap = setTimeout(
			() => fail("Bridge operation deadline expired; outcome UNKNOWN"),
			limits.operationMs,
		);
		try {
			handling = true;
			const result = await wait<Record<string, unknown>>(() => {
				const returned = onRequest(frame, life.signal, context);
				if (nativePromise(returned)) {
					// SAFETY: intrinsic then on a native promise; the callback only returns exact frozen fields.
					return Promise.prototype.then.call(returned, (value: unknown) => {
						live();
						return responseCopy(value);
					}) as Promise<Record<string, unknown>>;
				}
				live();
				return responseCopy(returned);
			});
			handling = false;
			if (terminal() || life.signal.aborted) return;
			live();
			if (!["known", "refused", "unknown"].includes(result.outcome as string))
				throw new Error("Bridge invalid host outcome");
			payload(result.payload, limits);
			const line =
				goalJson({
					schema: GOAL_EXECUTION_BRIDGE_SCHEMA,
					sequence: frame.sequence,
					kind: "reply",
					outcome: result.outcome,
					payload: result.payload,
				}) + "\n";
			const bytes = Buffer.byteLength(line);
			if (bytes > limits.frameBytes || replyBytes + bytes > limits.replyBytes)
				throw new Error("Bridge reply bytes exceeded; no truncation");
			phase = "writing";
			await wait(() => {
				const writing = port!.write(line, life.signal);
				if (!nativePromise(writing))
					throw new Error("Bridge pipe must return a native promise");
				return writing;
			});
			if (terminal() || life.signal.aborted) return;
			live();
			replyBytes += bytes;
			operation.replyWritten = true;
			operation.outcome = result.outcome as GoalExecutionBridgeResponse["outcome"];
			if (operation.outcome === "unknown") {
				unresolved = true;
				fail("Original host reported UNKNOWN; no replay");
			} else phase = "open";
		} catch {
			fail("Bridge handler/reply failed; outcome UNKNOWN");
		} finally {
			clearTimeout(cap);
			// A callback still running after fencing cannot be proved cancelled.
			unresolved ||= handling;
			active = false;
			if (terminal()) settle();
		}
	};
	return Object.freeze({
		connect(inputPort: GoalExecutionBridgeWritePort) {
			if (terminal() || port) {
				fail("Bridge port reused/retired");
				throw new Error("Bridge port reused/retired");
			}
			let data: Record<string, unknown>;
			try {
				data = fields(inputPort, ["write", "close"]);
			} catch {
				fail("Bridge trusted pipe fields required");
				throw new Error("Bridge trusted pipe fields required");
			}
			if (
				typeof data.write !== "function" ||
				types.isProxy(data.write) ||
				typeof data.close !== "function" ||
				types.isProxy(data.close)
			) {
				fail("Bridge trusted pipe callbacks required");
				throw new Error("Bridge trusted pipe callbacks required");
			}
			port = Object.freeze({
				write: data.write,
				close: data.close,
			}) as GoalExecutionBridgeWritePort;
		},
		receive(chunk: Buffer) {
			if (terminal()) return false;
			try {
				live();
			} catch {
				return false;
			}
			if (types.isProxy(chunk) || !Buffer.isBuffer(chunk)) {
				fail("Bridge bytes required");
				return false;
			}
			if (!chunk.length) return true;
			if (!port || phase !== "open" || active) {
				fail("Bridge unsolicited/reentrant/trailing frame");
				return false;
			}
			inputBytes += chunk.length;
			if (
				inputBytes > limits.inputBytes ||
				buffer.length + chunk.length > limits.frameBytes
			) {
				fail("Bridge input/frame bytes exceeded");
				return false;
			}
			buffer = Buffer.concat([buffer, chunk]);
			const newline = buffer.indexOf(10);
			if (newline < 0) return true;
			if (newline !== buffer.length - 1) {
				fail("Bridge pipelined/trailing bytes");
				return false;
			}
			try {
				const text = new TextDecoder("utf-8", {
					fatal: true,
					ignoreBOM: true,
				}).decode(buffer.subarray(0, -1));
				const data = fields(parseGoalJsonTextWithCanonical(text).value, [
					"schema",
					"sequence",
					"kind",
					"payload",
				]);
				if (
					data.schema !== GOAL_EXECUTION_BRIDGE_SCHEMA ||
					!bounded(data.sequence, limits.sequence) ||
					data.sequence !== frames + 1 ||
					frames >= limits.frames ||
					(data.kind !== "request" && data.kind !== "final")
				)
					throw new Error("Bridge schema/kind/sequence/frame bound refused");
				payload(data.payload, limits);
				buffer = Buffer.alloc(0);
				frames++;
				// SAFETY: exact envelope fields and bounded strict, deeply frozen Goal data.
				const frame = data as unknown as GoalExecutionBridgeFrame;
				if (frame.kind === "final") {
					finalPayload = frame.payload;
					phase = "final";
					closePort("final");
				} else {
					phase = "handling";
					active = true;
					// Every continuation is joined by drain; operate catches all failures.
					void operate(frame);
				}
				return true;
			} catch {
				fail("Bridge malformed/unsupported/bounded frame refused");
				return false;
			}
		},
		end() {
			if (terminal()) return;
			try {
				live();
			} catch {
				return;
			}
			if (phase !== "final" || active || buffer.length) {
				fail("Bridge EOF before final or with unresolved/partial frame");
				return;
			}
			phase = "completed";
			life.abort();
			retire();
		},
		abort: (message = "Bridge transport closed; outcome UNKNOWN") =>
			fail(message),
		status,
		async drain() {
			await done;
			return status();
		},
	});
}
