/**
 * Human-readable consent summaries. The consent itself stays bound to the full
 * preview object; these summaries say in plain language what a person agrees
 * to. Long summaries scroll in the same dialog; authority is never omitted.
 */
import { sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { parseGoalExecutionAuthority, type GoalExecutionAuthority } from "./goal-execution-policy.js";

const LINE_WIDTH = 160;
const MIN_WIDTH = 60;
/** The width the current formatter call wraps to (see withWidth). */
let lineWidth = LINE_WIDTH;

/**
 * Run a formatter at a terminal width: text pre-wrapped wider than the
 * terminal would be wrapped a second time by Pi, losing the hanging indents.
 */
function withWidth<T>(width: number | undefined, format: () => T): T {
	const previous = lineWidth;
	lineWidth = Math.max(MIN_WIDTH, Math.min(LINE_WIDTH, Math.floor(width ?? LINE_WIDTH)));
	try { return format(); } finally { lineWidth = previous; }
}
export const GOAL_CONSENT_TITLE = "Run this Goal?";
export const GOAL_CONSENT_RUN = "Run this Goal";
export const GOAL_CONSENT_CHANGE = "Change something";
export const GOAL_CONSENT_APPLY_EXCEPTION = "Apply this profile exception";
export const GOAL_CONSENT_CANCEL = "Cancel";

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const oneLine = (value: string): string => stripTerminalSequences(value);

/** A cost cap in micros (millionths of a dollar) as dollars: $0.50, $0.0025. */
export function formatCostCap(micros: number): string {
	const dollars = micros / 1_000_000;
	const fixed = dollars.toFixed(6).replace(/0+$/u, "");
	const [whole, fraction = ""] = fixed.split(".");
	return `$${whole}.${fraction.padEnd(2, "0")}`;
}

/** Keep literal spaces as well as characters: ordinary word wrapping trims boundary whitespace. */
export function wrapGoalConsentText(value: string, width: number): string[] {
	width = Math.max(2, width);
	return stripTerminalSequences(value).split("\n").flatMap((source) => {
		const out: string[] = [];
		let remaining = source;
		while (visibleWidth(remaining) > width) {
			let chunk = sliceByColumn(remaining, 0, width, true);
			const space = chunk.lastIndexOf(" ");
			if (space > 0) chunk = chunk.slice(0, space + 1);
			if (!chunk.length) break;
			out.push(chunk);
			remaining = remaining.slice(chunk.length);
		}
		out.push(remaining);
		return out;
	});
}

function wrap(value: string, width: number, indent: string): string[] {
	return wrapGoalConsentText(value, width).map((line, index) => index === 0 ? line : `${indent}${line}`);
}

const EFFECT_LABELS: Record<string, string> = {
	read: "read",
	"candidate-write": "write in a separate candidate copy",
	verify: "verify",
	"origin-apply": "apply verified changes to your working tree",
	"workflow-create": "run declared child workflows",
	"execute-offline": "run fixed offline Python jobs in a restricted container",
	"request-benchmark": "ask you for a separate exact paid-trial approval",
};

/** Plain-language effects; running child workflows is listed only when some are declared. */
export function describeGoalEffects(effects: readonly string[], hasChildWorkflows: boolean): string {
	return effects
		.filter((effect) => effect !== "workflow-create" || hasChildWorkflows)
		.map((effect) => EFFECT_LABELS[effect] ?? effect)
		.join(", ");
}

/** One-screen summary of a Goal execution preview, in plain language. */
export function formatGoalExecutionConsent(preview: unknown, width?: number): string {
	return withWidth(width, () => executionConsent(preview));
}

/** Prose under a two-space indent, wrapped to the current width. */
function para(value: string, indent = "  ", _lines?: number): string[] {
	return wrap(value, lineWidth - indent.length, indent).map((line, index) => (index === 0 ? `${indent}${line}` : line));
}

/** A bullet whose continuation lines align under its text. */
function bullet(value: string, _lines?: number): string[] {
	return wrap(value, lineWidth - 6, "      ").map((line, index) => (index === 0 ? `    • ${line}` : line));
}

function timeLimit(ms: unknown): string {
	const value = typeof ms === "number" && Number.isFinite(ms) ? ms : 120_000;
	return value >= 60_000 && value % 60_000 === 0 ? `${value / 60_000} min` : `${Math.round(value / 1000)} s`;
}

/** What has to hold for one criterion, as a sentence. */
function criterionSentence(criterion: unknown): string {
	if (!isRecord(criterion) || !isRecord(criterion.verifier)) return "(a check that could not be read)";
	const verifier = criterion.verifier;
	const config = isRecord(verifier.config) ? verifier.config : {};
	if (verifier.producerId === "command-exit-v1") {
		const argv = Array.isArray(config.argv) ? config.argv.map((part) => {
			const arg = String(part);
			return /^[A-Za-z0-9_./=:@+-]+$/u.test(arg) ? arg : JSON.stringify(arg);
		}).join(" ") : "";
		const cwd = text(config.cwd) ? ` (in ${text(config.cwd)})` : "";
		return `\`${argv}\`${cwd} succeeds. It runs in a sandbox, on a copy of your files, for up to ${timeLimit(config.timeoutMs)}.`;
	}
	if (verifier.kind === "model-rubric") {
		const rubric = isRecord(config.rubric) ? config.rubric : {};
		return `A model judges that: ${oneLine(text(rubric.instruction) || text(rubric.statement))}`;
	}
	if (verifier.kind === "human") {
		const condition = isRecord(config.condition) ? Object.values(config.condition).map(String).join("; ") : "";
		return `You accept that: ${oneLine(condition) || "the result is acceptable"}`;
	}
	if (verifier.producerId === "json-exact-value-v1")
		return `The result is exactly ${JSON.stringify(config.expected) ?? ""}`;
	return `A check (${text(verifier.kind) || "unknown"}) passes.`;
}

const ROLE_NAMES: Record<string, string> = {
	planning: "Planning",
	"research-execution": "Work",
	synthesis: "Summary",
	verification: "Checking",
	"final-judgment": "Final judgment",
};

function modelLines(profile: unknown): string[] {
	if (!isRecord(profile) || !Array.isArray(profile.roles)) return bullet("Unknown");
	const roles = profile.roles.filter(isRecord).map((role) => ({
		role: ROLE_NAMES[text(role.role)] ?? text(role.role),
		runtime: `${text(role.model)}, thinking ${text(role.thinking) || "default"}`,
	}));
	const counts = new Map<string, number>();
	for (const role of roles) counts.set(role.runtime, (counts.get(role.runtime) ?? 0) + 1);
	const usual = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
	if (!usual) return bullet("Unknown");
	return [...bullet(usual, 1), ...roles.filter((role) => role.runtime !== usual)
		.flatMap((role) => bullet(`${role.role} uses ${role.runtime}`, 1))];
}

function pathLines(paths: readonly string[], none: string): string[] {
	return paths.length ? paths.flatMap((path) => bullet(/\s/u.test(path) ? JSON.stringify(path) : path)) : bullet(none);
}

function executionConsent(preview: unknown): string {
	if (!isRecord(preview) || !isRecord(preview.definition) || !isRecord(preview.definition.goal))
		return "This Goal could not be summarized, so it should not be started. Cancel and check the definition.";
	const definition = preview.definition;
	const goal = definition.goal as Json;
	const lines: string[] = ["", ...para(text(definition.name) || "Goal"), ...para(text(goal.objective))];
	const target = runTarget(preview);
	if (target) lines.push(...para(`This time: ${target}`, "  ", 2));
	const criteria = Array.isArray(goal.criteria) ? goal.criteria : [];
	lines.push("", criteria.length > 1 ? "  Finished when all of these hold" : "  Finished when");
	for (const criterion of criteria) lines.push(...bullet(criterionSentence(criterion)));
	const authority = isRecord(goal.authority) ? goal.authority : {};
	const allowed = Array.isArray(authority.allowedPaths) ? authority.allowedPaths.map(String) : [];
	const protectedPaths = Array.isArray(authority.protectedPaths) ? authority.protectedPaths.map(String) : [];
	const effects = Array.isArray(authority.allowedEffects) ? authority.allowedEffects.map(String) : [];
	const writes = effects.includes("candidate-write");
	let execution: GoalExecutionAuthority | undefined;
	if (Object.hasOwn(authority, "execution")) {
		try { execution = parseGoalExecutionAuthority(authority.execution, allowed); }
		catch { return "This Goal's execution authority could not be summarized. Cancel and check the definition."; }
	}
	const references = Array.isArray(authority.referencePaths)
		? authority.referencePaths.map(String)
		: [];
	lines.push("", "  What it may change", ...pathLines(writes ? allowed : [], "No files"),
	);
	if (references.length)
		lines.push(
			"",
			"  Read-only reference inputs",
			...pathLines(references, "None"),
		);
	if (protectedPaths.length) lines.push("  What it never changes", ...pathLines(protectedPaths, "Nothing listed"),
			...bullet("Protection alone does not permit reading content."),
		);
	if (execution) {
		const limit = execution.limits;
		lines.push("", "  Restricted execution",
			...bullet(`Installed image: ${execution.imageId}`),
			...bullet(`Plan: ${execution.planPath}; Python runner: ${execution.runnerPath}; offline check: ${execution.offlineTestPath}.`),
			...bullet("Copied, consent-bound inputs only. No host shell, host credentials or Docker socket in the container; no container network. No image pull."),
			...bullet(`Up to ${limit.jobs} jobs, ${timeLimit(limit.jobTimeoutMs)} each; ${limit.memoryMiB} MiB memory, ${limit.pids} processes, ${limit.scratchMiB} MiB temporary space; input ${limit.inputBytes} bytes, output ${limit.outputBytes} bytes.`),
			...bullet(`Campaign ceilings: ${limit.campaignRequests} requests, ${limit.outputTokensPerRequest} output tokens per request, concurrency ${limit.campaignConcurrency}, ${limit.trials} trials. These do not increase the whole Goal's limits.`),
			...bullet("This is NOT approval to spend on trials. Before any paid request, Pi must freeze and show the exact experiment, models, settings, inputs, request/token counts and estimated cost risk, then wait for your separate decision. Changed inputs or pause/cancel revoke that decision."));
	}
	lines.push("", "  When it succeeds");
	if (!writes) lines.push(...bullet("Nothing is written; it only reads and checks."));
	else if (effects.includes("origin-apply"))
		lines.push(...bullet("The checked changes are copied into your files. Pi checks for conflicting edits before copying. If an edit is detected partway through, files already copied stay changed; the rest are not copied.", 2));
	else lines.push(...bullet("Your files are not changed; the result stays in a separate copy.", 2));
	const workflows = Array.isArray(preview.workflows) ? preview.workflows.filter(isRecord) : [];
	if (workflows.length) {
		lines.push("", "  Other workflows it may run");
		for (const child of workflows) lines.push(...childConsentLines(child));
	}
	const limits = isRecord(goal.limits) ? goal.limits : {};
	const defaults = isRecord(definition.defaults) ? definition.defaults : {};
	const tries = typeof preview.generationLimit === "number" ? `${preview.generationLimit} tries` : "unlimited tries";
	const requests = typeof limits.requests === "number" ? `${limits.requests} model requests` : "no limit on model requests";
	const cost = typeof limits.costMicros === "number" ? `Estimated cost limit: ${formatCostCap(limits.costMicros)}.` : "No cost limit.";
	lines.push("", "  Limits", ...bullet(`Up to ${tries} and ${typeof limits.requests === "number" ? requests : `${requests}`}. ${cost}`, 2));
	if (defaults.fast === "on") lines.push(...bullet("Fast: every request asks for priority processing (costs more).", 2));
	const exclusions = Array.isArray(preview.exclusions) ? preview.exclusions.map(String) : [];
	if (exclusions.includes("deployment") || exclusions.includes("credentials"))
		lines.push(...bullet(execution
			? "Publishing and deployment are not authorised. Workers never receive credentials. Only the original host may access a qualified paid transport's credentials, after your separate exact approval."
			: "Publishing, deployment and credential access are not authorised. Only command checks run in a sandbox."));
	lines.push("", "  Models", ...modelLines(preview.profile));
	if (isRecord(preview.recovery)) {
		const recovery = preview.recovery;
		const carried = Array.isArray(recovery.carriedCandidate) ? recovery.carriedCandidate.map(String) : [];
		lines.push("", "  Continues an earlier run",
			...bullet(`Picks up from ${text(recovery.fromRunId)}: its ${recovery.priorGenerations ?? 0} tries and ` +
				`${recovery.priorRequests ?? 0} requests count toward the limits.`, 2),
			...bullet(carried.length ? `Starts from its last changes (${carried.join(", ")}).`
				: text(recovery.candidateNotCarried) ? `Starts from your current files (${oneLine(text(recovery.candidateNotCarried))}).`
					: "Starts from your current files.", 2));
	}
	lines.push("", ...para(execution
		? "It keeps working within these limits, but stops for your separate exact approval before any paid trial. You can pause or cancel."
		: "Once started, it keeps working without asking again until the checks pass or a limit is reached.", "  ", 2));
	return lines.join("\n");
}

function childConsentLines(child: Json): string[] {
	const definition = isRecord(child.definition) ? child.definition : {};
	const lines = bullet(`${text(child.id)}: ${"goal" in definition ? "a Goal" : "a workflow"} (${text(definition.name) || text(child.uses)})`);
	if (isRecord(definition.goal)) {
		const goal = definition.goal;
		lines.push(...bullet(`Its objective: ${text(goal.objective)}`));
		for (const criterion of Array.isArray(goal.criteria) ? goal.criteria : []) lines.push(...bullet(criterionSentence(criterion)));
		const authority = isRecord(goal.authority) ? goal.authority : {};
		const effects = Array.isArray(authority.allowedEffects)
			? authority.allowedEffects.map(String)
			: [];
		for (const [label, values] of [[effects.includes("candidate-write") ? "May change": "Read-only scope", authority.allowedPaths], ["Read-only reference", authority.referencePaths],
			["Must not change (not a read grant)", authority.protectedPaths]] as const)
			for (const path of Array.isArray(values) ? values : []) lines.push(...bullet(`${label}: ${String(path)}`));
		lines.push(...bullet(`May: ${describeGoalEffects(effects, Array.isArray(child.workflows) && child.workflows.length > 0)}`));
	}
	for (const agent of Array.isArray(child.agents) ? child.agents.filter(isRecord) : []) {
		lines.push(...bullet(`${text(agent.name) || "Worker"}: ${text(agent.model) || "inherited model"}, thinking ${text(agent.thinking) || "inherited"}; ` +
			`tools: ${Array.isArray(agent.tools) ? agent.tools.join(", ") : "inherited"}${agent.readOnly === true ? "; read-only" : ""}`));
	}
	for (const nested of Array.isArray(child.workflows) ? child.workflows.filter(isRecord) : []) lines.push(...childConsentLines(nested));
	return lines;
}

function runTarget(preview: Json): string {
	const request = text(preview.request);
	return request.includes("\n\nTarget: ") ? request.slice(request.lastIndexOf("\n\nTarget: ") + 10) : "";
}

/** One-screen summary of a Goal profile-exception preview. */
export function formatGoalProfileExceptionConsent(preview: unknown, width?: number): string {
	return withWidth(width, () => profileExceptionConsent(preview));
}

function profileExceptionConsent(preview: unknown): string {
	if (!isRecord(preview)) return "The preview could not be summarized; open the full details before deciding.";
	const runtime = (value: unknown) =>
		isRecord(value) ? `${text(value.model)} · ${text(value.thinking)}` : "(unknown)";
	const target = isRecord(preview.target) ? preview.target : {};
	const scope = isRecord(preview.scope) ? preview.scope : {};
	return [
		...para(`Goal run: ${text(preview.runId)}`),
		...para(`Work to change: ${text(target.materializedTaskId) || text(target.template)}${text(scope.role) ? ` (${text(scope.role)})` : ""}`),
		...para(`Model: ${runtime(preview.oldRuntime)} → ${runtime(preview.newRuntime)}`),
		...para(`Why: ${oneLine(text(preview.reason))}`),
		"Only this task changes; saved profiles, other tasks and shared limits stay as they are.",
	].join("\n");
}

export function isGoalProfileExceptionPreview(preview: unknown): boolean {
	return isRecord(preview) && preview.schema === "workflow-goal-profile-exception-preview-v1";
}
