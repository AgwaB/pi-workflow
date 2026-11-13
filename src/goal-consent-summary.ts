/**
 * Human-readable consent summaries. The consent itself stays bound to the full
 * preview object; these summaries say in plain language what a person agrees
 * to, on one screen above the choices.
 */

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
const MAX_CRITERIA = 6;

export const GOAL_CONSENT_TITLE = "Run this Goal?";
export const GOAL_CONSENT_RUN = "Run this Goal";
export const GOAL_CONSENT_CHANGE = "Change something";
export const GOAL_CONSENT_APPLY_EXCEPTION = "Apply this profile exception";
export const GOAL_CONSENT_DETAILS = "Show full details";
export const GOAL_CONSENT_CANCEL = "Cancel";

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();
const clip = (value: string, width = lineWidth): string =>
	value.length <= width ? value : `${value.slice(0, width - 1)}…`;

/** A cost cap in micros (millionths of a dollar) as dollars: $0.50, $0.0025. */
export function formatCostCap(micros: number): string {
	const dollars = micros / 1_000_000;
	const fixed = dollars.toFixed(6).replace(/0+$/u, "");
	const [whole, fraction = ""] = fixed.split(".");
	return `$${whole}.${fraction.padEnd(2, "0")}`;
}

/** Wrap prose to at most `lines` lines of `width`, marking the cut. */
function wrap(value: string, width: number, lines: number, indent: string): string[] {
	const words = oneLine(value).split(" ").filter(Boolean);
	const out: string[] = [];
	let current = "";
	for (const word of words) {
		if (current && current.length + 1 + word.length > width) {
			out.push(current);
			current = word;
		} else current = current ? `${current} ${word}` : word;
	}
	if (current) out.push(current);
	if (out.length > lines) {
		out.length = lines;
		out[lines - 1] = clip(`${out[lines - 1]} …`, width);
	}
	return out.map((line, index) => (index === 0 ? line : `${indent}${line}`));
}

const EFFECT_LABELS: Record<string, string> = {
	read: "read",
	"candidate-write": "write in a separate candidate copy",
	verify: "verify",
	"origin-apply": "apply verified changes to your working tree",
	"workflow-create": "run declared child workflows",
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
function para(value: string, indent = "  ", lines = 3): string[] {
	return wrap(value, lineWidth - indent.length, lines, indent).map((line, index) => (index === 0 ? `${indent}${line}` : line));
}

/** A bullet whose continuation lines align under its text. */
function bullet(value: string, lines = 3): string[] {
	return wrap(value, lineWidth - 6, lines, "      ").map((line, index) => (index === 0 ? `    • ${line}` : line));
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
		const argv = Array.isArray(config.argv) ? config.argv.map(String).join(" ") : "";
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
		return `The result is exactly ${clip(JSON.stringify(config.expected) ?? "", 80)}`;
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

function pathLines(paths: readonly string[], none: string, max = 5): string[] {
	if (!paths.length) return bullet(none);
	return [...paths.slice(0, max).flatMap((path) => bullet(path, 1)),
		...(paths.length > max ? bullet(`and ${paths.length - max} more`) : [])];
}

function executionConsent(preview: unknown): string {
	if (!isRecord(preview) || !isRecord(preview.definition) || !isRecord(preview.definition.goal))
		return "This Goal could not be summarized, so it should not be started. Cancel and check the definition.";
	const definition = preview.definition;
	const goal = definition.goal as Json;
	const lines: string[] = ["", clip(`  ${text(definition.name) || "Goal"}`), ...para(text(goal.objective))];
	const target = runTarget(preview);
	if (target) lines.push(...para(`This time: ${target}`, "  ", 2));
	const criteria = Array.isArray(goal.criteria) ? goal.criteria : [];
	lines.push("", criteria.length > 1 ? "  Finished when all of these hold" : "  Finished when");
	for (const criterion of criteria.slice(0, MAX_CRITERIA)) lines.push(...bullet(criterionSentence(criterion), 2));
	if (criteria.length > MAX_CRITERIA) lines.push(...bullet(`and ${criteria.length - MAX_CRITERIA} more checks`));
	const authority = isRecord(goal.authority) ? goal.authority : {};
	const allowed = Array.isArray(authority.allowedPaths) ? authority.allowedPaths.map(String) : [];
	const protectedPaths = Array.isArray(authority.protectedPaths) ? authority.protectedPaths.map(String) : [];
	const effects = Array.isArray(authority.allowedEffects) ? authority.allowedEffects.map(String) : [];
	const writes = effects.includes("candidate-write");
	lines.push("", "  What it may change", ...pathLines(writes ? allowed : [], "No files"));
	if (protectedPaths.length) lines.push("  What it never changes", ...pathLines(protectedPaths, "Nothing listed"));
	lines.push("", "  When it succeeds");
	if (!writes) lines.push(...bullet("Nothing is written; it only reads and checks."));
	else if (effects.includes("origin-apply"))
		lines.push(...bullet("The checked changes are copied into your files. If those files changed in the meantime, nothing is copied.", 2));
	else lines.push(...bullet("Your files are not changed; the result stays in a separate copy.", 2));
	const workflows = Array.isArray(preview.workflows) ? preview.workflows.filter(isRecord) : [];
	if (workflows.length) {
		lines.push("", "  Other workflows it may run");
		for (const child of workflows.slice(0, 4)) {
			const childDefinition = isRecord(child.definition) ? child.definition : {};
			lines.push(...bullet(`${text(child.id)}: ${"goal" in childDefinition ? "a Goal" : "a workflow"} (${text(childDefinition.name) || text(child.uses)})`, 1));
		}
		if (workflows.length > 4) lines.push(...bullet(`and ${workflows.length - 4} more`));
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
		lines.push(...bullet("It cannot publish, deploy, or read your credentials."));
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
	lines.push("", ...para("Once started, it keeps working without asking again until the checks pass or a limit is reached.", "  ", 2));
	return lines.join("\n");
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
		clip(`Run: ${text(preview.runId)}`),
		clip(`Task: ${text(target.materializedTaskId) || text(target.template)}${text(scope.role) ? ` (${text(scope.role)})` : ""}`),
		clip(`Change: ${runtime(preview.oldRuntime)} → ${runtime(preview.newRuntime)}`),
		clip(`Reason: ${oneLine(text(preview.reason))}`),
		"Only this task changes; saved profiles, other tasks and shared limits stay as they are.",
	].join("\n");
}

export function isGoalProfileExceptionPreview(preview: unknown): boolean {
	return isRecord(preview) && preview.schema === "workflow-goal-profile-exception-preview-v1";
}
