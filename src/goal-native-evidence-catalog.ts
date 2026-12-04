import { types } from "node:util";
import {
  assertGoalExecutionCaptureBinding, assertGoalExecutionCaptureCurrent,
  goalExecutionCapturedSnapshot, type CapturedExecutionInputs,
} from "./goal-execution-capture.js";
import { assertGoalExecutionDriverGrantCurrent, type GoalExecutionDriverGrant } from "./goal-execution-session.js";
import {
  observeGoalNativeSdkResultSource, type GoalNativeSdkResult, type GoalNativeSdkResultSource,
} from "./goal-execution-sdk-transport.js";
import {
  assertWorkflowGoalHostLifetimeCurrent, assertWorkflowGoalHostLifetimeSourcesCurrent,
  workflowGoalHostExecutionContext, type PreparedWorkflowGoalHostLifetime,
} from "./goal-workflow-runtime.js";
import { encodeGoalNativeEvidenceData } from "./goal-native-evidence-codec.js";
import {
  openGoalNativeEvidenceStore, type GoalNativeEvidenceStore, type GoalNativeEvidenceReceipt,
} from "./goal-native-evidence-store.js";

/** Inactive verifier INPUT contract, never a receipt, known-job attestation or
 * read/request capability. The future paid factory must retain the opaque
 * receipts, bind the actual generation/publication CAS and read each record via
 * catalog.read(originalReceipt). Producer RESULTS/EVIDENCE claims are not a
 * verdict. JSON validation cannot establish those private bindings. */
export interface GoalNativePaidEvidenceSubjectData {
  readonly schema: "goal-native-paid-evidence-subject-data-v1";
  readonly rootRunId: string;
  readonly generation: number;
  readonly operationId: string;
  readonly candidateHash: string;
  readonly profileHash: string;
  readonly snapshotHash: string;
  /** Exactly every scheduled worker AND independent verifier request. All
   * requests still consume the SAME Root cap; this list grants no allowance. */
  readonly requiredRecords: readonly Readonly<{ id: string; sha256: string; bytes: number }>[];
  /** Read back from the ORIGINAL durable pre-send coverage publication, not
   * synthesized from producer output or a settled phase DTO. */
  readonly coverage: readonly Readonly<{ id: string; reservationId: string; commitment: string }>[];
  readonly scientificEligibility: "not-established";
}
export interface GoalNativePaidEvidenceExpectedData {
  readonly rootRunId: string;
  readonly generation: number;
  readonly operationId: string;
  readonly candidateHash: string;
  readonly profileHash: string;
  readonly snapshotHash: string;
  readonly requests: readonly Readonly<{
    id: string;
    bindingId: string;
    requestHash: string;
    /** Independently read back from original durable coverage, not subject DATA. */
    reservationId: string;
    commitment: string;
    sourceProofDigest: string;
    bootstrapDigest: string;
  }>[];
}

export interface WorkflowGoalNativeEvidenceCatalogOptions {
  readonly lifetime: PreparedWorkflowGoalHostLifetime;
  readonly grant: GoalExecutionDriverGrant;
  readonly capture: CapturedExecutionInputs;
  readonly operationId: string;
  /** Fixed ORIGINAL HOST system namespace, never an actor path. The production
   * factory must select a disjoint original run-owned metadata directory. */
  readonly root: string;
  readonly maximumRecords: number;
  readonly maximumRecordBytes: number;
  readonly maximumTotalBytes: number;
}
export interface WorkflowGoalNativeEvidenceCatalog {
  append(result: GoalNativeSdkResult): Promise<GoalNativeEvidenceReceipt>;
  /** Whole, bounded DATA only. Never reinterpret serialized SDK fields as a
   * live result, grant or source handle. Run outside authenticated handlers. */
  read(receipt: GoalNativeEvidenceReceipt): Promise<string>;
  source(receipt: GoalNativeEvidenceReceipt): Readonly<GoalNativeSdkResultSource>;
  close(): Promise<void>;
}
type Opening = {
  options: WorkflowGoalNativeEvidenceCatalogOptions;
  promise: Promise<WorkflowGoalNativeEvidenceCatalog>;
};
const catalogs = new WeakMap<PreparedWorkflowGoalHostLifetime, Map<string, Opening>>();
const optionKeys = ["lifetime", "grant", "capture", "operationId", "root", "maximumRecords", "maximumRecordBytes", "maximumTotalBytes"] as const;
function optionsData(input: WorkflowGoalNativeEvidenceCatalogOptions): WorkflowGoalNativeEvidenceCatalogOptions {
  if (!input || typeof input !== "object" || types.isProxy(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input)))
    throw new Error("Goal native catalog plain options required");
  const descriptors: Record<string, PropertyDescriptor> = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(descriptors).length !== optionKeys.length || optionKeys.some(key =>
    !Object.hasOwn(descriptors, key) || !("value" in descriptors[key]) || !descriptors[key].enumerable))
    throw new Error("Goal native catalog exact DATA options required");
  return Object.freeze({ lifetime: descriptors.lifetime.value, grant: descriptors.grant.value,
    capture: descriptors.capture.value, operationId: descriptors.operationId.value, root: descriptors.root.value,
    maximumRecords: descriptors.maximumRecords.value, maximumRecordBytes: descriptors.maximumRecordBytes.value,
    maximumTotalBytes: descriptors.maximumTotalBytes.value });
}

/** Inactive paid-outcome catalog component, NOT production activation. Creation
 * requires the genuine original paid driver/capture. Only that transport's
 * private immutable result membership permits append; JSON/hashes/DATA-store
 * receipts cannot mint SDK origin, success, scores, consent or requests.
 *
 * Appending existing issued outcomes is forensic bookkeeping, not a new model
 * effect, so it can finish after the source driver retires. The production
 * factory MUST order its owned SDK-result collection before catalog.close(),
 * and register that joint retirement; this module intentionally does not close
 * early on lifetime abort and lose late original outcomes. It joins only owned
 * storage work, not credential/UI/driver promises. No factory/hook/tool is
 * installed here. Canceled/missing/UNKNOWN evidence is not promoted to success.
 */
export function openWorkflowGoalNativeEvidenceCatalog(input: WorkflowGoalNativeEvidenceCatalogOptions): Promise<WorkflowGoalNativeEvidenceCatalog> {
  let options: WorkflowGoalNativeEvidenceCatalogOptions;
  try {
    options = optionsData(input);
    const { lifetime, grant, capture, operationId } = options;
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);
    const snapshot = goalExecutionCapturedSnapshot(capture);
    if (assertGoalExecutionDriverGrantCurrent(grant, lifetime, 0, operationId, snapshot.profileHash, snapshot.snapshotHash) !== "paid")
      throw new Error("Goal native catalog requires the original paid driver");
    const context = workflowGoalHostExecutionContext(lifetime);
    if (typeof options.root !== "string" || typeof operationId !== "string" ||
        !Number.isSafeInteger(options.maximumRecords) || options.maximumRecords < 1 ||
        options.maximumRecords > context.execution.limits.campaignRequests || context.requestCap === undefined || options.maximumRecords > context.requestCap ||
        !Number.isSafeInteger(options.maximumRecordBytes) || options.maximumRecordBytes < 1 ||
        !Number.isSafeInteger(options.maximumTotalBytes) || options.maximumTotalBytes < options.maximumRecordBytes ||
        options.maximumTotalBytes > context.execution.limits.outputBytes)
      throw new Error("Goal native catalog DATA cap exceeds original declaration");
    const previous = catalogs.get(lifetime)?.get(operationId);
    if (previous) {
      if (optionKeys.some(key => previous.options[key] !== options[key]))
        throw new Error("Goal native catalog identity changed; no replacement/reopen");
      return previous.promise;
    }
    const live = () => {
      assertWorkflowGoalHostLifetimeCurrent(lifetime);
      assertGoalExecutionCaptureBinding(capture, lifetime, 0, operationId);
      if (assertGoalExecutionDriverGrantCurrent(grant, lifetime, 0, operationId, snapshot.profileHash, snapshot.snapshotHash) !== "paid")
        throw new Error("Goal native catalog original paid driver retired");
    };
    const promise = Promise.resolve().then(async () => {
      await assertWorkflowGoalHostLifetimeSourcesCurrent(lifetime);
      await assertGoalExecutionCaptureCurrent(capture);
      live();
      // No arbitrary producer/source promise is included in storage retirement.
      const store: GoalNativeEvidenceStore = await openGoalNativeEvidenceStore({ root: options.root,
        owner: lifetime, ownerId: operationId, epoch: 0, maximumRecords: options.maximumRecords,
        maximumRecordBytes: options.maximumRecordBytes, maximumTotalBytes: options.maximumTotalBytes });
      try { live(); } catch (error) { await store.close(); throw error; }
      const expected = Object.freeze({ lifetime, capture, operationId, profileHash: snapshot.profileHash });
      const entries = new Map<string, { result: GoalNativeSdkResult; promise: Promise<GoalNativeEvidenceReceipt> }>();
      const receipts = new WeakMap<object, Readonly<GoalNativeSdkResultSource>>();
      let retired = false, fenced: Error | undefined, closing: Promise<void> | undefined;
      const fence = (error: unknown): Error => {
        fenced ??= new Error("Goal native catalog UNKNOWN; writes permanently fenced", { cause: error });
        return fenced;
      };
      const source = (receipt: GoalNativeEvidenceReceipt): Readonly<GoalNativeSdkResultSource> => {
        if (!receipt || typeof receipt !== "object" || types.isProxy(receipt) || !receipts.has(receipt))
          throw new Error("Goal native catalog original receipt required");
        return receipts.get(receipt)!;
      };
      const close = () => {
        retired = true;
        closing ??= store.close().then(() => { if (fenced) throw fenced; });
        return closing;
      };
      return Object.freeze({
        append(result: GoalNativeSdkResult): Promise<GoalNativeEvidenceReceipt> {
          if (retired) return Promise.reject(new Error("Goal native catalog closed"));
          if (fenced) return Promise.reject(fenced);
          try {
            const original = observeGoalNativeSdkResultSource(result, expected);
            const old = entries.get(original.id);
            if (old) {
              if (old.result !== result) throw fence(new Error("Goal native catalog original outcome collision"));
              return old.promise;
            }
            const record = encodeGoalNativeEvidenceData({ schema: "goal-native-sdk-evidence/v1", source: original, result }, options.maximumRecordBytes);
            const work = store.put(original.id, record.text).then(receipt => {
              receipts.set(receipt, original); return receipt;
            }).catch(error => { throw fence(error); });
            entries.set(original.id, { result, promise: work });
            return work;
          } catch (error) { return Promise.reject(fence(error)); }
        },
        async read(receipt: GoalNativeEvidenceReceipt): Promise<string> { source(receipt); return store.read(receipt); },
        source,
        close,
      });
    });
    const owned = catalogs.get(lifetime) ?? new Map<string, Opening>();
    owned.set(operationId, { options, promise }); // Reserve BEFORE the first yield; failed openings cannot reopen.
    catalogs.set(lifetime, owned);
    return promise;
  } catch (error) { return Promise.reject(error); }
}
