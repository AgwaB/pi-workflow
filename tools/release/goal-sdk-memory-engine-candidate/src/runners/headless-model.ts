import { once } from "node:events";
import { verifyHeadlessBootstrapV1, type HeadlessBootstrapV1 } from "../headless-bootstrap.ts";
import { buildPiArgv, memoryBootstrapSessionMetadata, memoryBootstrapEnvironment } from "./headless-argv.ts";
export { buildPiArgv, toolResultBudgetExtensionPath } from "./headless-argv.ts";
import { createReadStream, createWriteStream } from "node:fs";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentDefinition } from "../agents.ts";
import {
	createAttemptArtifactStore,
	type ArtifactRef,
	type ProcessMetadata,
	type ResultEnvelope,
	type ResultMetadata,
	type ToolResultBudgetMetadata,
} from "../artifacts/index.ts";
import type {
	ResultTmuxMetadata,
	ResultWorkspace,
} from "../artifacts/result.ts";
import {
	captureProcessIdentity,
	inspectProcessGroup,
	ProcessOwnershipError,
} from "../process-identity.ts";
import { processGateEnvironment } from "../shell-environment.ts";
import type {
	AgentScope,
	FailureKind,
	SandboxInput,
	Status,
	ThinkingLevel,
	ToolResultBudgetInput,
} from "../core/constants.ts";
import { abortFailureKind, sandboxAllowedDomains } from "../core/constants.ts";
import { SandboxUnavailableError, withSandboxedArgv } from "../sandbox/srt.ts";
import {
	flushToolCallTelemetry,
	ToolCallTelemetryCollector,
} from "./tool-call-telemetry.ts";
import {
	CONTEXT_RECOVERY_EVICT_FRACTION,
	normalizeToolResultBudget,
	TOOL_RESULT_BUDGET_ENV,
	TOOL_RESULT_BUDGET_STATE_FILENAME,
	type NormalizedToolResultBudget,
	type ToolResultBudgetState,
} from "./tool-result-budget.ts";

export interface RunHeadlessModelOptions {
	agent: string;
	task: string;
	roleContext?: string;
	agentScope?: AgentScope;
	confirmProjectAgents?: boolean;
	cwd?: string;
	artifactCwd?: string;
	runId?: string;
	attemptId?: string;
	runsDir?: string;
	correlationId?: string;
	parentSessionId?: string;
	sessionId?: string;
	timeoutMs?: number;
	signal?: AbortSignal;
	piCommand?: string;
	headlessBootstrap?: HeadlessBootstrapV1;
	sandbox?: SandboxInput | false | null;
	workspace?: Partial<ResultWorkspace>;
	model?: string;
	thinking?: ThinkingLevel;
	tools?: string[];
	systemPrompt?: string;
	skills?: string[];
	extensions?: string[];
	noExtensions?: boolean;
	agentDefinition?: AgentDefinition;
	captureToolCalls?: boolean;
	/**
	 * Opt-in transcript hygiene: cumulative character budget for retained
	 * child tool results, enforced by a child extension before every model
	 * call. Default off; invalid values are ignored with a recorded warning.
	 */
	toolResultBudget?: ToolResultBudgetInput;
	onProcessStart?: (process: ProcessMetadata) => void | Promise<void>;
	onTmuxStart?: (tmux: ResultTmuxMetadata) => void | Promise<void>;
	/** Explicit run-scoped environment additions/removals for the child process. */
	childEnv?: NodeJS.ProcessEnv;
}

export interface ProcessOutcome {
	status: Status;
	failureKind: FailureKind | null;
	exitCode: number | null;
	signal: string | null;
}

interface ProcessResult {
	outcome: ProcessOutcome;
	stderrRef: ArtifactRef;
	toolCallArtifactRefs: ArtifactRef[];
	parsed: PiJsonParseResult;
	stderrText: string;
	stderrContextLengthExceeded: boolean;
}

export interface PiJsonParseResult {
	finalAssistantText: string;
	/** Recovery only: never used to decide whether execution succeeded. */
	lastAssistantText?: string;
	errors: string[];
	parseErrors: string[];
	metadata: Partial<ResultMetadata>;
	usageAccumulation?: PiUsageAccumulation;
}

export interface PiUsageAccumulationSlot {
	count: number;
	total: unknown;
}

export interface PiUsageAccumulation {
	messageEnd: PiUsageAccumulationSlot;
	turnEnd: PiUsageAccumulationSlot;
}

export interface ContextLengthResolution {
	rawContextLengthExceeded: boolean;
	contextLengthExceeded: boolean;
	contextOverflowRecovered: boolean;
	recoveredStreamErrors: string[];
}

const CONTEXT_LENGTH_ERROR_PATTERN =
	/\bcontext[_ -]?length[_ -]?exceeded\b|\bcontext[_ -]?window[_ -]?(?:exceeded|overflow|exhausted)\b|\b(?:maximum|max)[_ -]?context[_ -]?length\b|\btoo many tokens\b|\b(?:prompt|input|request)[^\n]{0,80}\btoo large\b|\bcontext_length_exceeded\b/i;

export function detectContextLengthExceeded(signals: {
	stderrText?: string;
	errors?: readonly string[];
}): boolean {
	const text = [signals.stderrText, ...(signals.errors ?? [])]
		.filter(
			(entry): entry is string => typeof entry === "string" && entry.length > 0,
		)
		.join("\n");
	return CONTEXT_LENGTH_ERROR_PATTERN.test(text);
}

export function resolveContextLengthState(
	parsed: PiJsonParseResult,
	rawContextLengthExceeded: boolean,
): ContextLengthResolution {
	const contextOverflowRecovered =
		rawContextLengthExceeded && finalAssistantSucceeded(parsed);
	return {
		rawContextLengthExceeded,
		contextLengthExceeded: rawContextLengthExceeded && !contextOverflowRecovered,
		contextOverflowRecovered,
		recoveredStreamErrors: contextOverflowRecovered
			? parsed.errors.filter((error) =>
					detectContextLengthExceeded({ errors: [error] }),
				)
			: [],
	};
}

function finalAssistantSucceeded(parsed: PiJsonParseResult): boolean {
	return (
		parsed.finalAssistantText.length > 0 && parsed.metadata.stopReason !== "error"
	);
}

function normalizeTimeoutMs(timeoutMs: number | undefined): number | undefined {
	if (timeoutMs === undefined) return undefined;
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		throw new Error("timeoutMs must be a positive finite number when provided.");
	}
	return timeoutMs;
}

type SessionManagerModule = {
	SessionManager?: {
		list?: (cwd: string) => Promise<Array<{ id: string }>>;
	};
};

export async function resultSessionMetadata(
	cwd: string,
	sessionId: string | undefined,
): Promise<Partial<ResultMetadata>> {
	if (sessionId === undefined) {
		return { session: { requested: false, disposition: "ephemeral" } };
	}

	try {
		const sessionCwd = await realpath(cwd).catch(() => cwd);
		const mod = (await import(
			"@earendil-works/pi-coding-agent"
		)) as SessionManagerModule;
		if (typeof mod.SessionManager?.list !== "function") {
			return {
				sessionId,
				session: {
					id: sessionId,
					requested: true,
					disposition: "unavailable",
					reason: "resume_unsupported",
				},
			};
		}
		const sessions = await mod.SessionManager.list(sessionCwd);
		return {
			sessionId,
			session: {
				id: sessionId,
				requested: true,
				disposition: sessions.some((session) => session.id === sessionId)
					? "resumed"
					: "created",
			},
		};
	} catch {
		return {
			sessionId,
			session: {
				id: sessionId,
				requested: true,
				disposition: "unavailable",
				reason: "session_store_error",
			},
		};
	}
}

function toBuffer(chunk: Buffer | string): Buffer {
	return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
}

function textFromContent(content: unknown): string {
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => {
			if (
				typeof part === "object" &&
				part !== null &&
				"type" in part &&
				"text" in part
			) {
				const record = part as { type?: unknown; text?: unknown };
				if (record.type === "text" && typeof record.text === "string")
					return record.text;
			}
			return "";
		})
		.join("");
}

function errorText(value: unknown): string | undefined {
	if (typeof value === "string" && value.length > 0) return value;
	if (typeof value === "object" && value !== null) {
		const record = value as Record<string, unknown>;
		if (typeof record.message === "string" && record.message.length > 0)
			return record.message;
		if (typeof record.error === "string" && record.error.length > 0)
			return record.error;
	}
	return undefined;
}

/**
 * Deep-sums numeric usage fields so multi-turn runs report whole-run totals.
 * Pi reports per-request usage on each assistant message; keeping only the
 * last one drops every earlier turn's tokens and cost.
 */
export function sumUsageValues(total: unknown, next: unknown): unknown {
	if (typeof next === "number") {
		if (!Number.isFinite(next)) return total;
		return typeof total === "number" ? total + next : next;
	}
	if (typeof next === "object" && next !== null && !Array.isArray(next)) {
		const base: Record<string, unknown> =
			typeof total === "object" && total !== null && !Array.isArray(total)
				? { ...(total as Record<string, unknown>) }
				: {};
		for (const [key, value] of Object.entries(next)) {
			const merged = sumUsageValues(base[key], value);
			if (merged !== undefined) base[key] = merged;
		}
		return base;
	}
	return next ?? total;
}

function accumulateAssistantUsage(
	parsed: PiJsonParseResult,
	eventType: "message_end" | "turn_end",
	usage: unknown,
): void {
	const accumulation = (parsed.usageAccumulation ??= {
		messageEnd: { count: 0, total: undefined },
		turnEnd: { count: 0, total: undefined },
	});
	const slot =
		eventType === "message_end" ? accumulation.messageEnd : accumulation.turnEnd;
	slot.count += 1;
	slot.total = sumUsageValues(slot.total, usage);
	// Pi emits both message_end and turn_end for the same assistant message, so
	// summing across both streams would double-count. message_end fires once per
	// assistant request and is authoritative; turn_end totals only back up runs
	// whose stream never surfaced a usable message_end.
	parsed.metadata.usage =
		accumulation.messageEnd.count > 0
			? accumulation.messageEnd.total
			: accumulation.turnEnd.total;
}

const PARSED_EVENT_PATTERN =
	/"type"\s*:\s*"(?:message_end|turn_end|agent_end|error)"/;
const TOOL_CALL_EVENT_PATTERN =
	/"type"\s*:\s*"(?:tool_execution_start|tool_execution_end)"/;
const MAX_PARSE_ERRORS = 20;
const MAX_METADATA_ERRORS = 20;
const MAX_JSON_LINE_CHARS = 64 * 1024 * 1024;
const STDERR_TEXT_LIMIT = 256 * 1024;
const PROCESS_OWNERSHIP_TIMEOUT_MS = 10_000;
const PROCESS_OWNERSHIP_KILL_GRACE_MS = 500;

function emptyParseResult(): PiJsonParseResult {
	return { finalAssistantText: "", errors: [], parseErrors: [], metadata: {} };
}

function pushParseError(parsed: PiJsonParseResult, message: string): void {
	if (parsed.parseErrors.length < MAX_PARSE_ERRORS)
		parsed.parseErrors.push(message);
}

function parsePiJsonLine(
	line: string,
	lineNumber: number,
	parsed: PiJsonParseResult,
	onEvent?: (event: unknown) => void,
): void {
	if (line.trim().length === 0) return;
	if (
		!PARSED_EVENT_PATTERN.test(line) &&
		(onEvent === undefined || !TOOL_CALL_EVENT_PATTERN.test(line))
	)
		return;
	if (line.length > MAX_JSON_LINE_CHARS) {
		pushParseError(
			parsed,
			`line ${lineNumber}: JSON event too large to parse (${line.length} chars)`,
		);
		return;
	}

	let event: unknown;
	try {
		event = JSON.parse(line);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		pushParseError(parsed, `line ${lineNumber}: ${message}`);
		return;
	}

	onEvent?.(event);

	if (typeof event !== "object" || event === null) return;
	const record = event as Record<string, unknown>;
	const type = record.type;

	if (type === "message_end" || type === "turn_end") {
		const message = record.message;
		if (
			typeof message === "object" &&
			message !== null &&
			(message as Record<string, unknown>).role === "assistant"
		) {
			const assistant = message as Record<string, unknown>;
			parsed.finalAssistantText = textFromContent(assistant.content);
			if (parsed.finalAssistantText.trim().length > 0)
				parsed.lastAssistantText = parsed.finalAssistantText;
			if (typeof assistant.provider === "string")
				parsed.metadata.provider = assistant.provider;
			if (typeof assistant.model === "string")
				parsed.metadata.model = assistant.model;
			if (assistant.usage !== undefined)
				accumulateAssistantUsage(
					parsed,
					type as "message_end" | "turn_end",
					assistant.usage,
				);
			if (typeof assistant.stopReason === "string")
				parsed.metadata.stopReason = assistant.stopReason;
			if (assistant.stopReason === "error") {
				const text =
					errorText(assistant.errorMessage) ??
					errorText(assistant.error) ??
					"assistant stopped with an error";
				parsed.errors.push(text);
			}
		}
	} else if (type === "agent_end") {
		const messages = record.messages;
		if (Array.isArray(messages)) {
			for (const message of messages) {
				if (
					typeof message === "object" &&
					message !== null &&
					(message as Record<string, unknown>).role === "assistant"
				) {
					const text = textFromContent((message as Record<string, unknown>).content);
					if (text.length > 0) {
						parsed.finalAssistantText = text;
						if (text.trim().length > 0) parsed.lastAssistantText = text;
					}
				}
			}
		}
	}

	if (type === "error") {
		const text =
			errorText(record.error) ?? errorText(record.message) ?? errorText(record);
		if (text) parsed.errors.push(text);
	}
}

class PiJsonStreamParser {
	readonly parsed = emptyParseResult();
	private buffered = "";
	private lineNumber = 0;
	private discardingOversizedLine = false;
	private readonly onEvent?: (event: unknown) => void;

	constructor(onEvent?: (event: unknown) => void) {
		this.onEvent = onEvent;
	}

	push(chunk: Buffer | string): void {
		let text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
		while (text.length > 0) {
			if (this.discardingOversizedLine) {
				const newline = text.indexOf("\n");
				if (newline < 0) return;
				this.discardingOversizedLine = false;
				this.buffered = "";
				text = text.slice(newline + 1);
				continue;
			}

			const newline = text.indexOf("\n");
			const segment = newline < 0 ? text : text.slice(0, newline + 1);
			this.buffered += segment;
			text = newline < 0 ? "" : text.slice(newline + 1);

			if (this.buffered.length > MAX_JSON_LINE_CHARS) {
				this.lineNumber += 1;
				pushParseError(
					this.parsed,
					`line ${this.lineNumber}: JSON event too large to parse`,
				);
				this.buffered = "";
				this.discardingOversizedLine = newline < 0;
				continue;
			}

			if (newline >= 0) this.flushLine();
		}
	}

	finish(): PiJsonParseResult {
		if (!this.discardingOversizedLine && this.buffered.length > 0)
			this.flushLine();
		return this.parsed;
	}

	private flushLine(): void {
		this.lineNumber += 1;
		const line = this.buffered.endsWith("\n")
			? this.buffered.slice(0, -1).replace(/\r$/, "")
			: this.buffered;
		this.buffered = "";
		parsePiJsonLine(line, this.lineNumber, this.parsed, this.onEvent);
	}
}

export function parsePiJsonLines(stdout: string): PiJsonParseResult {
	const parser = new PiJsonStreamParser();
	parser.push(stdout);
	return parser.finish();
}

export async function parsePiJsonFile(
	path: string,
): Promise<PiJsonParseResult> {
	const parser = new PiJsonStreamParser();
	const stream = createReadStream(path, { encoding: "utf8" });
	for await (const chunk of stream) parser.push(chunk);
	return parser.finish();
}

export function resolvePiJsonOutcome(
	processOutcome: ProcessOutcome,
	parsed: PiJsonParseResult,
	contextLengthExceeded: boolean,
): ProcessOutcome {
	if (processOutcome.status !== "completed") return processOutcome;
	if (parsed.parseErrors.length > 0 && parsed.finalAssistantText.length === 0) {
		return { ...processOutcome, status: "failed", failureKind: "parse" };
	}
	if (
		parsed.errors.length > 0 &&
		parsedErrorsAreFatal(parsed, contextLengthExceeded)
	) {
		return { ...processOutcome, status: "failed", failureKind: "model" };
	}
	return processOutcome;
}

/** Only failed/cancelled runs may fall back to an earlier assistant message. */
export function assistantOutputFromParse(
	parsed: PiJsonParseResult,
	outcome: ProcessOutcome,
): { text: string; partial: boolean } {
	const failed = outcome.status === "failed" || outcome.status === "cancelled";
	const text = failed && parsed.finalAssistantText.trim().length === 0
		? parsed.lastAssistantText ?? ""
		: parsed.finalAssistantText;
	return { text, partial: failed && text.length > 0 };
}

export function resultMetadataFromParse(
	parsed: PiJsonParseResult,
	contextLength: ContextLengthResolution,
	outcome: ProcessOutcome,
): Partial<ResultMetadata> {
	return {
		...parsed.metadata,
		...(assistantOutputFromParse(parsed, outcome).partial ? { outputPartial: true } : {}),
		contextLengthExceeded: contextLength.contextLengthExceeded,
		...(contextLength.contextOverflowRecovered
			? { contextOverflowRecovered: true }
			: {}),
		...(parsed.errors.length === 0
			? {}
			: { streamErrors: parsed.errors.slice(0, MAX_METADATA_ERRORS) }),
		...(outcome.status === "completed" && parsed.errors.length > 0
			? { nonFatalStreamErrors: parsed.errors.slice(0, MAX_METADATA_ERRORS) }
			: {}),
		...(contextLength.recoveredStreamErrors.length === 0
			? {}
			: {
					recoveredStreamErrors: contextLength.recoveredStreamErrors.slice(
						0,
						MAX_METADATA_ERRORS,
					),
				}),
		...(parsed.parseErrors.length === 0
			? {}
			: { parseErrors: parsed.parseErrors.slice(0, MAX_METADATA_ERRORS) }),
	};
}

function parsedErrorsAreFatal(
	parsed: PiJsonParseResult,
	contextLengthExceeded: boolean,
): boolean {
	return (
		parsed.finalAssistantText.length === 0 ||
		parsed.metadata.stopReason === "error" ||
		contextLengthExceeded
	);
}


async function readToolResultBudgetState(
	statePath: string | undefined,
): Promise<ToolResultBudgetState | undefined> {
	if (statePath === undefined) return undefined;
	try {
		const parsed = JSON.parse(await readFile(statePath, "utf8")) as unknown;
		if (typeof parsed !== "object" || parsed === null) return undefined;
		const state = parsed as ToolResultBudgetState;
		return typeof state.evictableCount === "number" &&
			typeof state.evictedCount === "number"
			? state
			: undefined;
	} catch {
		return undefined;
	}
}

function toolResultBudgetMetadata(
	budget: NormalizedToolResultBudget,
	state: ToolResultBudgetState | undefined,
): ToolResultBudgetMetadata | undefined {
	if (budget.warning !== undefined)
		return { enabled: false, warning: budget.warning };
	if (budget.budget === undefined) return undefined;
	return {
		enabled: true,
		maxTotalChars: budget.budget.maxTotalChars,
		...(state === undefined
			? {}
			: {
					toolResults: state.toolResults,
					retainedChars: state.retainedChars,
					evictedCount: state.evictedCount,
					evictedChars: state.evictedChars,
					evictableCount: state.evictableCount,
					forcedEvictionApplied: state.forcedEvictionApplied,
				}),
	};
}

async function fileBytes(path: string): Promise<number> {
	try {
		return (await stat(path)).size;
	} catch {
		return 0;
	}
}

function appendLimited(base: string, chunk: string, limit: number): string {
	if (base.length >= limit) return base;
	return base + chunk.slice(0, limit - base.length);
}

async function runProcess(
	argv: readonly [string, ...string[]],
	cwd: string,
	deadline: number | undefined,
	store: Awaited<ReturnType<typeof createAttemptArtifactStore>>,
	captureToolCalls?: boolean,
	abortSignal?: AbortSignal,
	env?: NodeJS.ProcessEnv,
	onProcessStart?: (process: ProcessMetadata) => void | Promise<void>,
	headlessBootstrap?: HeadlessBootstrapV1,
): Promise<ProcessResult> {
	const stderrPath = store.pathFor("stderr");
	await writeFile(stderrPath, "");

	const toolCallTelemetry =
		captureToolCalls === true ? new ToolCallTelemetryCollector() : undefined;
	const parser = new PiJsonStreamParser((event) =>
		toolCallTelemetry?.processEvent(event),
	);
	const stderrStream = createWriteStream(stderrPath, { flags: "w" });
	let stderrText = "";
	let stderrContextLengthExceeded = false;

	async function finishWith(outcome: ProcessOutcome): Promise<ProcessResult> {
		stderrStream.end();
		await once(stderrStream, "finish");
		const parsed = parser.finish();
		return {
			outcome,
			stderrRef: store.refFor("stderr", await fileBytes(stderrPath)),
			toolCallArtifactRefs: await flushToolCallTelemetry(toolCallTelemetry, store),
			parsed,
			stderrText,
			stderrContextLengthExceeded,
		};
	}

	if (deadline !== undefined && performance.now() >= deadline && !abortSignal?.aborted) {
		return await finishWith({ status: "failed", failureKind: "timeout", exitCode: null, signal: null });
	}

	if (abortSignal?.aborted) {
		return await finishWith({
			status: "cancelled",
			failureKind: abortFailureKind(abortSignal),
			exitCode: null,
			signal: null,
		});
	}

	return await new Promise<ProcessResult>((resolveProcess, rejectProcess) => {
		const gatePath = fileURLToPath(
			new URL("../workers/process-gate.mjs", import.meta.url),
		);
		const child = spawn(process.execPath, [gatePath], {
			cwd,
			shell: false,
			detached: process.platform !== "win32",
			stdio: ["pipe", "pipe", "pipe"],
			env: processGateEnvironment(process.env),
		});

		let settled = false;
		let gateReleased = false;
		let ownershipError: unknown;
		let stopKind: "timeout" | "abort" | null = null;
		let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
		let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
		let ownershipTimer: ReturnType<typeof setTimeout> | null = null;
		let authorizedProcessGroupId: number | undefined;
		let closeHandling = false;
		let groupDrainResult:
			| Promise<ProcessOwnershipError | Error | undefined>
			| undefined;

		function clearTimers(): void {
			if (timeoutTimer) clearTimeout(timeoutTimer);
			if (forceKillTimer) clearTimeout(forceKillTimer);
			if (ownershipTimer) clearTimeout(ownershipTimer);
			timeoutTimer = null;
			forceKillTimer = null;
			ownershipTimer = null;
		}

		function cleanup(): void {
			clearTimers();
			abortSignal?.removeEventListener("abort", onAbort);
		}

		function noteRunnerDiagnostic(line: string): void {
			const text = `${line}\n`;
			stderrText = appendLimited(stderrText, text, STDERR_TEXT_LIMIT);
			if (!stderrStream.writableEnded) stderrStream.write(text);
		}

		// Signalling must never throw: it runs from abort listeners and timers,
		// and an escaped error there kills the worker before it can record a
		// terminal result, leaving the run "running" forever. macOS answers a
		// process-group kill with EPERM when the group holds only an unreaped
		// zombie (the child died from the operator's direct signal microseconds
		// earlier and libuv has not collected it yet); fall back to signalling
		// the child directly and record what happened as evidence.
		function signalChild(signal: NodeJS.Signals): void {
			const attempts: Array<() => void> = [];
			if (authorizedProcessGroupId !== undefined && process.platform !== "win32") {
				const processGroupId = authorizedProcessGroupId;
				attempts.push(() => process.kill(-processGroupId, signal));
			}
			attempts.push(() => {
				child.kill(signal);
			});
			const failures: string[] = [];
			for (const attempt of attempts) {
				try {
					attempt();
					if (failures.length > 0)
						noteRunnerDiagnostic(
							`headless signal ${signal} delivered to the child directly after the process-group kill failed: ${failures.join(", ")}`,
						);
					return;
				} catch (error) {
					const code = (error as NodeJS.ErrnoException)?.code;
					if (code === "ESRCH") return;
					failures.push(
						code ?? (error instanceof Error ? error.message : String(error)),
					);
				}
			}
			noteRunnerDiagnostic(
				`headless signal ${signal} could not be delivered: ${failures.join(", ")}`,
			);
		}

		function requestStop(kind: "timeout" | "abort"): void {
			if (settled) return;
			stopKind ??= kind;
			signalChild("SIGTERM");
			forceKillTimer ??= setTimeout(() => {
				signalChild("SIGKILL");
			}, 1_000);
		}

		function onAbort(): void {
			requestStop("abort");
		}

		function settle(outcome: ProcessOutcome): void {
			if (settled) return;
			settled = true;
			cleanup();
			void finishWith(outcome).then(resolveProcess, () =>
				resolveProcess({
					outcome: {
						status: "failed",
						failureKind: "internal",
						exitCode: null,
						signal: null,
					},
					stderrRef: store.refFor("stderr", 0),
					toolCallArtifactRefs: [],
					parsed: parser.finish(),
					stderrText,
					stderrContextLengthExceeded,
				}),
			);
		}

		function rejectOwnership(error: unknown): void {
			if (settled || ownershipError !== undefined) return;
			ownershipError = error;
			signalChild("SIGTERM");
			forceKillTimer ??= setTimeout(() => {
				signalChild("SIGKILL");
			}, PROCESS_OWNERSHIP_KILL_GRACE_MS);
		}

		async function drainAuthorizedProcessGroup(): Promise<void> {
			const processGroupId = authorizedProcessGroupId;
			if (processGroupId === undefined) return;
			let status = inspectProcessGroup(processGroupId);
			if (status === "dead") return;
			if (status === "unknown")
				throw new ProcessOwnershipError(
					"headless process group drain could not be verified",
				);
			// A group kill fails with EPERM on macOS when the group holds only an
			// unreaped zombie. That is not proof the group survived: keep
			// verifying liveness and let the final "remained populated" check
			// decide once the zombie is reaped.
			const signalGroup = (signal: NodeJS.Signals): void => {
				try {
					process.kill(-processGroupId, signal);
				} catch (error) {
					const code = (error as NodeJS.ErrnoException)?.code;
					if (code === "ESRCH") return;
					noteRunnerDiagnostic(
						`headless process group ${signal} could not be delivered: ${code ?? String(error)}`,
					);
				}
			};
			signalGroup("SIGTERM");
			for (let index = 0; index < 10; index += 1) {
				status = inspectProcessGroup(processGroupId);
				if (status === "dead") return;
				if (status === "unknown")
					throw new ProcessOwnershipError(
						"headless process group drain could not be verified",
					);
				await new Promise((resolveSleep) => setTimeout(resolveSleep, 50));
			}
			signalGroup("SIGKILL");
			for (let index = 0; index < 10; index += 1) {
				status = inspectProcessGroup(processGroupId);
				if (status === "dead") return;
				if (status === "unknown")
					throw new ProcessOwnershipError(
						"headless process group drain could not be verified",
					);
				await new Promise((resolveSleep) => setTimeout(resolveSleep, 50));
			}
			throw new ProcessOwnershipError(
				"headless process group remained populated after termination",
			);
		}

		function startGroupDrain(): Promise<
			ProcessOwnershipError | Error | undefined
		> {
			groupDrainResult ??= drainAuthorizedProcessGroup().then(
				() => undefined,
				(error) => (error instanceof Error ? error : new Error(String(error))),
			);
			return groupDrainResult;
		}

		child.stdout?.on("data", (chunk: Buffer | string) => {
			parser.push(toBuffer(chunk));
		});

		child.stderr?.on("data", (chunk: Buffer | string) => {
			const buffer = toBuffer(chunk);
			const text = buffer.toString("utf8");
			stderrText = appendLimited(stderrText, text, STDERR_TEXT_LIMIT);
			stderrContextLengthExceeded ||= detectContextLengthExceeded({
				stderrText: text,
			});
			if (!stderrStream.write(buffer)) {
				child.stderr?.pause();
				stderrStream.once("drain", () => child.stderr?.resume());
			}
		});
		child.stdin?.on("error", (error) => {
			if ((error as NodeJS.ErrnoException).code !== "EPIPE")
				rejectOwnership(error);
		});

		child.on("error", () => {
			if (ownershipError !== undefined) return;
			settle({
				status: "failed",
				failureKind: "spawn",
				exitCode: null,
				signal: null,
			});
		});

		child.on("exit", () => {
			void startGroupDrain();
		});

		child.on("close", (exitCode, signal) => {
			if (closeHandling) return;
			closeHandling = true;
			void (async () => {
				const drainError = await startGroupDrain();
				if (drainError !== undefined) throw drainError;
				if (ownershipError !== undefined) {
					if (settled) return;
					settled = true;
					cleanup();
					stderrStream.end();
					void once(stderrStream, "finish").then(
						() => rejectProcess(ownershipError),
						() => rejectProcess(ownershipError),
					);
					return;
				}
				if (!gateReleased && stopKind === null && exitCode === 125) {
					settled = true;
					cleanup();
					const gateError = new Error(
						"headless launch gate closed before ownership was recorded",
					);
					stderrStream.end();
					void once(stderrStream, "finish").then(
						() => rejectProcess(gateError),
						() => rejectProcess(gateError),
					);
					return;
				}
				if (stopKind === null && signal !== null) {
					settle({
						status: "cancelled",
						failureKind: "cancelled",
						exitCode,
						signal,
					});
					return;
				}
				const failureKind =
					stopKind === "abort"
						? abortFailureKind(abortSignal)
						: (stopKind ?? (exitCode === 0 ? null : "model"));
				settle({
					status:
						failureKind === null
							? "completed"
							: stopKind === "abort"
								? "cancelled"
								: "failed",
					failureKind,
					exitCode,
					signal,
				});
			})().catch((error) => {
				if (settled) return;
				settled = true;
				cleanup();
				stderrStream.end();
				void once(stderrStream, "finish").then(
					() => rejectProcess(error),
					() => rejectProcess(error),
				);
			});
		});

		child.once("spawn", () => {
			const pid = child.pid;
			if (pid === undefined) {
				rejectOwnership(new Error("headless gated launcher did not expose a pid"));
				return;
			}
			ownershipTimer = setTimeout(() => {
				rejectOwnership(
					new Error("headless gated launch timed out before ownership was recorded"),
				);
			}, PROCESS_OWNERSHIP_TIMEOUT_MS);
			void captureProcessIdentity(pid)
				.then(async (identity) => {
					if (
						process.platform !== "win32" &&
						identity.pid === identity.processGroupId
					)
						authorizedProcessGroupId = identity.processGroupId;
					await onProcessStart?.({
						pid: identity.pid,
						processGroupId: identity.processGroupId,
						processBirthIdentity: identity.birthIdentity,
						command: argv[0],
					});
					// Cancellation can kill the gate while ownership persistence is
					// pending. Do not write a launch payload to that closed stdin.
					if (settled || ownershipError !== undefined || stopKind !== null) return;
					if (headlessBootstrap !== undefined) {
						await verifyHeadlessBootstrapV1(headlessBootstrap, abortSignal);
						if (settled || ownershipError !== undefined || stopKind !== null || abortSignal?.aborted) return;
						if (deadline !== undefined && performance.now() >= deadline) { requestStop("timeout"); return; }
					}
					if (ownershipTimer) clearTimeout(ownershipTimer);
					ownershipTimer = null;
					const releaseEnv = headlessBootstrap === undefined ? (env ?? process.env) : memoryBootstrapEnvironment(env ?? {});
					gateReleased = true;
					child.stdin?.end(
						`${JSON.stringify({
							argv,
							cwd,
							env: releaseEnv,
						})}\n`,
					);
				})
				.catch(rejectOwnership);
		});

		if (deadline !== undefined) {
			timeoutTimer = setTimeout(() => requestStop("timeout"), Math.max(0, deadline - performance.now()));
		}
		abortSignal?.addEventListener("abort", onAbort, { once: true });
		if (abortSignal?.aborted) requestStop("abort");
	});
}

export async function runHeadlessModel(
	options: RunHeadlessModelOptions,
): Promise<ResultEnvelope> {
	if (typeof options.agent !== "string" || options.agent.length === 0) {
		throw new Error("agent must be a non-empty string.");
	}
	if (typeof options.task !== "string" || options.task.length === 0) {
		throw new Error("task must be a non-empty string.");
	}

	const headlessBootstrap = options.headlessBootstrap === undefined ? undefined
		: await verifyHeadlessBootstrapV1(options.headlessBootstrap, options.signal);
	const timeoutMs = normalizeTimeoutMs(options.timeoutMs);
	const cwd = resolve(options.cwd ?? process.cwd());
	const artifactCwd = resolve(options.artifactCwd ?? cwd);
	const sessionMetadata = headlessBootstrap === undefined
		? await resultSessionMetadata(cwd, options.sessionId)
		: memoryBootstrapSessionMetadata(options.sessionId);
	const startedAt = new Date();
	const store = await createAttemptArtifactStore({
		cwd: artifactCwd,
		runId: options.runId,
		attemptId: options.attemptId,
		runsDir: options.runsDir,
	});
	const argv = buildPiArgv(headlessBootstrap === undefined ? options : { ...options, headlessBootstrap });
	const budget = normalizeToolResultBudget(options.toolResultBudget);
	const budgetStatePath =
		budget.budget === undefined
			? undefined
			: join(store.attemptDir, TOOL_RESULT_BUDGET_STATE_FILENAME);
	const budgetEnv =
		budget.budget === undefined || budgetStatePath === undefined
			? undefined
			: {
					[TOOL_RESULT_BUDGET_ENV.maxTotalChars]: String(
						budget.budget.maxTotalChars,
					),
					[TOOL_RESULT_BUDGET_ENV.statePath]: budgetStatePath,
				};

	// One execution budget across the original process and its optional recovery.
	// Starts at the first process launch, not workspace/sandbox preparation.
	let executionDeadline: number | undefined;
	function processDeadline(): number | undefined {
		if (timeoutMs !== undefined) executionDeadline ??= performance.now() + timeoutMs;
		return executionDeadline;
	}

	async function executeAttempt(
		forceEvictFraction?: number,
	): Promise<ProcessResult> {
		if (headlessBootstrap !== undefined) await verifyHeadlessBootstrapV1(headlessBootstrap, options.signal);
		const inheritedEnv: NodeJS.ProcessEnv = headlessBootstrap === undefined ? { ...process.env } : {};
		delete inheritedEnv.PI_SUBAGENT_DURABLE_WORKER_BINDING_JSON;
		const explicitEnv = { ...inheritedEnv, ...(options.childEnv ?? {}) };
		const explicitBinding =
			options.childEnv?.PI_SUBAGENT_DURABLE_WORKER_BINDING_JSON;
		const attemptEnv =
			budgetEnv === undefined
				? undefined
				: {
						...budgetEnv,
						...(forceEvictFraction === undefined
							? {}
							: {
									[TOOL_RESULT_BUDGET_ENV.forceEvictFraction]:
										String(forceEvictFraction),
								}),
					};
		try {
			return options.sandbox
				? await withSandboxedArgv(
						argv,
						{
							sandbox: options.sandbox,
							cwd,
							writablePaths: [store.taskDir],
							signal: options.signal,
						},
						(launch) =>
							runProcess(
								launch.argv,
								cwd,
								processDeadline(),
								store,
								options.captureToolCalls,
								options.signal,
								(() => {
									const env: NodeJS.ProcessEnv = {
										...explicitEnv,
										...(launch.env ?? {}),
										...(attemptEnv ?? {}),
									};
									delete env.PI_SUBAGENT_DURABLE_WORKER_BINDING_JSON;
									if (explicitBinding !== undefined)
										env.PI_SUBAGENT_DURABLE_WORKER_BINDING_JSON = explicitBinding;
									return env;
								})(),
								options.onProcessStart,
								headlessBootstrap,
							),
					)
				: await runProcess(
						argv,
						cwd,
						processDeadline(),
						store,
						options.captureToolCalls,
						options.signal,
						{ ...explicitEnv, ...(attemptEnv ?? {}) },
						options.onProcessStart,
						headlessBootstrap,
					);
		} catch (error) {
			if (!(error instanceof SandboxUnavailableError)) throw error;
			const stderrRef = await store.writeTextArtifact(
				"stderr",
				`${error.message}\n`,
			);
			return {
				outcome: {
					status: "failed",
					failureKind: "sandbox",
					exitCode: null,
					signal: null,
				},
				stderrRef,
				toolCallArtifactRefs: [],
				parsed: emptyParseResult(),
				stderrText: `${error.message}\n`,
				stderrContextLengthExceeded: detectContextLengthExceeded({
					stderrText: error.message,
				}),
			};
		}
	}

	function analyzeAttempt(attempt: ProcessResult): {
		contextLength: ContextLengthResolution;
		outcome: ProcessOutcome;
	} {
		const rawContextLengthExceeded =
			attempt.stderrContextLengthExceeded ||
			detectContextLengthExceeded({
				stderrText: attempt.stderrText,
				errors: attempt.parsed.errors,
			});
		const resolvedContextLength = resolveContextLengthState(
			attempt.parsed,
			rawContextLengthExceeded,
		);
		return {
			contextLength: resolvedContextLength,
			outcome: resolvePiJsonOutcome(
				attempt.outcome,
				attempt.parsed,
				resolvedContextLength.contextLengthExceeded,
			),
		};
	}

	let processResult = await executeAttempt();
	let { contextLength, outcome } = analyzeAttempt(processResult);
	let contextRecovered = false;
	if (
		budget.budget !== undefined &&
		outcome.status === "failed" &&
		outcome.failureKind !== "timeout" &&
		!options.signal?.aborted &&
		contextLength.contextLengthExceeded
	) {
		const budgetState = await readToolResultBudgetState(budgetStatePath);
		if (budgetState !== undefined && budgetState.evictableCount >= 1) {
			// Single-recovery guard: exactly one evict-and-retry per run. The
			// retry instructs the child extension to evict the oldest ~25% of
			// retained tool-result chars before its first model call.
			if (executionDeadline !== undefined && performance.now() >= executionDeadline) {
				outcome = { ...outcome, status: "failed", failureKind: "timeout" };
			} else {
				const previousText = processResult.parsed.lastAssistantText;
				processResult = await executeAttempt(CONTEXT_RECOVERY_EVICT_FRACTION);
				processResult.parsed.lastAssistantText ??= previousText;
				({ contextLength, outcome } = analyzeAttempt(processResult));
				contextRecovered = outcome.status === "completed";
			}
		}
	}

	const { stderrRef, toolCallArtifactRefs, parsed } = processResult;
	const budgetMetadata = toolResultBudgetMetadata(
		budget,
		await readToolResultBudgetState(budgetStatePath),
	);

	const completedAt = new Date();
	const outputText = assistantOutputFromParse(parsed, outcome).text;
	const artifacts: ArtifactRef[] = [
		stderrRef,
		await store.writeTextArtifact("output", outputText),
		...toolCallArtifactRefs,
	];

	return await store.writeResult({
		backend: "headless",
		status: outcome.status,
		failureKind: outcome.failureKind,
		cwd: artifactCwd,
		startedAt,
		completedAt,
		workspace: options.workspace ?? { mode: "shared", cwd },
		sandbox: options.sandbox
			? {
					enabled: true,
					allowedDomains: sandboxAllowedDomains(options.sandbox),
				}
			: { enabled: false },
		exitCode: outcome.exitCode,
		signal: outcome.signal,
		artifacts,
		correlationId: options.correlationId,
		metadata: {
			...resultMetadataFromParse(parsed, contextLength, outcome),
			...sessionMetadata,
			...(options.parentSessionId === undefined
				? {}
				: { parentSessionId: options.parentSessionId }),
			...(contextRecovered ? { contextRecovered: true } : {}),
			...(budgetMetadata === undefined
				? {}
				: { toolResultBudget: budgetMetadata }),
		},
	});
}
