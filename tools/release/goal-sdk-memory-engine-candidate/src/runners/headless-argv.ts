import { fileURLToPath } from "node:url";
import { buildAgentSystemPrompt, type AgentDefinition } from "../agents.ts";
import type { AgentScope, ThinkingLevel, ToolResultBudgetInput } from "../core/constants.ts";
import { headlessBootstrapArgv, type HeadlessBootstrapV1 } from "../headless-bootstrap.ts";
import { normalizeToolResultBudget } from "./tool-result-budget.ts";
import type { ResultMetadata } from "../artifacts/result.ts";
import { TOOL_RESULT_BUDGET_ENV } from "./tool-result-budget.ts";

/** Before Node starts: no ambient credentials, NODE_OPTIONS, preload or proxy env. */
export function memoryBootstrapEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const result: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", HOME: "/var/empty", LANG: "C", LC_ALL: "C", PI_OFFLINE: "1" };
	for (const name of ["PI_SUBAGENT_DURABLE_WORKER_BINDING_JSON", ...Object.values(TOOL_RESULT_BUDGET_ENV)]) {
		const descriptor = Object.getOwnPropertyDescriptor(source, name);
		if (descriptor === undefined) continue;
		if (!("value" in descriptor) || typeof descriptor.value !== "string" || descriptor.value.includes("\0"))
			throw new Error("Memory bootstrap requires original string-only owned environment fields");
		result[name] = descriptor.value;
	}
	return result;
}

/** Memory bootstrap never resumes or enumerates the host SDK session store. */
export function memoryBootstrapSessionMetadata(sessionId: string | undefined): Partial<ResultMetadata> {
	return sessionId === undefined ? { session: { requested: false, disposition: "ephemeral" } }
		: { sessionId, session: { id: sessionId, requested: true, disposition: "ephemeral" } };
}

/** Pure argv projection shared by the actual runner and isolated DATA tests. */
export interface HeadlessArgvOptions {
	agent: string;
	task: string;
	roleContext?: string;
	agentScope?: AgentScope;
	confirmProjectAgents?: boolean;
	piCommand?: string;
	headlessBootstrap?: HeadlessBootstrapV1;
	sessionId?: string;
	model?: string;
	thinking?: ThinkingLevel;
	tools?: string[];
	systemPrompt?: string;
	skills?: string[];
	extensions?: string[];
	noExtensions?: boolean;
	agentDefinition?: AgentDefinition;
	toolResultBudget?: ToolResultBudgetInput;
}

function buildPrompt(options: HeadlessArgvOptions): string {
	if (options.systemPrompt !== undefined) return options.task;
	const sections = [
		`You are the Pi subagent named ${JSON.stringify(options.agent)}.`,
		options.roleContext ? `Role context:\n${options.roleContext}` : undefined,
		options.agentScope ? `Agent scope: ${options.agentScope}` : undefined,
		options.confirmProjectAgents === undefined
			? undefined
			: `confirmProjectAgents: ${String(options.confirmProjectAgents)}`,
		`Task:\n${options.task}`,
	];
	return sections
		.filter((section): section is string => section !== undefined)
		.join("\n\n");
}

export function buildPiArgv(
	options: HeadlessArgvOptions,
): readonly [string, ...string[]] {
	const argv: string[] = [
		options.piCommand ?? "pi",
		"--mode",
		"json",
		"--print",
	];
	if (options.sessionId !== undefined) {
		argv.push("--session-id", options.sessionId);
	} else {
		argv.push("--no-session");
	}
	argv.push("--no-context-files", "--exclude-tools", "subagent");
	const model = options.model ?? options.agentDefinition?.model;
	const thinking = options.thinking ?? options.agentDefinition?.thinking;
	const tools = options.tools ?? options.agentDefinition?.tools;
	const agentSystemPrompt =
		options.systemPrompt !== undefined
			? undefined
			: options.agentDefinition === undefined
				? undefined
				: buildAgentSystemPrompt(options.agentDefinition);

	if (options.systemPrompt !== undefined) {
		argv.push("--system-prompt", options.systemPrompt);
	} else if (agentSystemPrompt !== undefined) {
		argv.push(
			options.agentDefinition?.systemPromptMode === "replace"
				? "--system-prompt"
				: "--append-system-prompt",
			agentSystemPrompt,
		);
	}
	if (model !== undefined) argv.push("--model", model);
	if (thinking !== undefined) argv.push("--thinking", thinking);
	if (tools !== undefined && tools.length > 0)
		argv.push("--tools", tools.join(","));
	else if (tools !== undefined) argv.push("--no-tools");
	if (options.skills !== undefined && options.skills.length === 0)
		argv.push("--no-skills");
	else for (const skill of options.skills ?? []) argv.push("--skill", skill);
	if (
		options.noExtensions === true ||
		(options.extensions !== undefined && options.extensions.length === 0)
	)
		argv.push("--no-extensions");
	for (const extension of options.extensions ?? [])
		argv.push("--extension", extension);
	if (normalizeToolResultBudget(options.toolResultBudget).budget !== undefined)
		argv.push("--extension", toolResultBudgetExtensionPath());
	argv.push(buildPrompt(options));
	if (options.headlessBootstrap !== undefined) {
		if (options.piCommand !== undefined) throw new Error("Headless bootstrap cannot combine a piCommand override");
		return headlessBootstrapArgv(options.headlessBootstrap, argv.slice(1));
	}
	return argv as [string, ...string[]];
}

export function toolResultBudgetExtensionPath(): string {
	return fileURLToPath(
		new URL("./tool-result-budget-extension.ts", import.meta.url),
	);
}

