import { types } from "node:util";
import { goalHash, goalWorkflowHash } from "./goal-json.js";
import {
  assertGoalExecutionCaptureBinding,
  assertGoalExecutionCaptureCurrent,
  goalExecutionCapturedSnapshot,
  type CapturedExecutionInputs,
} from "./goal-execution-capture.js";
import {
  assertGoalExecutionDriverGrantCurrent,
  type GoalExecutionDriverGrant,
} from "./goal-execution-session.js";
import {
  GOAL_SDK_CREDENTIAL_EFFECTS,
  captureWorkflowGoalSdkModel,
  describeWorkflowGoalSdkModel,
  resolveWorkflowGoalSdkCredential,
  resolveWorkflowGoalSdkCredentialV3,
  type GoalSdkHostModel,
} from "./goal-execution-sdk-host.js";
import {
  snapshotGoalNativeSdkProfile,
  type GoalNativeSdkProfile,
} from "./goal-execution-sdk-transport.js";
import {
  snapshotGoalNativeSdkProfileV3,
  type GoalNativeSdkProfileV3,
} from "./goal-execution-sdk-profile-v3.js";
import {
  assertWorkflowGoalNativeSdkObservationCurrent,
  describeWorkflowGoalNativeSdkObservation,
  workflowGoalNativeSdkObservationModel,
  type WorkflowGoalNativeSdkObservation,
} from "./goal-execution-sdk-observation.js";
import {
  openWorkflowGoalSdkEvidenceTransport,
  openWorkflowGoalSdkEvidenceTransportV3,
  type WorkflowGoalSdkEvidenceOptions,
  type WorkflowGoalSdkEvidenceTransport,
} from "./goal-execution-sdk-evidence.js";
import {
  createGoalNativeSocketDirectory,
  type GoalNativeSocketDirectory,
} from "./goal-native-socket-directory.js";
import { workflowGoalNativeRunPaths } from "./goal-native-run-paths.js";
import {
  pageGoalNativeEvidenceData,
  type GoalNativeEvidencePage,
} from "./goal-native-evidence-page.js";
import {
  assertWorkflowGoalHostLifetimeCurrent,
  assertWorkflowGoalHostLifetimeSourcesCurrent,
  bindWorkflowGoalHostLifetimeFence,
  workflowGoalHostExecutionContext,
  type PreparedWorkflowGoalHostLifetime,
} from "./goal-workflow-runtime.js";

type Coverage = NonNullable<
  WorkflowGoalSdkEvidenceOptions["transport"]["publishCoverage"]
>;
export interface WorkflowGoalNativeDriverOptions {
  readonly lifetime: PreparedWorkflowGoalHostLifetime;
  readonly grant: GoalExecutionDriverGrant;
  readonly capture: CapturedExecutionInputs;
  readonly operationId: string;
  readonly profile: GoalNativeSdkProfile;
  readonly maximumRecordBytes: number;
  readonly maximumTotalBytes: number;
  /** ORIGINAL queue restriction and coverage observer, never actor callbacks. */
  readonly assertMayStartRequest: () => void;
  readonly publishCoverage: Coverage;
}
export interface WorkflowGoalNativeDriverOptionsV3
  extends Omit<WorkflowGoalNativeDriverOptions, "profile"> {
  readonly profile: GoalNativeSdkProfileV3;
  /** Genuine ORIGINAL observation custody, never serialized model/source DATA. */
  readonly observation: WorkflowGoalNativeSdkObservation;
}
/** Host-only forensic paging, NOT an installed actor tool or read permission.
 * The ORIGINAL catalog still validates its own opaque receipt on every page. */
export interface WorkflowGoalNativeDriver
  extends WorkflowGoalSdkEvidenceTransport {
  readPage(
    receipt: Parameters<WorkflowGoalSdkEvidenceTransport["read"]>[0],
    offset: number,
  ): Promise<Readonly<GoalNativeEvidencePage>>;
}
const allocated = new WeakSet<GoalExecutionDriverGrant>();
function fields(
  value: unknown,
  extra: readonly string[] = [],
): Record<string, PropertyDescriptor> {
  if (
    !value ||
    typeof value !== "object" ||
    types.isProxy(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error("Goal native driver exact own options required");
  const required = [
    "lifetime",
    "grant",
    "capture",
    "operationId",
    "profile",
    "maximumRecordBytes",
    "maximumTotalBytes",
    "assertMayStartRequest",
    "publishCoverage",
    ...extra,
  ];
  const d = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(d).length !== required.length ||
    required.some(
      (key) =>
        !Object.hasOwn(d, key) || !d[key].enumerable || !("value" in d[key]),
    )
  )
    throw new Error("Goal native driver exact own options required");
  return d;
}

/** Inactive ORIGINAL paid-driver constructor, not the production Goal factory.
 * Selects paths from the private admission, captures the SAME original SDK host,
 * and closes SDK result/catalog/channel custody BEFORE its empty socket parent.
 * No actor path, budget, credential callback or model handle can be supplied.
 *
 * The outer factory still owes producer/request drain, whole scientific plan,
 * original paid view, job/agent deadlines, runner/verifier and publication. This
 * API cannot open either admission gate or substitute for a genuine paid grant.
 * Directory/snapshot/receipt DATA never issue SDK or financial authority. */
export async function openWorkflowGoalNativeDriver(options: WorkflowGoalNativeDriverOptions): Promise<WorkflowGoalNativeDriver> {
  const d = fields(options);
  const lifetime: PreparedWorkflowGoalHostLifetime = d.lifetime.value;
  assertWorkflowGoalHostLifetimeCurrent(lifetime); // Before callbacks/SDK/filesystem.
  const grant: GoalExecutionDriverGrant = d.grant.value, capture: CapturedExecutionInputs = d.capture.value;
  const operationId: string = d.operationId.value, captured = goalExecutionCapturedSnapshot(capture);
  const original = () => {
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);
    if (assertGoalExecutionDriverGrantCurrent(grant, lifetime, 0, operationId,
        captured.profileHash, captured.snapshotHash) !== "paid")
      throw new Error("Goal native driver requires original paid Core authority");
  };
  original();
  const checked = snapshotGoalNativeSdkProfile(d.profile.value);
  if (checked.profileHash !== captured.profileHash)
    throw new Error("Goal native driver profile differs from original paid capture");
  const context = workflowGoalHostExecutionContext(lifetime);
  if (!context.allowedEffects.includes("request-benchmark") || context.execution.paidApproval !== "required")
    throw new Error("Goal original execution did not admit benchmark requests");
  const maximumRecordBytes: number = d.maximumRecordBytes.value, maximumTotalBytes: number = d.maximumTotalBytes.value;
  if (!Number.isSafeInteger(maximumRecordBytes) || maximumRecordBytes < 1 ||
      !Number.isSafeInteger(maximumTotalBytes) || maximumTotalBytes < maximumRecordBytes ||
      maximumTotalBytes > 128 * 1024 * 1024 || maximumTotalBytes > context.execution.limits.outputBytes)
    throw new Error("Goal native driver DATA caps exceed original declaration");
  const assertMayStartRequest: () => void = d.assertMayStartRequest.value, publishCoverage: Coverage = d.publishCoverage.value;
  for (const fn of [assertMayStartRequest, publishCoverage])
    if (typeof fn !== "function" || types.isProxy(fn)) throw new Error("Goal original fixed host ports required");
  if (types.isAsyncFunction(assertMayStartRequest)) throw new Error("Goal native start gate must be synchronous");
  if (allocated.has(grant)) throw new Error("Goal native driver already allocated; no reopen or retry");
  allocated.add(grant);
  // Retain only our normalized, owned DATA, not mutable caller profile aliases.
  const { baseProfileHash, scheduleHash, bootstrapDigest } = checked;
  if (typeof baseProfileHash !== "string" || typeof scheduleHash !== "string" || typeof bootstrapDigest !== "string")
    throw new Error("Goal native driver exact validated profile digests required");
  const profile: GoalNativeSdkProfile = Object.freeze({ baseProfileHash,
    scheduleHash, bootstrapDigest, sdkRoot: checked.sdkRoot,
    maximumRequests: checked.maximumRequests, limits: checked.limits, bindings: checked.bindings });
  const paths = workflowGoalNativeRunPaths(lifetime, operationId);
  const attemptKey = `native-${goalHash({ rootRunId: context.rootRunId, operationId, snapshotHash: captured.snapshotHash })}`;
  const models = new Map<string, GoalSdkHostModel>();
  for (const binding of profile.bindings) {
    const model = captureWorkflowGoalSdkModel(lifetime, { id: binding.id, provider: binding.model.provider,
      model: binding.model.id, effort: binding.options.reasoning ?? "off", maxTokens: binding.options.maxTokens,
      ...(binding.options.temperature === undefined ? {} : { temperature: binding.options.temperature }) });
    const description = describeWorkflowGoalSdkModel(model);
    if (description.sdkRoot !== profile.sdkRoot || description.credentialEffects !== GOAL_SDK_CREDENTIAL_EFFECTS ||
        description.authSourceHash !== binding.authSourceHash ||
        goalWorkflowHash(description.model) !== goalWorkflowHash(binding.model) ||
        goalWorkflowHash(description.options) !== goalWorkflowHash(binding.options))
      throw new Error("Goal original SDK model/options/auth source changed; no fallback or clamping");
    models.set(binding.id, model);
  }
  let directoryOpening: Promise<GoalNativeSocketDirectory> | undefined, directory: GoalNativeSocketDirectory | undefined;
  let opening: Promise<WorkflowGoalSdkEvidenceTransport> | undefined, evidence: WorkflowGoalSdkEvidenceTransport | undefined;
  let closing: Promise<void> | undefined;
  const live = () => { if (closing) throw new Error("Goal native driver retired; no replay"); original(); };
  const close = (): Promise<void> => {
    if (closing) return closing;
    // Publish before starting close callbacks. Only fixed owned constructors,
    // SDK result collection/catalog/channel and directory operations are joined.
    closing = Promise.resolve().then(async () => {
      let unresolved = false;
      const port = evidence ?? await opening?.catch(() => { unresolved = true; return undefined; });
      if (port) { try { await port.close(); } catch { unresolved = true; } }
      const root = directory ?? await directoryOpening?.catch(() => { unresolved = true; return undefined; });
      if (root) { try { await root.close(); } catch { unresolved = true; } }
      if (unresolved) throw new Error("Goal native driver owned cleanup unresolved; retained without retry");
    });
    void closing.catch(() => undefined);
    return closing;
  };
  bindWorkflowGoalHostLifetimeFence(lifetime, close);
  try {
    live();
    await assertWorkflowGoalHostLifetimeSourcesCurrent(lifetime); live();
    await assertGoalExecutionCaptureCurrent(capture); live();
    directoryOpening = createGoalNativeSocketDirectory(); directory = await directoryOpening; live();
    await directory.assertCurrent(); live();
    opening = openWorkflowGoalSdkEvidenceTransport({ catalogRoot: paths.catalogRoot, maximumRecordBytes, maximumTotalBytes,
      transport: { lifetime, grant, capture, operationId, evidenceRoot: paths.requestEvidenceRoot,
        socketPath: directory.socketPath, attemptKey, profile, assertMayStartRequest, publishCoverage,
        credential(binding, signal) {
          live();
          const model = models.get(binding.id);
          if (!model) return Promise.reject(new Error("Goal original SDK model binding unavailable"));
          return resolveWorkflowGoalSdkCredential({ lifetime, model, profile, bindingId: binding.id, grant, capture, operationId, signal });
        } } });
    evidence = await opening; live();
    const port = evidence, root = directory;
    return Object.freeze({
      async execute(value: Parameters<WorkflowGoalSdkEvidenceTransport["execute"]>[0]) {
        live(); await root.assertCurrent(); live();
        // GZ: pinned-extension frames never ride the stock realm transport (stock provenance only).
        const routed = models.get(value.bindingId);
        if (routed && describeWorkflowGoalSdkModel(routed).authSource.schema === "goal-extension-provenance/v1")
          throw new Error("GOAL_PAID_LANE_EXTENSION_FRAME_REQUIRES_EXTENSION_LANE");
        return port.execute(value);
      },
      read: port.read, source: port.source, close,
      async readPage(receipt: Parameters<WorkflowGoalSdkEvidenceTransport["read"]>[0], offset: number) {
        if (typeof offset !== "number" || !Number.isSafeInteger(offset) || Object.is(offset, -0) || offset < 0)
          throw new Error("Goal native catalog page requires an exact byte offset");
        // No cached text or new authority. Each read verifies original opaque
        // receipt membership and retained filesystem custody before DATA paging.
        return pageGoalNativeEvidenceData(await port.read(receipt), offset);
      },
    });
  } catch (cause) {
    try { await close(); } catch (cleanup) { throw new AggregateError([cause, cleanup], "Goal native driver construction cleanup unresolved"); }
    throw cause;
  }
}

/** Explicit INACTIVE V3 composition, not the production factory or an actor API.
 * The constructor must run OFF-LEASE/outside authenticated physical handlers.
 * Complete captured H3 is retained, with ORIGINAL observation H1 references;
 * preparation/currentness DATA can never replace a retired H1 with a new one.
 * No whole-table/scientific/headroom/source-origin qualification is inferred.
 * Original producer/request barriers, profile assembly and exact UI remain owed. */
export async function openWorkflowGoalNativeDriverV3(
  options: WorkflowGoalNativeDriverOptionsV3,
): Promise<WorkflowGoalNativeDriver> {
  const d = fields(options, ["observation"]);
  const lifetime: PreparedWorkflowGoalHostLifetime = d.lifetime.value;
  assertWorkflowGoalHostLifetimeCurrent(lifetime); // FIRST, before metadata/callback/FS work.
  const grant: GoalExecutionDriverGrant = d.grant.value,
    capture: CapturedExecutionInputs = d.capture.value;
  const operationId: string = d.operationId.value;
  assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);
  const captured = goalExecutionCapturedSnapshot(capture);
  const original = () => {
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);
    if (
      goalExecutionCapturedSnapshot(capture) !== captured ||
      assertGoalExecutionDriverGrantCurrent(grant, lifetime, 0, operationId,
        captured.profileHash, captured.snapshotHash) !== "paid"
    )
      throw new Error(
        "Goal native V3 driver requires original paid Core authority",
      );
  };
  original();
  const full = snapshotGoalNativeSdkProfileV3(d.profile.value);
  const { profile, profileHash } = full; // OWN immutable full H3, ALL alternatives.
  if (profileHash !== captured.profileHash)
    throw new Error(
      "Goal native V3 profile differs from original paid capture",
    );
  const context = workflowGoalHostExecutionContext(lifetime);
  if (
    !context.allowedEffects.includes("request-benchmark") ||
    context.execution.paidApproval !== "required"
  )
    throw new Error("Goal original execution did not admit benchmark requests");
  const maximumRecordBytes: number = d.maximumRecordBytes.value,
    maximumTotalBytes: number = d.maximumTotalBytes.value;
  if (
    !Number.isSafeInteger(maximumRecordBytes) ||
    maximumRecordBytes < 1 ||
    !Number.isSafeInteger(maximumTotalBytes) ||
    maximumTotalBytes < maximumRecordBytes ||
    maximumTotalBytes > 128 * 1024 * 1024 ||
    maximumTotalBytes > context.execution.limits.outputBytes ||
    profile.maximumRequests > 4096 ||
    context.requestCap === undefined ||
    profile.maximumRequests > context.requestCap ||
    profile.maximumRequests > context.execution.limits.campaignRequests
  )
    throw new Error("Goal native V3 DATA caps exceed original declaration");
  const assertMayStartRequest: () => void = d.assertMayStartRequest.value,
    publishCoverage: Coverage = d.publishCoverage.value;
  for (const fn of [assertMayStartRequest, publishCoverage])
    if (
      typeof fn !== "function" ||
      types.isProxy(fn) ||
      types.isGeneratorFunction(fn)
    )
      throw new Error("Goal original fixed host ports required");
  if (types.isAsyncFunction(assertMayStartRequest))
    throw new Error("Goal native start gate must be synchronous");
  const observation: WorkflowGoalNativeSdkObservation = d.observation.value;
  const observed = describeWorkflowGoalNativeSdkObservation(lifetime, observation);
  if (allocated.has(grant))
    throw new Error("Goal native driver already allocated; no reopen or retry");
  allocated.add(grant); // SAME V2/V3 allocation, permanently consumed BEFORE first await.
  const paths = workflowGoalNativeRunPaths(lifetime, operationId);
  const attemptKey = `native-${goalHash({ rootRunId: context.rootRunId, operationId, snapshotHash: captured.snapshotHash })}`;
  const models = new Map<string, GoalSdkHostModel>();
  let directoryOpening: Promise<GoalNativeSocketDirectory> | undefined,
    directory: GoalNativeSocketDirectory | undefined;
  let opening: Promise<WorkflowGoalSdkEvidenceTransport> | undefined,
    evidence: WorkflowGoalSdkEvidenceTransport | undefined;
  let closing: Promise<void> | undefined;
  // Synchronous original metadata ONLY. NEVER async currentness/source/FS checks
  // in a credential/start/physical handler. The SDKHost wire guard retains H1 too.
  const live = () => {
    if (closing) throw new Error("Goal native V3 driver retired; no replay");
    original();
    if (
      describeWorkflowGoalNativeSdkObservation(lifetime, observation) !==
      observed
    )
      throw new Error("Goal native V3 original observation changed");
    for (const [bindingId, model] of models)
      if (
        workflowGoalNativeSdkObservationModel(lifetime, observation, bindingId) !== model
      )
        throw new Error(
          "Goal native V3 original model changed; no replacement",
        );
    original();
    if (closing) throw new Error("Goal native V3 driver retired; no replay");
  };
  const close = (): Promise<void> => {
    if (closing) return closing;
    // Publish BEFORE callbacks; join ONLY fixed owned openings/results/storage/
    // channel, then empty socket parent. NEVER outer/currentness/credential/Root.
    closing = Promise.resolve().then(async () => {
      let unresolved = false;
      const port = evidence ?? await opening?.catch(() => { unresolved = true; return undefined; });
      if (port) {
        try {
          await port.close();
        } catch {
          unresolved = true;
        }
      }
      const root = directory ?? await directoryOpening?.catch(() => { unresolved = true; return undefined; });
      if (root) {
        try {
          await root.close();
        } catch {
          unresolved = true;
        }
      }
      if (unresolved)
        throw new Error(
          "Goal native V3 owned cleanup unresolved; retained without retry",
        );
    });
    void closing.catch(() => undefined);
    return closing;
  };
  bindWorkflowGoalHostLifetimeFence(lifetime, close); // BEFORE the off-lease source wait.
  try {
    live();
    await assertWorkflowGoalNativeSdkObservationCurrent(lifetime, observation); live();
    // Historical ORIGINAL DATA is compared only after original currentness. This
    // is exact binding/source consistency, NOT whole compiled schedule/science.
    if (
      observed.rootRunId !== context.rootRunId ||
      observed.candidateHash !== captured.candidateHash ||
      observed.sdkRoot !== profile.sdkRoot ||
      observed.bootstrapDigest !== profile.bootstrapDigest ||
      observed.models.length !== profile.bindings.length ||
      observed.nativePlan.modelInputs.length !== profile.bindings.length
    )
      throw new Error("Goal native V3 original observation/profile mismatch");
    for (const [index, binding] of profile.bindings.entries()) {
      const row = observed.models[index],
        input = observed.nativePlan.modelInputs[index];
      if (
        goalWorkflowHash(row.input) !== goalWorkflowHash(input) ||
        input.id !== binding.id ||
        row.metadata.bindingId !== binding.id ||
        input.provider !== binding.model.provider ||
        input.model !== binding.model.id ||
        input.effort !== (binding.options.reasoning ?? "off") ||
        input.maxTokens !== binding.options.maxTokens ||
        Object.hasOwn(input, "temperature") !== Object.hasOwn(binding.options, "temperature") ||
        !Object.is(input.temperature, binding.options.temperature) ||
        row.metadata.sdkRoot !== profile.sdkRoot ||
        row.metadata.credentialEffects !== GOAL_SDK_CREDENTIAL_EFFECTS ||
        row.metadata.authSourceHash !== binding.authSourceHash ||
        goalWorkflowHash(row.metadata.model) !== goalWorkflowHash(binding.model) ||
        goalWorkflowHash(row.metadata.options) !== goalWorkflowHash(binding.options) ||
        row.regimes.length !== binding.sourceVariants.length
      )
        throw new Error(
          "Goal native V3 original model order/options/auth source mismatch; no clamping",
        );
      for (const [variantIndex, variant] of binding.sourceVariants.entries()) {
        const regime = row.regimes[variantIndex];
        if (
          variant.id !== regime.syntheticCredentialRegime ||
          variant.source.mode !== "enforce" ||
          variant.source.catalog.digest !== observed.catalog.digest ||
          JSON.stringify(variant.source.catalog) !== JSON.stringify(observed.catalog) ||
          JSON.stringify(variant.source) !== JSON.stringify(regime.sourceEnforceInstall) ||
          variant.source.proof.digest !== regime.record.result.sourceProof?.digest ||
          variant.source.proof.digest !== regime.enforce.result.sourceProof?.digest ||
          regime.record.result.bootstrapDigest !== profile.bootstrapDigest ||
          regime.enforce.result.bootstrapDigest !== profile.bootstrapDigest
        )
          throw new Error(
            "Goal native V3 original source alternative mismatch",
          );
      }
      const model = workflowGoalNativeSdkObservationModel(lifetime, observation, binding.id);
      if (
        goalWorkflowHash(describeWorkflowGoalSdkModel(model)) !==
        goalWorkflowHash(row.metadata)
      )
        throw new Error(
          "Goal native V3 original metadata changed; no fresh capture",
        );
      models.set(binding.id, model); // ONLY the already captured ORIGINAL H1.
    }
    live();
    await assertWorkflowGoalHostLifetimeSourcesCurrent(lifetime); live();
    await assertGoalExecutionCaptureCurrent(capture); live();
    directoryOpening = createGoalNativeSocketDirectory(); directory = await directoryOpening; live();
    await directory.assertCurrent(); live();
    opening = openWorkflowGoalSdkEvidenceTransportV3({
      catalogRoot: paths.catalogRoot,
      maximumRecordBytes,
      maximumTotalBytes,
      transport: {
        lifetime,
        grant,
        capture,
        operationId,
        evidenceRoot: paths.requestEvidenceRoot,
        socketPath: directory.socketPath,
        attemptKey,
        profile,
        publishCoverage,
        assertMayStartRequest() {
          live();
          const returned: unknown = assertMayStartRequest();
          if (returned !== undefined)
            throw new Error(
              "Goal original request-start guard must synchronously return void",
            );
          live();
        },
        async credential(binding, signal) {
          live();
          const model = models.get(binding.id);
          if (!model)
            throw new Error("Goal original V3 SDK model binding unavailable");
          const credential = await resolveWorkflowGoalSdkCredentialV3({ lifetime, model, profile, bindingId: binding.id, grant, capture, operationId, signal });
          live(); // Late lookup cannot replace/retire ORIGINAL H1 unnoticed (F1).
          return credential;
        },
      },
    });
    evidence = await opening; live();
    const port = evidence, root = directory;
    return Object.freeze({
      async execute(value: Parameters<WorkflowGoalSdkEvidenceTransport["execute"]>[0]) {
        live(); await root.assertCurrent(); live();
        // GZ: pinned-extension frames never ride the stock realm transport (stock provenance only).
        const routed = models.get(value.bindingId);
        if (routed && describeWorkflowGoalSdkModel(routed).authSource.schema === "goal-extension-provenance/v1")
          throw new Error("GOAL_PAID_LANE_EXTENSION_FRAME_REQUIRES_EXTENSION_LANE");
        return port.execute(value);
      },
      read: port.read, source: port.source, close,
      async readPage(receipt: Parameters<WorkflowGoalSdkEvidenceTransport["read"]>[0], offset: number) {
        if (typeof offset !== "number" || !Number.isSafeInteger(offset) || Object.is(offset, -0) || offset < 0)
          throw new Error("Goal native catalog page requires an exact byte offset");
        // ORIGINAL opaque receipt and custody on EVERY page, never cached text.
        return pageGoalNativeEvidenceData(await port.read(receipt), offset);
      },
    });
  } catch (cause) {
    try {
      await close();
    } catch (cleanup) {
      throw new AggregateError(
        [cause, cleanup],
        "Goal native V3 construction cleanup unresolved",
      );
    }
    throw cause;
  }
}
