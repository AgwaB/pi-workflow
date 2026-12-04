import type {
	CompiledTask,
	CompiledToolProvider,
	WorkflowResourcePolicy,
	WorkflowRunRecord,
	WorkflowLaunchAuthorityGrant,
	WorkflowTaskRunRecord,
	WorkflowToolResultBudgetConfigurationSource,
} from "./types.js";
import {
	cleanupSubagentRun,
	launchSubagentTask,
	prepareSubagentTaskLaunch,
	refreshRunFromSubagentArtifacts,
} from "./subagent-backend.js";
import { isWorkflowStopRequestedError } from "./workflow-stop.js";
import { assertNotProtectedGoalEngineRun } from "./goal-protected-legacy.js";

export type BackendLaunchResult =
	| { kind: "launched" }
	| { kind: "capacity"; message: string; retryAfterMs?: number }
	| { kind: "fatal"; message: string };

export interface PreparedWorkflowTaskLaunch {
	extensions: string[];
	/** Sealed explicit-only discovery; absent preserves legacy additive loading. */
	noExtensions?: true;
	/** Inactive explicit source DATA, sealed into original launch provenance.
	 * No discovery, issuer, auth/physical-release proof or automatic selection. */
	headlessBootstrap?: import("./workflow-headless-bootstrap.js").WorkflowHeadlessBootstrapV1;
	nativeHost?: import("./workflow-native-host-context.js").WorkflowNativeHostContext;
	/** Present only for a versioned compiled task and sealed before launch. */
	resourcePolicy?: WorkflowResourcePolicy;
	/** Provider metadata retained for launch auditing and wrapper preparation. */
	toolProviders?: Record<string, CompiledToolProvider>;
	generatedExtensions: Array<{
		kind: "fetch-cache" | "web-source" | "openai-fast" | "native-host";
		path: string;
		expectedBytes: string;
		config: unknown;
	}>;
	captureToolCalls: boolean;
	toolResultBudget?: {
		configured: boolean;
		source: WorkflowToolResultBudgetConfigurationSource;
		maxTotalChars?: number;
	};
	artifactBinding?: {
		manifestPath: string;
		expectedManifestBytes: string;
		wrapperPath: string;
		expectedWrapperBytes: string;
	};
	authority?: WorkflowLaunchAuthorityGrant;
}

export interface WorkflowBackend {
	readonly id: string;
	refreshRun(cwd: string, run: WorkflowRunRecord): Promise<WorkflowRunRecord>;
	prepareTaskLaunch(
		cwd: string,
		run: WorkflowRunRecord,
		task: WorkflowTaskRunRecord,
		compiledTask: CompiledTask,
	): Promise<PreparedWorkflowTaskLaunch>;
	launchTask(
		cwd: string,
		run: WorkflowRunRecord,
		task: WorkflowTaskRunRecord,
		compiledTask: CompiledTask,
		leaseSignal?: AbortSignal,
		workflowStopSignal?: AbortSignal,
		preparedLaunch?: PreparedWorkflowTaskLaunch,
	): Promise<BackendLaunchResult>;
	cleanupRun(cwd: string, run: WorkflowRunRecord): Promise<void>;
}

const subagentHeadlessBackend: WorkflowBackend = {
	id: "pi-subagent/headless",
	refreshRun: refreshRunFromSubagentArtifacts,
	cleanupRun: cleanupSubagentRun,
	async prepareTaskLaunch(cwd, run, task, compiledTask) {
		return prepareSubagentTaskLaunch(cwd, run, task, compiledTask, true);
	},
	async launchTask(
		cwd,
		run,
		task,
		compiledTask,
		leaseSignal,
		workflowStopSignal,
		preparedLaunch,
	) {
		try {
			return await launchSubagentTask(
				cwd,
				run,
				task,
				compiledTask,
				leaseSignal,
				workflowStopSignal,
				preparedLaunch,
			);
		} catch (error) {
			if (
				leaseSignal?.aborted ||
				workflowStopSignal?.aborted ||
				isWorkflowStopRequestedError(error)
			) {
				throw error;
			}
			return {
				kind: "fatal",
				message: error instanceof Error ? error.message : String(error),
			};
		}
	},
};

export function resolveWorkflowBackend(run: WorkflowRunRecord): WorkflowBackend {
	assertNotProtectedGoalEngineRun(run);
	if (run.backend.type === "local-pi" && run.backend.mode === "headless")
		return subagentHeadlessBackend;
	throw new Error(
		`Unsupported workflow backend: ${run.backend.type}/${run.backend.mode}`,
	);
}
