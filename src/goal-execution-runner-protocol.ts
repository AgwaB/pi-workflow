import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";
import {
	GOAL_MAX_BYTES,
	GOAL_MAX_EVENTS,
	digest,
	frozen,
	goalHash,
	id,
	nat,
	obj,
	one,
	parse,
	parseGoalJsonTextWithCanonical,
	positive,
	type Check,
} from "./goal-json.js";
import { goalWorkspacePathCheck } from "./goal-workspace.js";
import {
	parseGoalNativeOutputPublication,
	type GoalNativeOutputPublication,
} from "./goal-execution-publication.js";
import {
	assertGoalExecutionCaptureCurrent,
	goalExecutionDockerInputs,
	readGoalExecutionCapturedFile,
	type CapturedExecutionInputs,
} from "./goal-execution-capture.js";

/** Explicit technical ABI DATA only. No model/science defaults, dispatch, source
 * origin, Goal membership, approval, financial authority or invoice/hardcap proof.
 * The unchanged integer Goal codec is separate from score/SDK evidence DATA. */
export interface GoalNativeRunnerProtocol {
	readonly schema: "goal-native-runner-protocol-v1";
	readonly execution: "async-submit-poll";
	readonly concurrency: 1;
	readonly limits: {
		readonly contextBytes: number;
		readonly contextChunks: number;
		readonly contextChunkBytes: 2048;
		readonly pendingRequests: 1;
		readonly resultPageBytes: 2048;
	};
	readonly accounting: {
		readonly requests: "submit-no-refund";
		readonly tools: "before-execution-no-refund";
		readonly tokens: "input-output-cache-separate";
		readonly reasoning: "subset-of-output";
		readonly cacheWrite1h: "subset-of-cacheWrite";
		readonly missingUsage: "stop-unknown";
		readonly overrun: "stop-record-no-refund";
		readonly invoiceProof: false;
	};
	readonly clocks: {
		readonly job: "host-job-preparation";
		readonly trial: "host-trial-admission";
		readonly agent: "host-agent-admission";
		readonly model: "min-original-job-trial-agent-sdk";
		readonly control: "original-bridge-wall-operation";
	};
	readonly failure: {
		readonly unknown: "stop-without-retry";
		readonly replay: "forbidden";
		readonly format: "zero" | "unscored";
		readonly infrastructure: "stop-unscored";
		readonly unsupported: "not-executed-unscored";
	};
	readonly scoring: {
		readonly scorerPath: string;
		readonly outputSchema: "goal-native-score-data-v1";
	};
	readonly final: {
		readonly schema: "goal-native-campaign-results-v1";
		readonly coverage: "all-declared-trials-and-agents";
		readonly dataCodec: "goal-native-evidence-data-v1";
	};
	/** Optional explicit routing DATA only; absence never supplies publication. */
	readonly publication?: GoalNativeOutputPublication;
}

const pythonPath: Check = (value) => {
	goalWorkspacePathCheck(value);
	if (!(value as string).endsWith(".py"))
		throw new Error("Goal runner protocol exact workspace .py path required");
};
const boundedPositive =
	(maximum: number): Check =>
	(value) => {
		positive(value);
		if ((value as number) > maximum)
			throw new Error("Goal runner protocol context limit exceeded");
	};
const protocolCheck = obj({
	schema: one("goal-native-runner-protocol-v1"),
	execution: one("async-submit-poll"),
	concurrency: one(1),
	limits: obj({
		contextBytes: boundedPositive(GOAL_MAX_BYTES),
		contextChunks: boundedPositive(GOAL_MAX_EVENTS),
		contextChunkBytes: one(2048),
		pendingRequests: one(1),
		resultPageBytes: one(2048),
	}),
	accounting: obj({
		requests: one("submit-no-refund"),
		tools: one("before-execution-no-refund"),
		tokens: one("input-output-cache-separate"),
		reasoning: one("subset-of-output"),
		cacheWrite1h: one("subset-of-cacheWrite"),
		missingUsage: one("stop-unknown"),
		overrun: one("stop-record-no-refund"),
		invoiceProof: one(false),
	}),
	clocks: obj({
		job: one("host-job-preparation"),
		trial: one("host-trial-admission"),
		agent: one("host-agent-admission"),
		model: one("min-original-job-trial-agent-sdk"),
		control: one("original-bridge-wall-operation"),
	}),
	failure: obj({
		unknown: one("stop-without-retry"),
		replay: one("forbidden"),
		format: one("zero", "unscored"),
		infrastructure: one("stop-unscored"),
		unsupported: one("not-executed-unscored"),
	}),
	scoring: obj({
		scorerPath: pythonPath,
		outputSchema: one("goal-native-score-data-v1"),
	}),
	final: obj({
		schema: one("goal-native-campaign-results-v1"),
		coverage: one("all-declared-trials-and-agents"),
		dataCodec: one("goal-native-evidence-data-v1"),
	}),
});

/** Own through strict bounded integer Goal JSON BEFORE any caller property read.
 * Text duplicates/escaped aliases, proxies, accessors and non-data are refused. */
export function parseGoalNativeRunnerProtocol(
	input: unknown,
): GoalNativeRunnerProtocol {
	return parse<GoalNativeRunnerProtocol>(input, (value) => {
		// parse owns descriptor-only DATA before this check sees any fields. Keep
		// the old closed check and absent-field bytes/hash exactly unchanged.
		if (
			value &&
			typeof value === "object" &&
			!Array.isArray(value) &&
			Object.hasOwn(value, "publication")
		) {
			const { publication, ...required } = value as Record<string, unknown>;
			protocolCheck(required);
			if (
				!publication ||
				typeof publication !== "object" ||
				Array.isArray(publication)
			)
				throw new Error("Goal runner publication declaration object required");
			parseGoalNativeOutputPublication(publication);
		} else protocolCheck(value);
	});
}

/** Existing async-submit-poll command DATA only. There is deliberately no tool,
 * paid/fake selector, model/options, deadline, owner or authority field. Parsing
 * does NOT establish schedule membership, upload state, completion or consent. */
export type GoalNativeRunnerRequest =
	| Readonly<{ command: "describe-page"; offset: number }>
	| Readonly<{ command: "context-begin"; bytes: number; chunks: number; sha256: string }>
	| Readonly<{ command: "context-chunk"; offset: number; text: string }>
	| Readonly<{ command: "sdk-submit"; trialId: string; agentId: string; contextSha256: string }>
	| Readonly<{ command: "sdk-status"; requestId: string }>
	| Readonly<{ command: "sdk-page"; requestId: string; offset: number }>
	| Readonly<{ command: "scoring-prepare" | "scoring-status" | "final" }>;

/** Shared inert grammar for a future fixed fake/paid runner composition. Owns
 * both inputs through strict Goal JSON without invoking actor properties. This
 * helper has no ports, state, issuer, ledger, SDK or dispatch. The ORIGINAL host
 * still owes frozen trial/agent/order/context checks BEFORE reservation, actual
 * pending/usage/ACK evidence, monotonic deadlines and no replay after UNKNOWN.
 * Existing production drivers are intentionally NOT rerouted by this slice. */
export function parseGoalNativeRunnerRequest(
	input: unknown,
	protocolInput: unknown,
): GoalNativeRunnerRequest {
	const { limits } = parseGoalNativeRunnerProtocol(protocolInput);
	return parse<GoalNativeRunnerRequest>(input, (value) => {
		if (!value || typeof value !== "object" || Array.isArray(value))
			throw new Error("Goal runner command object required");
		const data = value as Record<string, unknown>;
		switch (data.command) {
			case "describe-page":
				obj({ command: one("describe-page"), offset: nat })(data);
				break;
			case "context-begin":
				obj({ command: one("context-begin"), bytes: boundedPositive(limits.contextBytes),
					chunks: boundedPositive(limits.contextChunks), sha256: digest })(data);
				if ((data.bytes as number) > (data.chunks as number) * limits.contextChunkBytes)
					throw new Error("Goal runner context upload capacity exceeded");
				break;
			case "context-chunk": {
				obj({ command: one("context-chunk"), offset: nat,
					text: (text) => {
						if (typeof text !== "string" || !text.length ||
							Buffer.byteLength(text, "utf8") > limits.contextChunkBytes)
							throw new Error("Goal runner bounded nonempty context chunk required");
					} })(data);
				const bytes = Buffer.byteLength(data.text as string, "utf8");
				if ((data.offset as number) > limits.contextBytes - bytes)
					throw new Error("Goal runner context chunk range exceeded");
				break;
			}
			case "sdk-submit":
				obj({ command: one("sdk-submit"), trialId: id, agentId: id, contextSha256: digest })(data);
				break;
			case "sdk-status":
				obj({ command: one("sdk-status"), requestId: id })(data);
				break;
			case "sdk-page":
				obj({ command: one("sdk-page"), requestId: id, offset: nat })(data);
				break;
			case "scoring-prepare":
			case "scoring-status":
			case "final":
				obj({ command: one("scoring-prepare", "scoring-status", "final") })(data);
				break;
			default:
				throw new Error("Goal runner closed control command required");
		}
	});
}

const HEADER_PREFIX = "# goal-native-runner-protocol-v1 ";
const MAX_HEADER_BYTES = 16_384;

/** Mandatory canonical first-line comment for THIS new ABI only. No BOM,
 * alternate spelling, duplicate protocol comment, default or Python evaluation.
 * The bound includes the prefix but excludes the LF terminator; CRLF headers
 * are noncanonical. The remainder is inert UTF-8 text, not parsed as Python. */
export function parseGoalNativeRunnerProtocolHeader(
	runnerText: string,
): GoalNativeRunnerProtocol {
	if (typeof runnerText !== "string")
		throw new Error("Goal runner protocol primitive UTF-8 text required");
	if (
		/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
			runnerText,
		)
	)
		throw new Error("Goal runner protocol invalid UTF-8 text");
	const end = runnerText.indexOf("\n"),
		line = end < 0 ? runnerText : runnerText.slice(0, end);
	if (
		line.length > MAX_HEADER_BYTES ||
		Buffer.byteLength(line, "utf8") > MAX_HEADER_BYTES ||
		!line.startsWith(HEADER_PREFIX)
	)
		throw new Error(
			"Goal runner protocol bounded exact first-line header required",
		);
	if (
		end >= 0 &&
		/^[\t \f]*#[\t \f]*goal-native-runner-protocol[^\r\n]*/m.test(
			runnerText.slice(end + 1),
		)
	)
		throw new Error("Goal runner protocol duplicate/alternate header forbidden");
	const text = line.slice(HEADER_PREFIX.length),
		parsed = parseGoalJsonTextWithCanonical(text);
	if (parsed.canonicalText !== text)
		throw new Error("Goal runner protocol canonical header JSON required");
	return parseGoalNativeRunnerProtocol(parsed.value);
}

/** Immutable commitments, not executable code or a reconstructed capture handle.
 * Byte fields are counts of exact original captured file contents, not buffers. */
export interface GoalExecutionRunnerProtocol {
	readonly protocol: GoalNativeRunnerProtocol;
	readonly protocolHash: string;
	readonly runnerPath: string;
	readonly runnerSha256: string;
	readonly runnerBytes: number;
	readonly scorerPath: string;
	readonly scorerSha256: string;
	readonly scorerBytes: number;
}

/** Reads the original private capture FIRST, never an arbitrary path/raw JSON.
 * Scorer membership comes only from that capture's exact frozen manifest and its
 * full live inspections; no second path, grant, SDK, scorer or runner is invoked. */
export async function loadGoalExecutionRunnerProtocol(
	handle: CapturedExecutionInputs,
	runnerPath: string,
	maximumRunnerBytes: number,
): Promise<GoalExecutionRunnerProtocol> {
	const bytes = await readGoalExecutionCapturedFile(
		handle,
		runnerPath,
		maximumRunnerBytes,
	);
	pythonPath(runnerPath);
	// Preserve BOM so the exact-header check rejects it; reject malformed UTF-8.
	const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			bytes,
		),
		protocol = parseGoalNativeRunnerProtocolHeader(text),
		manifest = goalExecutionDockerInputs(handle).manifest,
		runner = manifest.files.find((file) => file.path === runnerPath),
		scorer = manifest.files.find(
			(file) => file.path === protocol.scoring.scorerPath,
		);
	if (!scorer || scorer.path === runnerPath)
		throw new Error(
			"Goal runner protocol distinct exact captured scorer required",
		);
	const runnerSha256 = createHash("sha256").update(bytes).digest("hex");
	if (!runner || runner.bytes !== bytes.length || runner.sha256 !== runnerSha256)
		throw new Error("Goal runner protocol original runner commitment mismatch");
	const result: GoalExecutionRunnerProtocol = frozen({
		protocol,
		protocolHash: goalHash(protocol),
		runnerPath,
		runnerSha256,
		runnerBytes: bytes.length,
		scorerPath: scorer.path,
		scorerSha256: scorer.sha256,
		scorerBytes: scorer.bytes,
	});
	await assertGoalExecutionCaptureCurrent(handle); // Fresh whole-source/capture check after work.
	return result;
}
