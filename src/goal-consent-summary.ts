/**
 * Human-readable consent summaries. The consent itself stays bound to the full
 * preview object; these summaries say in plain language what a person agrees
 * to. Long summaries scroll in the same dialog; authority is never omitted.
 */
import { describeGoalProviderExtension, describeGoalProviderProvenance, goalHostModelCost } from "./goal-provider-extension.js";
import { codeToolsConsentLines, isCodeToolsLiveSpec } from "./goal-execution-code-tools-contract.js";
import { goalRequestCostBoundMicros } from "./goal-cost-bound.js";
import { SCIENCE_MINIMUM_ALLOCATION, type ScienceStructure } from "./goal-execution-science-request-plan.js";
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
export const GOAL_CONSENT_RUN = "Run";
export const GOAL_CONSENT_CHANGE = "Change";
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

/** Paid trial requests can never exceed the campaign ceiling nor the whole-Goal request ceiling. */
const paidRequestBound = (campaignRequests: number, limits: unknown): number =>
	isRecord(limits) && typeof limits.requests === "number" ? Math.min(campaignRequests, limits.requests) : campaignRequests;
/** IH: paid-trial cost bound on the consent: request bound x the most expensive single request
 * (goal-cost-bound.ts: prompt bytes + framing allowance at the highest input/cache-write price, output
 * tokens incl. thinking at the highest output price), rounded up to whole cents. The paid lane checks the same
 * per-request bound. Unknown or zero price: shown as unknown and paid requests are refused. */
function paidCostBound(plan: { maxPromptBytes: number; profiles: readonly { provider: string; model: string }[] },
	requests: number, outputTokens: number): string {
	let worst = 0;
	for (const profile of plan.profiles) {
		const bound = goalRequestCostBoundMicros(goalHostModelCost(profile.provider, profile.model), plan.maxPromptBytes, outputTokens);
		if (bound === undefined) return `paid trial cost unknown (no usable list price for ${profile.provider}/${profile.model}); paid trial requests will be refused`;
		worst = Math.max(worst, bound);
	}
	return `estimated paid-trial cost at most ${formatCostCap(Math.ceil(requests * worst / 10_000) * 10_000)} ` +
		"(worst case: every allowed request at full size; an estimate, not a cap)";
}

/** IJ: requests the sealed request plan will contain: profiles x tasks x structures x repetitions x the
 * structure's built-in role requests (goal-execution-science-request-plan.ts SCIENCE_MINIMUM_ALLOCATION;
 * the definition carries no allocation override). */
function plannedPaidRequests(plan: { profiles: readonly unknown[]; tasks: readonly unknown[]; structures: readonly string[]; repetitions: number }): number {
	const perTrial = plan.structures.reduce((sum, structure) =>
		sum + (SCIENCE_MINIMUM_ALLOCATION[structure as ScienceStructure] ?? []).reduce((n, role) => n + role.requests, 0), 0);
	return plan.profiles.length * plan.tasks.length * perTrial * plan.repetitions;
}
/** "2 planned (up to 15 if the model needs more)"; the ceiling alone when the plan already reaches it. */
const plannedPaidLine = (planned: number, ceiling: number): string => planned > 0 && planned < ceiling
	? `${planned} planned (up to ${ceiling} if the model needs more)` : `${count(ceiling, "request")} planned at most`;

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
	"request-benchmark": "send paid model requests within the request ceiling",
};


const size = (bytes: number): string => bytes >= 1 << 20 && bytes % (1 << 20) === 0 ? `${bytes / (1 << 20)} MiB`
	: bytes >= 1024 && bytes % 1024 === 0 ? `${bytes / 1024} KiB` : `${bytes} bytes`;
const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;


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
	return [...bullet(`work: ${usual}`, 1), ...roles.filter((role) => role.runtime !== usual)
		.flatMap((role) => bullet(`${role.role.toLowerCase()}: ${role.runtime}`, 1))];
}

function pathLines(paths: readonly string[], none: string): string[] {
	return paths.length ? paths.flatMap((path) => bullet(/\s/u.test(path) ? JSON.stringify(path) : path)) : bullet(none);
}

/** IH: the heading of the safety section; the runtime checks the execution consent view shows it. */
export const GOAL_CONSENT_SAFETY_HEADING = "  Safety";

/** "<ext>@<ver> (identity <id>)" from the provider-extension description, as "sign-in: <ext>@<ver> (<id>)". */
function signInLine(declared: readonly string[]): string | undefined {
	const providerLine = describeGoalProviderExtension(declared), provenanceLine = describeGoalProviderProvenance(declared);
	const provenanceRefusal = provenanceLine?.startsWith("Provenance: refused") ? provenanceLine.replace(/^Provenance: refused\s*(?:—\s*)?/, "") : undefined;
	if (providerLine === undefined) return provenanceRefusal === undefined ? undefined : `sign-in: refused — ${provenanceRefusal}; paid requests cannot run`;
	if (providerLine.startsWith("Provider extension: refused"))
		return `sign-in: ${providerLine.replace(/^Provider extension: /, "")}`;
	const pin = providerLine.replace(/^Provider extension: /, "").replace(/\(identity /, "(");
	return provenanceRefusal !== undefined ? `sign-in: ${pin} — refused: ${provenanceRefusal}`
		: `sign-in: ${pin}, credentials never read`;
}

/** First line: "<title>; <request>" without repeating the title or the request. */
function headline(name: string, objective: string, target: string): string[] {
	const request = oneLine(objective || target).trim();
	const first = !name ? request : !request || request.startsWith(name) ? request || name : `${name}; ${request}`;
	const lines = para(first);
	if (target && !oneLine(objective).includes(target.trim())) lines.push(...para(`This time: ${oneLine(target)}`));
	return lines;
}

function executionConsent(preview: unknown): string {
	if (!isRecord(preview) || !isRecord(preview.definition) || !isRecord(preview.definition.goal))
		return "This Goal could not be summarized, so it should not be started. Cancel and check the definition.";
	const definition = preview.definition;
	const goal = definition.goal as Json;
	const lines: string[] = ["", ...headline(text(definition.name), text(goal.objective), runTarget(preview))];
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
	const references = Array.isArray(authority.referencePaths) ? authority.referencePaths.map(String) : [];
	lines.push("", "  May change", ...pathLines(writes ? allowed : [], "No files"));
	if (references.length) lines.push("", "  May read (never changes)", ...pathLines(references, "None"));
	if (protectedPaths.length) lines.push("", "  Never changes (this does not allow reading them)", ...pathLines(protectedPaths, "Nothing listed"));
	const limits = isRecord(goal.limits) ? goal.limits : {};
	const defaults = isRecord(definition.defaults) ? definition.defaults : {};
	const plan = execution?.requestPlan, limit = execution?.limits;
	if (plan && "kind" in plan) {
		const liveCodeTools = isCodeToolsLiveSpec(plan.host);
		lines.push("", liveCodeTools ? "  Code tools (paid, qualified binding)" : "  Code tools (offline review only)", ...bullet(`${plan.profile.provider}/${plan.profile.model}, thinking ${plan.profile.effort}; ${plan.structure}; approval ${plan.approvalId}.`),
			...bullet(`Root request ceiling ${text(String(limits.requests ?? "unsealed"))}; campaign ceiling ${limit!.campaignRequests}; protected headroom ${plan.goalHeadroomRequests}; run deadline ${timeLimit(limit!.jobTimeoutMs)}.`),
			...bullet(`Image ${execution!.imageId}; candidate manifest ${plan.task.candidateManifestSha256}; answer schema ${plan.task.answerSchemaSha256}.`),
			...(plan.host ? bullet(`Helper ${plan.host.helperSha256}; tool schema ${plan.host.toolSha256}; binding ${plan.host.binding}.`) : []),
			"", GOAL_CONSENT_SAFETY_HEADING, ...codeToolsConsentLines(plan, plan.host).flatMap(line => bullet(line)),
			"", ...para(liveCodeTools ? "Paid model turns run only after this consent, within the request ceiling above; UNKNOWN stops without retry."
				: "This is a review preview, not permission to start a Goal. Cancel; no paid path is enabled."));
		return lines.join("\n");
	}
	const paidRequests = plan && limit ? paidRequestBound(limit.campaignRequests, goal.limits) : 0;
	// Models: work model(s), paid trials (smoke label once), sign-in.
	lines.push("", "  Models", ...modelLines(preview.profile));
	if (execution?.mode === "offline-only")
		lines.push(...bullet("trials: offline only — responses are synthetic, no paid trial requests, cannot be upgraded to paid"));
	else if (plan && limit)
		lines.push(...bullet(`paid trials${plan.mode === "smoke" ? " (smoke test, not scientific)" : ""}: ` +
			`${plan.profiles.map(p => `${p.provider}/${p.model}, thinking ${p.effort}`).join("; ")}; ` +
			`up to ${limit.outputTokensPerRequest} output tokens each; ${plannedPaidLine(plannedPaidRequests(plan), paidRequests)}`));
	else if (execution) lines.push(...bullet("paid trials: none planned (no paid trial requests will be sent)"));
	{
		// IJ: the sign-in extension is resolved for the work models AND the paid-trial models (a paid trial
		// model served by a provider extension must name it even when the work model is a stock provider).
		const declared = [...new Set([...(isRecord(preview.profile) && Array.isArray(preview.profile.roles)
			? preview.profile.roles.filter(isRecord).map((role) => text(role.model)).filter(Boolean) : []),
			...(execution?.mode !== "offline-only" && plan ? plan.profiles.map(p => `${p.provider}/${p.model}`) : [])])];
		const line = signInLine(declared);
		if (line) lines.push(...bullet(line, 1));
	}
	// Limits: one request count, tries, cost (paid estimate is not a cap; never contradicted).
	const tries = typeof preview.generationLimit === "number" ? `up to ${preview.generationLimit} ${preview.generationLimit === 1 ? "try" : "tries"}` : "no limit on tries";
	lines.push("", "  Limits");
	lines.push(...bullet(typeof limits.requests === "number"
		? `up to ${count(limits.requests, "model request")} in total (the model sees how many remain)` : "no limit on model requests"));
	lines.push(...bullet(tries));
	const paidCost = plan && limit ? paidCostBound(plan, paidRequests, limit.outputTokensPerRequest) : undefined;
	if (typeof limits.costMicros === "number") lines.push(...bullet(`estimated cost limit ${formatCostCap(limits.costMicros)}`));
	if (paidCost !== undefined) lines.push(...bullet(paidCost));
	if (typeof limits.costMicros !== "number") lines.push(...bullet(paidCost !== undefined ? "no overall cost limit for the work model" : "no cost limit"));
	if (defaults.fast === "on") lines.push(...bullet("fast: every request asks for priority processing (costs more)"));
	// Safety: where it runs and what happens to your files.
	lines.push("", GOAL_CONSENT_SAFETY_HEADING);
	if (execution) lines.push(...bullet("runs in a pinned container with no network, no host shell and no credentials; only copied inputs"));
	if (!writes) lines.push(...bullet("nothing is written; it only reads and checks"));
	else if (effects.includes("origin-apply"))
		lines.push(...bullet("when the checks pass, the changes are copied into your files (Pi stops on conflicting edits; files already copied stay changed)", 2));
	else lines.push(...bullet("your files stay unchanged (results in a copy)", 2));
	if (execution?.outputPaths) lines.push(...bullet(`run records are written only to: ${[...execution.outputPaths].join(", ")}`));
	const exclusions = Array.isArray(preview.exclusions) ? preview.exclusions.map(String) : [];
	if (exclusions.includes("deployment") || exclusions.includes("credentials"))
		lines.push(...bullet(execution ? "no publishing or deployment; workers never see credentials" : "no publishing, deployment or credential access"));
	const workflows = Array.isArray(preview.workflows) ? preview.workflows.filter(isRecord) : [];
	if (workflows.length) {
		lines.push("", "  Other workflows it may run");
		for (const child of workflows) lines.push(...childConsentLines(child));
	}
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
	lines.push("", ...para(execution?.mode === "offline-only"
		? "Once started it keeps working within these limits and never sends paid trial requests. Pause or cancel any time."
		: plan
			? "Once started it keeps working without asking again, paid trials included, until the checks pass or a limit is reached. Anything outside what is listed here is refused, not asked. Pause or cancel any time."
			: "Once started it keeps working without asking again until the checks pass or a limit is reached. Pause or cancel any time.", "  ", 2));
	if (execution && limit) {
		// Technical details, last: for review; not needed to decide.
		lines.push("", "  Details",
			...bullet(`container image ${execution.imageId.replace(/^(sha256:[0-9a-f]{12})[0-9a-f]*$/u, "$1…")}; plan ${execution.planPath}, runner ${execution.runnerPath}, offline check ${execution.offlineTestPath}`),
			...bullet(`up to ${count(limit.jobs, "job")} of ${timeLimit(limit.jobTimeoutMs)}; ${limit.memoryMiB} MiB memory, ${limit.pids} processes, ${limit.scratchMiB} MiB temporary space; ` +
				`inputs up to ${size(limit.inputBytes)}, outputs up to ${size(limit.outputBytes)}; no image pull, no Docker socket`),
			...bullet(`trial ceilings: ${count(limit.campaignRequests, "request")}, ${limit.outputTokensPerRequest} output tokens per request, concurrency ${limit.campaignConcurrency}, ${count(limit.trials, "trial")}; they never raise the Goal's limits`),
			...(plan ? bullet(`paid trial inputs (pinned): ${plan.sources.map(s => s.path).join(", ")}; ${count(plan.tasks.length, "task")}, structure ${plan.structures.join("/")}, ${count(plan.repetitions, "repetition")}`) : []),
			...(plan ? bullet(`requests are counted per HTTP send, or per model stream call when the provider uses its own transport`) : []),
			...(execution.mode === "offline-only" ? bullet("offline only: no trial credential access; this does not complete the paid comparison. " +
				"Ordinary Goal planning and checking requests still use your configured model within the Goal's request limit") : []),
			...(execution.outputPaths ? bullet("run records: each file at most 8192 bytes, all copies within the declared output budget; " +
				"uncertain writes stop without replay; this is not publishing or deployment") : []));
	}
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
