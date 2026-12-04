import { isAbsolute, join, normalize, sep } from "node:path";
import { workflowGoalHostNativeRunDirectory, type PreparedWorkflowGoalHostLifetime } from "./goal-workflow-runtime.js";

/** Path DATA only: strings cannot prove original run ownership, freshness,
 * capacity, SDK origin, a capture or any execution permission. */
export function goalNativeRunPathData(runDirectory: string, operationId: string) {
  if (typeof runDirectory !== "string" || !isAbsolute(runDirectory) || normalize(runDirectory) !== runDirectory || runDirectory.endsWith(sep) ||
      typeof operationId !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(operationId))
    throw new Error("Goal native metadata requires exact run directory and fixed operation ID");
  // SIBLING leaves under the original existing private run directory. Each
  // owning store/capture creates its own fresh root; no container-directory
  // creation, stale-root reopening or actor-selected parent is needed here.
  return Object.freeze({
    controllerJournalRoot: join(runDirectory, "goal-native-control"),
    captureRoot: join(runDirectory, `goal-native-input-${operationId}`),
    requestEvidenceRoot: join(runDirectory, `goal-native-requests-${operationId}`),
    catalogRoot: join(runDirectory, `goal-native-evidence-${operationId}`),
  });
}

/** Fixed original-host selector, not an actor tool or permission issuer. The
 * directory comes ONLY from the private original confirmed admission. Origin
 * W/R/P cannot traverse .pi. Store/capture code still validates physical source
 * identity/freshness; path comparison alone is never filesystem ownership proof.
 * Socket roots are deliberately NOT placed here: the factory must select the
 * existing short-owned temporary-socket mechanism and join it after channels. */
export function workflowGoalNativeRunPaths(lifetime: PreparedWorkflowGoalHostLifetime, operationId: string) {
  return goalNativeRunPathData(workflowGoalHostNativeRunDirectory(lifetime), operationId);
}
