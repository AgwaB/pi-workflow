import { createHash } from "node:crypto";
import { isAbsolute, normalize, sep } from "node:path";
import { types } from "node:util";
import {
  assertGoalExecutionCaptureBinding,
  goalExecutionCapturedSnapshot,
} from "./goal-execution-capture.js";
import { assertGoalExecutionDriverGrantCurrent } from "./goal-execution-session.js";
import { snapshotGoalNativeSdkProfileV3 } from "./goal-execution-sdk-profile-v3.js";
import {
  goalNativeSdkProfileHash,
  openWorkflowGoalSdkTransport,
  openWorkflowGoalSdkTransportV3,
  type GoalNativeSdkResult,
  type WorkflowGoalSdkTransport,
} from "./goal-execution-sdk-transport.js";
import {
  openWorkflowGoalNativeEvidenceCatalog,
  type WorkflowGoalNativeEvidenceCatalog,
  type GoalNativePaidEvidenceExpectedData,
} from "./goal-native-evidence-catalog.js";
import { encodeGoalNativeEvidenceData } from "./goal-native-evidence-codec.js";
import { sdkFields } from "./goal-execution-sdk-realm.js";
import type { GoalNativeEvidenceReceipt } from "./goal-native-evidence-store.js";
import {
  assertWorkflowGoalHostLifetimeCurrent,
  bindWorkflowGoalHostLifetimeFence,
  workflowGoalHostExecutionContext,
} from "./goal-workflow-runtime.js";

/** Strict, read-only DATA consistency check for an independent verifier's
 * exact whole-record reads. NOT origin, a known-job issuer, approval, score or
 * eval-host qualification. In particular it cannot install an actor read port,
 * publish coverage, bind $.candidate or bypass publication CAS. The dormant
 * paid factory must first obtain the actual job/generation, opaque catalog
 * receipts and separately read-back durable coverage; callers cannot supply
 * those authorities by passing this check. No runtime paid binding is added.
 *
 * The expected request list comes from the whole frozen schedule, including
 * verifier requests under the existing Root cap (never a fresh budget). All
 * records are required; unresolved usage/wire/terminal/source remains UNKNOWN,
 * not a successful scientific comparison or a reason to retry/refund. */
export function assertGoalNativePaidEvidenceSubjectData(
  subject: unknown,
  expected: GoalNativePaidEvidenceExpectedData,
  records: readonly Readonly<{ id: string; text: string }>[],
): void {
  try {
    // Descriptor-only bounded snapshot BEFORE property reads. No callbacks,
    // getters, proxies, toJSON, hidden fields, sparse arrays or coercion.
    const copy = (value: unknown, maximum: number) =>
      JSON.parse(encodeGoalNativeEvidenceData(value, maximum).text);
    const e = sdkFields(copy(expected, 1024 * 1024), ["rootRunId", "generation", "operationId", "candidateHash", "profileHash", "snapshotHash", "requests"]);
    const s = sdkFields(copy(subject, 1024 * 1024), ["schema", "rootRunId", "generation", "operationId", "candidateHash", "profileHash", "snapshotHash", "requiredRecords", "coverage", "scientificEligibility"]);
    const fail = (): never => { throw new Error("inconsistent DATA"); };
    const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
    const id = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/.test(value);
    const integer = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && !Object.is(value, -0);
    if (s.schema !== "goal-native-paid-evidence-subject-data-v1" || s.scientificEligibility !== "not-established" ||
        !id(e.rootRunId) || !id(e.operationId) || !integer(e.generation) ||
        ![e.candidateHash, e.profileHash, e.snapshotHash].every(digest)) fail();
    for (const key of ["rootRunId", "generation", "operationId", "candidateHash", "profileHash", "snapshotHash"])
      if (s[key] !== e[key]) fail();
    if (!Array.isArray(e.requests) || e.requests.length < 1 || e.requests.length > 4096) fail();
    const requests = (e.requests as unknown[]).map(value => sdkFields(value, ["id", "bindingId", "requestHash", "reservationId", "commitment", "sourceProofDigest", "bootstrapDigest"]));
    if (requests.some(value => !id(value.id) || !id(value.bindingId) || !id(value.reservationId) ||
        ![value.requestHash, value.commitment, value.sourceProofDigest, value.bootstrapDigest].every(digest))) fail();
    const ids = requests.map(value => value.id as string);
    if (new Set(ids).size !== ids.length) fail();
    const reads = copy(records, 128 * 1024 * 1024);
    if (!Array.isArray(reads) || !Array.isArray(s.requiredRecords) || !Array.isArray(s.coverage) ||
        [reads, s.requiredRecords, s.coverage].some(list => list.length !== (ids as string[]).length)) fail();
    const seen = new Set<string>(), reservations = new Set<string>();
    for (let index = 0; index < (ids as string[]).length; index++) {
      const requestId = ids[index], expectedRequest = requests[index];
      const record = sdkFields((s.requiredRecords as unknown[])[index], ["id", "sha256", "bytes"]);
      const read = sdkFields(reads[index], ["id", "text"]);
      const coverage = sdkFields((s.coverage as unknown[])[index], ["id", "reservationId", "commitment"]);
      if (record.id !== requestId || read.id !== requestId || coverage.id !== requestId || seen.has(requestId) ||
          !digest(record.sha256) || !integer(record.bytes) || record.bytes < 1 || typeof read.text !== "string" ||
          Buffer.byteLength(read.text, "utf8") !== record.bytes ||
          createHash("sha256").update(read.text).digest("hex") !== record.sha256 ||
          !id(coverage.reservationId) || reservations.has(coverage.reservationId) || !digest(coverage.commitment) ||
          coverage.reservationId !== expectedRequest.reservationId || coverage.commitment !== expectedRequest.commitment) fail();
      seen.add(requestId); reservations.add(coverage.reservationId as string);
      const data = sdkFields(JSON.parse(read.text as string), ["schema", "source", "result"]);
      if (data.schema !== "goal-native-sdk-evidence/v1" ||
          encodeGoalNativeEvidenceData(data, record.bytes as number).text !== read.text) fail();
      const source = sdkFields(data.source, ["schema", "operationId", "profileHash", "snapshotHash", "id", "bindingId", "requestHash", "disposition"]);
      const result = sdkFields(data.result, ["id", "bindingId", "requestHash", "disposition", "sdk", "https", "rootRequest", "credentialUnresolved", "heldRefused", "cleanupUnresolved"], ["credentialRegime"]);
      if (source.schema !== "goal-native-sdk-result-source-v1" || source.operationId !== e.operationId ||
          source.profileHash !== e.profileHash || source.snapshotHash !== e.snapshotHash ||
          source.id !== requestId || result.id !== requestId || !id(source.bindingId) || !digest(source.requestHash) ||
          source.bindingId !== result.bindingId || source.requestHash !== result.requestHash ||
          source.bindingId !== expectedRequest.bindingId || source.requestHash !== expectedRequest.requestHash ||
          source.disposition !== "known" || result.disposition !== "known" ||
          result.credentialUnresolved !== false || result.heldRefused !== false || result.cleanupUnresolved !== false) fail();
      const terminal = sdkFields(result.rootRequest, ["id", "reservationId", "commitment", "phase"]);
      if (terminal.phase !== "settled" || terminal.id !== requestId || terminal.reservationId !== coverage.reservationId ||
          terminal.commitment !== coverage.commitment) fail();
      const wire = sdkFields(result.https, ["requestSha256", "status", "responseBytes", "dispatched", "complete", "cancelled", "reason"]);
      if (!digest(wire.requestSha256) || !integer(wire.status) || wire.status < 200 || wire.status >= 300 ||
          !integer(wire.responseBytes) || wire.responseBytes < 1 || wire.dispatched !== true || wire.complete !== true ||
          wire.cancelled !== false || wire.reason !== null) fail();
      const sdk = sdkFields(result.sdk, ["outcome", "reason", "thread", "terminationRequested", "broker", "transcript", "message", "sourceProof", "sourceFailure", "bootstrapDigest", "usage", "requestedModel", "unresolved"]);
      const usage = sdkFields(sdk.usage, ["state", "normalizedIsInvoiceProof"]);
      // These are consistency checks on already read DATA, NOT a replacement
      // for the original SDK/source catalogue qualification or invoice proof.
      const broker = sdkFields(sdk.broker, ["logicalFetches", "forwardedFetches", "responseBytes", "fetchPending", "readPending", "cancelPending", "cleanupFailed", "unresolved", "responseStatus"]);
      const proof = sdkFields(sdk.sourceProof, ["schema", "catalogDigest", "node", "entryParentURL", "resolutions", "loads", "digest"]);
      const message = sdk.message as Record<string, unknown> | null;
      const tokens = (message?.usage as Record<string, unknown> | undefined)?.totalTokens;
      if (sdk.outcome !== "completed" || sdk.thread !== "exited" || sdk.unresolved !== false ||
          sdk.sourceFailure !== null || proof.schema !== "goal-sdk-source-proof-v1" || !digest(proof.catalogDigest) ||
          !Array.isArray(proof.resolutions) || !Array.isArray(proof.loads) ||
          proof.digest !== expectedRequest.sourceProofDigest || sdk.bootstrapDigest !== expectedRequest.bootstrapDigest ||
          usage.state !== "provider-observed" || usage.normalizedIsInvoiceProof !== false ||
          broker.logicalFetches !== 1 || broker.forwardedFetches !== 1 || broker.unresolved !== false ||
          broker.fetchPending !== false || broker.readPending !== false || broker.cancelPending !== false || broker.cleanupFailed !== false ||
          broker.responseStatus !== wire.status || broker.responseBytes !== wire.responseBytes ||
          !integer(tokens) || tokens < 1 || !Array.isArray(sdk.transcript)) fail();
    }
  } catch {
    // No raw record/provider/producer error text escapes into diagnostics.
    throw new Error("Goal paid evidence exact whole settled DATA required; origin/score not established");
  }
}

type TransportInput = Parameters<typeof openWorkflowGoalSdkTransport>[0];
type TransportInputV3 = Parameters<typeof openWorkflowGoalSdkTransportV3>[0];
export interface WorkflowGoalSdkEvidenceOptionsV3 {
  readonly transport: TransportInputV3;
  readonly catalogRoot: string;
  readonly maximumRecordBytes: number;
  readonly maximumTotalBytes: number;
}
export interface WorkflowGoalSdkEvidenceOptions {
  readonly transport: TransportInput;
  readonly catalogRoot: string;
  readonly maximumRecordBytes: number;
  readonly maximumTotalBytes: number;
}
export interface WorkflowGoalSdkEvidenceTransport {
  execute(input: Parameters<WorkflowGoalSdkTransport["execute"]>[0]): Promise<
    Readonly<{
      result: GoalNativeSdkResult;
      receipt: GoalNativeEvidenceReceipt;
    }>
  >;
  read: WorkflowGoalNativeEvidenceCatalog["read"];
  source: WorkflowGoalNativeEvidenceCatalog["source"];
  close(): Promise<void>;
}
function fields(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, PropertyDescriptor> {
  if (
    !value ||
    typeof value !== "object" ||
    types.isProxy(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error("Goal SDK evidence exact own options required");
  const d = Object.getOwnPropertyDescriptors(value);
  if (
    required.some((key) => !Object.hasOwn(d, key)) ||
    Reflect.ownKeys(d).some(
      (key) =>
        typeof key !== "string" ||
        (!required.includes(key) && !optional.includes(key)) ||
        !("value" in d[key]) ||
        !d[key].enumerable,
    )
  )
    throw new Error("Goal SDK evidence exact own options required");
  return d;
}
/** DATA path comparison only. This proves neither original run ownership nor
 * namespace freshness; the production factory must derive these paths itself. */
export function assertGoalSdkEvidenceNamespacesDisjoint(
  paths: readonly string[],
): void {
  if (
    paths.length !== 3 ||
    paths.some(
      (path) =>
        typeof path !== "string" ||
        !isAbsolute(path) ||
        normalize(path) !== path ||
        path.endsWith(sep),
    )
  )
    throw new Error(
      "Goal SDK evidence requires three exact absolute namespaces",
    );
  for (let i = 0; i < paths.length; i++)
    for (let j = i + 1; j < paths.length; j++)
      if (
        paths[i] === paths[j] ||
        paths[i].startsWith(paths[j] + sep) ||
        paths[j].startsWith(paths[i] + sep)
      )
        throw new Error("Goal SDK evidence namespaces must be disjoint");
}

/** Inactive fixed-driver composition, NOT the production factory or admission.
 * Requires genuine paid Core/capture membership. The original factory still
 * owes run-owned path selection, producer/request drain, the exact whole paid
 * view, scientific runner/verifier and publication. Neither importing this nor
 * supplying path DATA opens either refusal gate or grants any request.
 *
 * Joint retirement cancels SDK-owned credential waits, collects issued originals
 * (including late UNKNOWN), appends every available result, THEN closes storage.
 * It never joins arbitrary credential/UI/driver promises or calls them clean. */
export async function openWorkflowGoalSdkEvidenceTransport(
  options: WorkflowGoalSdkEvidenceOptions,
): Promise<WorkflowGoalSdkEvidenceTransport> {
  const d = fields(options, [
    "transport",
    "catalogRoot",
    "maximumRecordBytes",
    "maximumTotalBytes",
  ]);
  const t = fields(
    d.transport.value,
    [
      "lifetime",
      "grant",
      "capture",
      "operationId",
      "evidenceRoot",
      "socketPath",
      "attemptKey",
      "profile",
      "credential",
      "assertMayStartRequest",
    ],
    ["publishCoverage"],
  );
  const input: TransportInput = Object.freeze({
    lifetime: t.lifetime.value,
    grant: t.grant.value,
    capture: t.capture.value,
    operationId: t.operationId.value,
    evidenceRoot: t.evidenceRoot.value,
    socketPath: t.socketPath.value,
    attemptKey: t.attemptKey.value,
    profile: t.profile.value,
    credential: t.credential.value,
    assertMayStartRequest: t.assertMayStartRequest.value,
    ...(t.publishCoverage ? { publishCoverage: t.publishCoverage.value } : {}),
  });
  assertWorkflowGoalHostLifetimeCurrent(input.lifetime); // Before callbacks/filesystem.
  const snapshot = goalExecutionCapturedSnapshot(input.capture);
  if (goalNativeSdkProfileHash(input.profile) !== snapshot.profileHash)
    throw new Error("Goal SDK evidence original profile mismatch");
  return openWorkflowGoalSdkEvidenceKernel({ version: 2, input }, d.catalogRoot.value, d.maximumRecordBytes.value, d.maximumTotalBytes.value);
}

/** Explicit INACTIVE full-H3 entry, not a factory or new consent/request grant.
 * Genuine paid/lifetime/capture/operation fences precede profile/catalog/effects.
 * Selection stays inside the original V3 transport's one-use SDKHost take. */
export async function openWorkflowGoalSdkEvidenceTransportV3(
  options: WorkflowGoalSdkEvidenceOptionsV3,
): Promise<WorkflowGoalSdkEvidenceTransport> {
  const d = fields(options, [
    "transport",
    "catalogRoot",
    "maximumRecordBytes",
    "maximumTotalBytes",
  ]);
  const t = fields(
    d.transport.value,
    [
      "lifetime",
      "grant",
      "capture",
      "operationId",
      "evidenceRoot",
      "socketPath",
      "attemptKey",
      "profile",
      "credential",
      "assertMayStartRequest",
    ],
    ["publishCoverage"],
  );
  const lifetime: TransportInputV3["lifetime"] = t.lifetime.value;
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const grant: TransportInputV3["grant"] = t.grant.value,
    capture: TransportInputV3["capture"] = t.capture.value;
  const operationId: string = t.operationId.value;
  assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);
  const captured = goalExecutionCapturedSnapshot(capture);
  if (
    assertGoalExecutionDriverGrantCurrent(grant, lifetime, 0, operationId,
      captured.profileHash, captured.snapshotHash) !== "paid"
  )
    throw new Error(
      "Goal SDK V3 evidence requires original paid Core authority",
    );
  const full = snapshotGoalNativeSdkProfileV3(t.profile.value);
  if (full.profileHash !== captured.profileHash)
    throw new Error("Goal SDK V3 evidence original full profile mismatch");
  const input: TransportInputV3 = Object.freeze({
    lifetime,
    grant,
    capture,
    operationId,
    evidenceRoot: t.evidenceRoot.value,
    socketPath: t.socketPath.value,
    attemptKey: t.attemptKey.value,
    profile: full.profile,
    credential: t.credential.value,
    assertMayStartRequest: t.assertMayStartRequest.value,
    ...(t.publishCoverage ? { publishCoverage: t.publishCoverage.value } : {}),
  });
  return openWorkflowGoalSdkEvidenceKernel({ version: 3, input }, d.catalogRoot.value, d.maximumRecordBytes.value, d.maximumTotalBytes.value);
}

type EvidenceEntry =
  | { readonly version: 2; readonly input: TransportInput }
  | { readonly version: 3; readonly input: TransportInputV3 };

/** ONE private original-result append/collection/close kernel. Entrypoints fix
 * the version; no caller adapter can replace the issuer, receipt or catalog. */
async function openWorkflowGoalSdkEvidenceKernel(
  entry: EvidenceEntry,
  catalogRoot: string,
  maximumRecordBytes: number,
  maximumTotalBytes: number,
): Promise<WorkflowGoalSdkEvidenceTransport> {
  const input = entry.input;
  assertGoalSdkEvidenceNamespacesDisjoint([catalogRoot, input.evidenceRoot, input.socketPath]);
  const context = workflowGoalHostExecutionContext(input.lifetime),
    maximumRecords = input.profile.maximumRequests;
  if (
    !Number.isSafeInteger(maximumRecords) ||
    maximumRecords < 1 ||
    maximumRecords > 4096 ||
    !Number.isSafeInteger(maximumRecordBytes) ||
    maximumRecordBytes < 1 ||
    !Number.isSafeInteger(maximumTotalBytes) ||
    maximumTotalBytes < maximumRecordBytes ||
    maximumTotalBytes > 128 * 1024 * 1024 ||
    maximumTotalBytes > context.execution.limits.outputBytes
  )
    throw new Error(
      "Goal SDK evidence finite DATA caps exceed original declaration",
    );
  let sdk: WorkflowGoalSdkTransport | undefined,
    catalog: WorkflowGoalNativeEvidenceCatalog | undefined;
  try {
    sdk = await (entry.version === 2
      ? openWorkflowGoalSdkTransport(entry.input)
      : openWorkflowGoalSdkTransportV3(entry.input));
    catalog = await openWorkflowGoalNativeEvidenceCatalog({
      lifetime: input.lifetime,
      grant: input.grant,
      capture: input.capture,
      operationId: input.operationId,
      root: catalogRoot,
      maximumRecords,
      maximumRecordBytes,
      maximumTotalBytes,
    });
    const transport = sdk,
      evidence = catalog;
    const appends = new Map<
      Promise<GoalNativeSdkResult>,
      Promise<
        Readonly<{
          result: GoalNativeSdkResult;
          receipt: GoalNativeEvidenceReceipt;
        }>
      >
    >();
    let retired = false,
      closing: Promise<void> | undefined;
    const close = (): Promise<void> => {
      if (closing) return closing;
      retired = true;
      // Publish before starting any SDK abort/close path that can reenter.
      let resolve!: () => void, reject!: (error: unknown) => void;
      closing = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      void (async () => {
        const collection = await transport.collect();
        let failed = collection.missingResults > 0 || collection.cleanupUnresolved;
        for (const result of collection.results) {
          try {
            await evidence.append(result);
          } catch {
            failed = true;
          }
        }
        try {
          await evidence.close();
        } catch {
          failed = true;
        }
        if (failed)
          throw new Error(
            "Goal SDK evidence collection/storage unresolved; retained without replay",
          );
      })().then(resolve, reject);
      void closing.catch(() => undefined);
      return closing;
    };
    bindWorkflowGoalHostLifetimeFence(input.lifetime, close);
    return Object.freeze({
      execute(value: Parameters<WorkflowGoalSdkTransport["execute"]>[0]) {
        if (retired)
          return Promise.reject(
            new Error("Goal SDK evidence driver retired; no replay"),
          );
        const original = transport.execute(value),
          previous = appends.get(original);
        if (previous) return previous;
        const work = original.then(async (result) =>
          Object.freeze({ result, receipt: await evidence.append(result) }),
        );
        appends.set(original, work);
        void work.catch(() => undefined);
        return work;
      },
      read: evidence.read,
      source: evidence.source,
      close,
    });
  } catch (error) {
    // No execute port has escaped yet, so there are no issued request outcomes
    // to lose during construction. Do not join arbitrary source/UI callbacks.
    let unresolved = false;
    if (sdk) {
      try {
        const collection = await sdk.collect();
        unresolved =
          collection.cleanupUnresolved || collection.missingResults > 0;
      } catch {
        unresolved = true;
      }
    }
    if (catalog) {
      try {
        await catalog.close();
      } catch {
        unresolved = true;
      }
    }
    if (unresolved)
      throw new Error("Goal SDK evidence construction cleanup unresolved");
    throw error;
  }
}
