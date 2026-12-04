/**
 * Goal drafting by the session model. The model reads the conversation and the
 * project, then hands a small draft to `workflow_goal_draft`; this module turns
 * it into a Goal definition. The draft has no authority: paid execution still
 * needs the person to pick Run, regardless of the ordinary approval setting.
 */
import type { GoalWorkflowEffect, GoalWorkflowSpec } from "./types.js";
import { parseGoalWorkflowSpec } from "./goal-workflow-schema.js";
import { GOAL_EXECUTION_TOOL_PARAMETERS, parseGoalExecutionAuthority, type GoalExecutionAuthority } from "./goal-execution-policy.js";
import { goalApprovalRequired } from "./goal-approval.js";

export const GOAL_DRAFT_TOOL = "workflow_goal_draft" as const;
export const GOAL_CONTROL_TOOL = "workflow_goal_control" as const;

/** Defaults a draft gets when the model does not set them; all are shown at consent. */
export const GOAL_DRAFT_DEFAULTS = Object.freeze({ requests: 40, generations: 10 });
const MAX_CHECKS = 8;

export const GOAL_DRAFT_TOOL_PARAMETERS = {
	type: "object",
	additionalProperties: false,
	properties: {
		name: {
			type: "string",
			description: "Short lowercase name with dashes, e.g. fix-csv-parser. The draft is saved as .pi/workflows/<name>.json.",
		},
		objective: {
			type: "string",
			description: "What the Goal must achieve, in one or two plain sentences.",
		},
		request: {
			type: "string",
			description: "The user's request in their own words, shown on the confirmation as \"This time\".",
		},
		checks: {
			type: "array",
			minItems: 1,
			maxItems: MAX_CHECKS,
			description: "How Pi knows the Goal is done; all must pass. Prefer a command that runs the relevant tests.",
			items: {
				type: "object",
				additionalProperties: false,
				properties: {
					kind: {
						type: "string",
						enum: ["command", "rubric", "human", "exact"],
						description: "command: a command that must exit 0 (sandboxed, macOS); rubric: a model judges a statement; human: the user accepts a condition; exact: the result equals an exact JSON value.",
					},
					command: {
						type: "array",
						items: { type: "string" },
						description: "For command: the program and its arguments, e.g. [\"node\", \"--test\", \"test/csv.test.mjs\"]. No shell.",
					},
					cwd: { type: "string", description: "For command: optional directory, relative to the project." },
					timeoutSeconds: { type: "integer", minimum: 1, maximum: 600, description: "For command: time limit, default 120." },
					statement: { type: "string", description: "For rubric and human: what must be true, in plain words." },
					expected: { description: "For exact: the JSON value the result must equal." },
				},
				required: ["kind"],
			},
		},
		changes: {
			type: "array",
			items: { type: "string" },
			description: "Exact files the Goal may change or create, relative to the project (not directories). Empty for a Goal that only reads and checks.",
		},
		references: {
			type: "array",
			items: { type: "string" },
			description:
				"Exact existing files explicitly admitted as read-only model inputs. Separate from changes and protect; protection alone never grants reads.",
		},
		protect: {
			type: "array",
			items: { type: "string" },
			description: "Exact files the Goal must never change (for example the tests a check runs). Files a command check names are protected automatically.",
		},
		execution: GOAL_EXECUTION_TOOL_PARAMETERS,
		applyToFiles: {
			type: "boolean",
			description: "Copy the checked changes into the user's files when the Goal succeeds. Default: true when changes are allowed.",
		},
		maxTries: { type: "integer", minimum: 1, maximum: 100, description: "First plan plus replans. Default 10." },
		maxRequests: { type: "integer", minimum: 1, description: "Most model requests for the whole Goal. Default 40." },
		maxCostUsd: { type: "number", exclusiveMinimum: 0, description: "A dollar cap the user requires. Dollar-capped execution is currently unavailable; the draft is refused, never run without that cap." },
		fast: { type: "boolean", description: "Ask for priority processing on every request (costs more). Only when the user asks." },
	},
	required: ["name", "objective", "checks"],
} as const;

export interface GoalDraftCheck {
	kind: "command" | "rubric" | "human" | "exact";
	command?: string[];
	cwd?: string;
	timeoutSeconds?: number;
	statement?: string;
	expected?: unknown;
}

export interface GoalDraft {
	name: string;
	objective: string;
	request?: string;
	checks: GoalDraftCheck[];
	changes?: string[];
	references?: string[];
	protect?: string[];
	execution?: GoalExecutionAuthority;
	applyToFiles?: boolean;
	maxTries?: number;
	maxRequests?: number;
	maxCostUsd?: number;
	fast?: boolean;
}

/** A draft the tool cannot use; the message is written for the model to fix it. */
export class GoalDraftError extends Error {}

type Verifier = GoalWorkflowSpec["goal"]["criteria"][number]["verifier"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function safeRelativePath(value: unknown, what: string): string {
	if (typeof value !== "string" || !value.trim())
		throw new GoalDraftError(`${what} must be a non-empty path relative to the project.`);
	const path = value.trim().replace(/\/+$/u, "");
	if (path.startsWith("/") || path.includes("\\") || path.split("/").some((part) => !part || part === "." || part === ".."))
		throw new GoalDraftError(`${what} "${value}" must be a relative path inside the project (no "..", no leading "/").`);
	return path;
}

function pathList(value: unknown, what: string): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new GoalDraftError(`${what} must be a list of paths.`);
	return [...new Set(value.map((path) => safeRelativePath(path, what)))];
}

function positiveInteger(value: unknown, what: string, max = Number.MAX_SAFE_INTEGER): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max)
		throw new GoalDraftError(`${what} must be a whole number from 1 to ${max === Number.MAX_SAFE_INTEGER ? "any size" : max}.`);
	return value;
}

/** The draft's name as a definition file name: lowercase words joined by dashes. */
export function goalDraftName(value: unknown): string {
	if (typeof value !== "string") throw new GoalDraftError("name must be a short text such as fix-csv-parser.");
	const name = value.trim().toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 60).replace(/-+$/u, "");
	if (!name) throw new GoalDraftError("name must contain letters or digits, such as fix-csv-parser.");
	return name;
}

/** Where a draft is saved, relative to the project: project-private and found by name. */
export function goalDraftRelativePath(name: string): string {
	return `.pi/workflows/${name}.json`;
}

/** A command's directory; "." (the project itself) is the default, so it is omitted. */
function commandCwd(value: unknown, where: string): string | undefined {
	if (value === undefined || (typeof value === "string" && /^\.\/?$/u.test(value.trim()))) return undefined;
	return safeRelativePath(value, `${where} cwd`);
}

function verifierFor(check: GoalDraftCheck, index: number, coding: boolean): Verifier {
	const where = `check ${index + 1}`;
	if (check.kind === "command") {
		if (!Array.isArray(check.command) || !check.command.length ||
			check.command.some((part) => typeof part !== "string" || !part))
			throw new GoalDraftError(`${where} needs "command": the program and its arguments as a list of non-empty strings.`);
		const timeoutSeconds = positiveInteger(check.timeoutSeconds, `${where} timeoutSeconds`, 600);
		const cwd = commandCwd(check.cwd, where);
		return {
			kind: "deterministic", producerId: "command-exit-v1", target: "candidate",
			subject: { resultSlot: "result", artifact: "control" },
			config: {
				argv: [...check.command],
				...(cwd ? { cwd } : {}),
				...(timeoutSeconds ? { timeoutMs: timeoutSeconds * 1000 } : {}),
			} as unknown as Verifier["config"],
		};
	}
	if (check.kind === "rubric" || check.kind === "human") {
		if (typeof check.statement !== "string" || !check.statement.trim())
			throw new GoalDraftError(`${where} needs "statement": what must be true, in plain words.`);
		const statement = check.statement.trim();
		return check.kind === "rubric"
			? { kind: "model-rubric", producerId: "json-control-rubric-v1", target: "artifact",
				subject: { resultSlot: "result", artifact: "control", path: coding ? "$.candidate" : "$.result" },
				config: { rubric: { statement }, minScore: 1 } }
			: { kind: "human", producerId: "human-acceptance-v1", target: "artifact",
				subject: { resultSlot: "result", artifact: "control", path: coding ? "$.candidate" : "$.result" },
				config: { condition: { statement } } };
	}
	if (check.kind === "exact") {
		if (coding) throw new GoalDraftError("Exact JSON checks compare a returned JSON value, not coding files. Preserve the expected value and use a command check that compares it.");
		if (!Object.hasOwn(check, "expected"))
			throw new GoalDraftError(`${where} needs "expected": the exact JSON value the result must equal.`);
		return { kind: "deterministic", producerId: "json-exact-value-v1", target: "artifact",
			subject: { resultSlot: "result", artifact: "control", path: "$.result" },
			config: { comparison: "canonical-json-equality", expected: check.expected } as Verifier["config"] };
	}
	throw new GoalDraftError(`${where} kind must be one of command, rubric, human or exact.`);
}

export interface GoalDraftResult {
	definition: GoalWorkflowSpec;
	/** Choices the tool made on its own, in plain words, for the model to mention. */
	automatic: string[];
}

/** What a project-relative path is right now. */
export type GoalDraftPathKind = "file" | "directory" | "missing" | "other";

/**
 * Build a Goal definition from a draft. `pathKind` says what a project-relative
 * path is; a Goal changes exact files, and files a command check names are
 * protected unless the draft lists them as changes.
 */
export function goalDefinitionFromDraft(value: unknown, pathKind: (path: string) => GoalDraftPathKind): GoalDraftResult {
	if (!isRecord(value)) throw new GoalDraftError("The draft must be an object with name, objective and checks.");
	const draft = value as unknown as GoalDraft;
	const name = goalDraftName(draft.name);
	if (typeof draft.objective !== "string" || !draft.objective.trim())
		throw new GoalDraftError("objective must say in plain words what the Goal must achieve.");
	if (!Array.isArray(draft.checks) || !draft.checks.length)
		throw new GoalDraftError("checks must list at least one way to know the Goal is done.");
	if (draft.checks.length > MAX_CHECKS) throw new GoalDraftError(`checks can list at most ${MAX_CHECKS} checks.`);
	const changes = pathList(draft.changes, "changes");
	const references = pathList(draft.references, "references");
	const missingReferences = references.filter(
		(path) => pathKind(path) !== "file",
	);
	if (missingReferences.length)
		throw new GoalDraftError(
			`references must list exact existing files: ${missingReferences.join(", ")}.`,
		);
	const checks = draft.checks.map((check, index) => {
		if (!isRecord(check)) throw new GoalDraftError(`check ${index + 1} must be an object with a kind.`);
		return verifierFor(check as unknown as GoalDraftCheck, index, changes.length > 0);
	});
	const protect = pathList(draft.protect, "protect");
	for (const [list, what] of [[changes, "changes"], [protect, "protect"]] as const) {
		const notFiles = list.filter((path) => !["file", "missing"].includes(pathKind(path)));
		if (notFiles.length)
			throw new GoalDraftError(`${what} must list exact files, not directories or other entries: ${notFiles.join(", ")}. ` +
				"List each file (a new file is fine).");
	}
	const automatic: string[] = [];
	for (const [index, check] of draft.checks.entries()) {
		if (check.kind !== "command") continue;
		const cwd = commandCwd(check.cwd, `check ${index + 1}`);
		for (const part of check.command ?? []) {
			let path: string;
			try { path = safeRelativePath(cwd ? `${cwd}/${part}` : part, "path"); } catch { continue; }
			if (protect.includes(path) || changes.includes(path) || pathKind(path) !== "file") continue;
			protect.push(path);
			automatic.push(`${path} is protected because a check runs it.`);
		}
	}
	const commandCheck = draft.checks.some((check) => check.kind === "command");
	if (commandCheck && !changes.length)
		throw new GoalDraftError("A command check tests changed files, so list the files the Goal may change.");
	if (draft.applyToFiles !== undefined && typeof draft.applyToFiles !== "boolean")
		throw new GoalDraftError("applyToFiles must be true or false.");
	const apply = changes.length > 0 && draft.applyToFiles !== false;
	const effects: GoalWorkflowEffect[] = !changes.length
		? ["read", "verify", "workflow-create"]
		: apply
			? ["read", "candidate-write", "verify", "origin-apply", "workflow-create"]
			: ["read", "candidate-write", "verify", "workflow-create"];
	let execution: GoalExecutionAuthority | undefined;
	if (draft.execution !== undefined) {
		try { execution = parseGoalExecutionAuthority(draft.execution, changes); }
		catch (error) { throw new GoalDraftError(error instanceof Error ? error.message : "Invalid execution authority."); }
		if (!changes.length) throw new GoalDraftError("Execution requires exact admitted plan, runner and test candidate files.");
		effects.push("execute-offline");
		if (execution.mode !== "offline-only") effects.push("request-benchmark");
	}
	const generations = positiveInteger(draft.maxTries, "maxTries", 100) ?? GOAL_DRAFT_DEFAULTS.generations;
	const requests = positiveInteger(draft.maxRequests, "maxRequests") ?? GOAL_DRAFT_DEFAULTS.requests;
	if (draft.maxCostUsd !== undefined) {
		if (typeof draft.maxCostUsd !== "number" || !Number.isFinite(draft.maxCostUsd) || draft.maxCostUsd <= 0)
			throw new GoalDraftError("maxCostUsd must be a dollar amount greater than 0, such as 0.50.");
		throw new GoalDraftError("Dollar-capped Goals cannot run yet. Keep the user's spending constraint; explain this limitation and ask how they want to proceed. Do not remove the cap or substitute a request limit without their agreement.");
	}
	if (draft.fast !== undefined && typeof draft.fast !== "boolean") throw new GoalDraftError("fast must be true or false.");
	const definition: GoalWorkflowSpec = {
		schemaVersion: 1,
		name,
		...(draft.fast ? { defaults: { fast: "on" as const } } : {}),
		goal: {
			objective: draft.objective.trim(),
			criteria: checks.map((verifier, index) => ({ id: index === 0 ? "done" : `done-${index + 1}`, verifier })),
			authority: { allowedPaths: changes, ...(draft.references !== undefined ? { referencePaths: references } : {}),
				protectedPaths: protect, allowedEffects: [...effects],
				...(execution ? { execution } : {}) },
			nesting: { maxDepth: 3 },
			limits: { requests, generations },
		},
	};
	try {
		return { definition: parseGoalWorkflowSpec(definition), automatic };
	} catch (error) {
		throw new GoalDraftError(`The draft is not a valid Goal: ${error instanceof Error ? error.message : String(error)}`);
	}
}

/** The instruction `/workflow goal <request>` gives the session model (`create` is an alias). */
export function goalDraftInstruction(objective: string, approvalRequired = goalApprovalRequired()): string {
	return [
		objective
			? `The user wants to work toward this as a Goal: ${objective}`
			: "The user wants to turn what they asked for in this conversation into a Goal. If it is not clear what they want, ask them briefly.",
		"",
		`Prepare it and call ${GOAL_DRAFT_TOOL}:`,
		"1. Look at the project to find how success can be checked. Prefer a command that runs the relevant tests (for example node --test test/x.test.mjs or npm test). Use a rubric or the user's own judgment only when no command can check it.",
		"2. Find the exact files the work needs to change or create (not directories), as few as you can. Explicitly list required existing read-only model inputs in references, not changes or protect; never infer read permission from protection.",
		"If the user names a sealed science shard plan (a SHARD-PLAN .json file), do not draft a Goal: tell them to run /workflow goal campaign <plan> --stop-line <usd>, which asks once for the whole campaign.",
		"3. Ask the user one short question only if something essential is missing, such as no way to check the result, or an unclear scope. Otherwise do not ask.",
		approvalRequired
			? `4. Call ${GOAL_DRAFT_TOOL}. It shows the user one confirmation dialog; you cannot answer it.`
			: `4. Call ${GOAL_DRAFT_TOOL}. It shows the user the summary and starts the Goal; approval is optional, so do not ask the user to run or approve it. Paid execution and campaigns are exceptions: the person must choose Run in Pi.`,
		"Then tell the user in their language, in plain words, what you chose and what happened. Do not show JSON or internal field names.",
	].join("\n");
}

/** Plain-language tool result texts, written for the model to relay. */
export const goalDraftReplies = {
	started: (name: string, runId: string, automatic: string[], approvalRequired = goalApprovalRequired()) => [
		approvalRequired ? `The user confirmed and the Goal "${name}" started (run ${runId}).`
			: `The Goal "${name}" started (run ${runId}). Approval is optional: its summary was shown to the user and no click was needed.`,
		...automatic,
		"Its progress shows below the editor and the result appears in the conversation when it ends.",
		"To pause, stop or continue it later, the user can simply ask.",
	].join("\n"),
	notStarted: (name: string, status: string, message: string, approvalRequired = goalApprovalRequired()) =>
		`${approvalRequired ? "The user confirmed but the" : "The"} Goal "${name}" did not start (${status}): ${message}`,
	cancelled: (path: string) =>
		`The user cancelled. Nothing was started. The draft stays saved in ${path}.`,
	change: (request: string) =>
		`The user wants changes before running it: "${request}". Revise the draft and call ${GOAL_DRAFT_TOOL} again with the same name.`,
	changeWithoutDetails: () =>
		`The user wants to change something but did not say what. Ask them what to change, then call ${GOAL_DRAFT_TOOL} again with the same name.`,
	saveOnly: (path: string) =>
		`Saved the draft in ${path}. A Goal can only be started from the interactive Pi screen, so nothing was started.`,
	invalid: (reason: string) =>
		`The draft cannot be used: ${reason} Fix ordinary draft errors and call ${GOAL_DRAFT_TOOL} again. If a requested constraint is unsupported, explain it and ask the user; do not weaken it or keep retrying.`,
	refused: (reason: string) =>
		`The Goal could not be prepared: ${reason} Fix the draft if you can and call ${GOAL_DRAFT_TOOL} again; otherwise tell the user why in plain words. Never weaken a spending or scope constraint to make it run.`,
};

export function goalDraftGuidelines(approvalRequired = goalApprovalRequired()): string[] {
	return approvalRequired ? [...GOAL_DRAFT_GUIDELINES] : GOAL_DRAFT_GUIDELINES.map(line => line === GOAL_DRAFT_CONFIRM_GUIDELINE
		? "Approval is optional: the tool shows the user the summary and starts the Goal without waiting. Do not ask the user to press Run or to approve it. If they ask for changes, revise and call it again with the same name."
		: line);
}

export function goalControlGuidelines(approvalRequired = goalApprovalRequired()): string[] {
	return approvalRequired ? [...GOAL_CONTROL_GUIDELINES] : [
		`Use ${GOAL_CONTROL_TOOL} to pause, stop or continue a Goal when the user asks, or when it is needed to finish work the user already asked for, and to open the review of a check that waits for the user. Approval is optional: pause, stop and continue act at once without a dialog.`,
		"pause finishes the model request in progress and then stops; stop (cancel) stops at once; continue resumes a paused Goal in this session, or starts it again from where it stopped when it cannot resume; judge opens the review of a check that waits for the user (only the user can judge it).",
		...GOAL_CONTROL_GUIDELINES.slice(2),
	];
}

const GOAL_DRAFT_CONFIRM_GUIDELINE =
	"The tool asks the user to confirm in a dialog; you cannot confirm for them. If they ask for changes, revise and call it again with the same name.";

export const GOAL_DRAFT_GUIDELINES = [
	`Use ${GOAL_DRAFT_TOOL} when the user wants Pi to keep working until something is verifiably done (for example "make these tests pass", "as a Goal"), or when /workflow goal create asks you to.`,
	"Before calling it, look at the project: find a real check (prefer a command running the relevant tests) and the exact files to change or create (not directories). Ask the user only if something essential is missing.",
	"Files a command check names are protected automatically; list other files the work must not touch in protect. Protection grants no model reads. Explicitly list required existing read-only inputs in references; references may be used without changes.",
	GOAL_DRAFT_CONFIRM_GUIDELINE,
	"Explain your choices and the outcome to the user in their language, in plain words, without JSON or internal field names.",
];

export const GOAL_CONTROL_GUIDELINES = [
	`Use ${GOAL_CONTROL_TOOL} when the user asks in plain words to pause, stop, continue or review a Goal. The tool asks the user to confirm; you cannot confirm for them.`,
	"pause finishes the model request in progress and then stops; stop (cancel) stops at once; continue resumes a paused Goal in this session, or starts it again from where it stopped when it cannot resume (the user confirms again); judge opens the review of a check that waits for the user.",
	"Leave goal empty when the user means the only Goal that fits; the tool asks the user to choose when several fit.",
	"Tell the user the outcome in their language, in plain words.",
];

export const GOAL_CONTROL_TOOL_PARAMETERS = {
	type: "object",
	additionalProperties: false,
	properties: {
		action: {
			type: "string",
			enum: ["pause", "stop", "continue", "judge"],
			description: "pause: finish the current model request, then stop. stop: stop now. continue: resume, or start again from where it stopped. judge: review a check waiting for the user.",
		},
		goal: {
			type: "string",
			description: "The Goal's run ID or its name. Leave empty for the only Goal that fits.",
		},
	},
	required: ["action"],
} as const;
