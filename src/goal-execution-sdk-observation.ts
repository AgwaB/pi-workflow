/** INACTIVE original-lifetime SDK OBSERVATION, not a factory or paid capability.
 * The fixed caller still owes producer/physical-request drain and off-lease use.
 * Workers are source namespaces, NOT an OS/network/same-user sandbox. Metadata
 * filesystem waits are not OS-bounded cleanup; snapshots are not transactions.
 * No SDK import occurs in this parent, and no credential resolver is used.
 */
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { INITIAL_SDK_PACKAGE } from "./goal-initial-sdk-source.js";
import { encodeGoalNativeEvidenceData } from "./goal-native-evidence-codec.js";
import { GOAL_NATIVE_EVIDENCE_LIMITS } from "./goal-native-evidence-store.js";
import {
  goalSdkSyntheticRegimes,
  type GoalSdkSyntheticRegime,
  type GoalSdkSyntheticRegimeId,
} from "./goal-execution-sdk-regimes.js";
import {
  prepareWorkflowGoalNativeModels,
  type WorkflowGoalNativeModelPreparation,
} from "./goal-execution-native-preparation.js";
import {
  describeWorkflowGoalSdkModel,
  type GoalSdkHostModel,
} from "./goal-execution-sdk-host.js";
import {
  collectGoalSdkPublicPackageRoots,
  type GoalSdkPublicPackageRoots,
} from "./goal-execution-sdk-packages.js";
import {
  captureGoalSdkSourceCatalog,
  type GoalSdkSourceCatalog,
  type GoalSdkSourceInstall,
} from "./goal-execution-sdk-source.js";
import {
  captureGoalSdkRealmAssets,
  createGoalSdkRealm,
  decodeGoalSdkBytes,
  goalSdkJson,
  sdkFields,
  validateGoalSdkHeaders,
  GOAL_SDK_DEFAULT_LIMITS,
  type GoalSdkApi,
  type GoalSdkContext,
  type GoalSdkJson,
  type GoalSdkRealm,
  type GoalSdkRealmResult,
  type GoalSdkWireRequest,
} from "./goal-execution-sdk-realm.js";
import {
  assertWorkflowGoalHostLifetimeCurrent,
  assertWorkflowGoalHostLifetimeSourcesCurrent,
  bindWorkflowGoalHostLifetimeFence,
  workflowGoalHostLifetimeSignal,
  type PreparedWorkflowGoalHostLifetime,
} from "./goal-workflow-runtime.js";

const TEXT = "SDK SYNTHETIC OBSERVATION ONLY";
const CONTEXT_SCHEMA = "goal-native-sdk-observation-text-v1";
function context(): GoalSdkContext {
  return {
    messages: [
      {
        role: "user",
        content: "Offline SDK observation; no network or user dataset",
        timestamp: 0,
      },
    ],
  };
}
function fail(code: string): never {
  throw new Error(`GOAL_SDK_OBSERVATION_${code}`);
}
/** GU step 1: closed-vocabulary diagnostic for a failed attempt. Never echoes
 * vendor/SDK text, paths, stack, stdout/stderr or keys; NOT an issuer/authority. */
type NoIssuerStage = "prepare" | "root" | "sources" | "assets" | "observe" | "revalidate" | "issue";
const NO_ISSUER_REALM_REASONS = new Set([
  "original-cancellation", "realm-timeout", "worker-error", "worker-exit-without-result",
  "worker-message-error", "port-message-error", "port-closed-without-result", "worker-frame-invalid",
  "worker-start-error", "host-stop", "sdk-completed", "sdk-error", "sdk-source-mismatch", "worker-protocol",
  "worker-timeout", "second-logical-fetch", "fetch-aborted", "request-invalid", "evidence-limit",
  "broker-timeout", "broker-frame-invalid", "parent-fetch-contract", "parent-fetch-error",
  "response-body-error", "response-metadata-invalid", "response-pull-invalid",
]);
const NO_ISSUER_CODE = /^GOAL_[A-Z0-9]{1,16}(?:_[A-Z0-9]{1,16}){1,10}$/;
function noIssuerCause(stage: NoIssuerStage, error: unknown, realmReason: string | undefined): string {
  let message: unknown;
  try {
    message = error instanceof Error ? Object.getOwnPropertyDescriptor(error, "message")?.value : undefined;
  } catch {
    message = undefined;
  }
  const cause = typeof message === "string" && NO_ISSUER_CODE.test(message) ? message : "UNCLASSIFIED";
  const realm = realmReason === undefined ? "NONE"
    : NO_ISSUER_REALM_REASONS.has(realmReason) ? `REALM_${realmReason.toUpperCase().replace(/-/g, "_")}`
    : /^GOAL_SDK_SOURCE_[A-Z_]{1,100}$/.test(realmReason) && NO_ISSUER_CODE.test(realmReason) ? realmReason : "REALM_UNLISTED";
  return `stage=${stage} cause ${cause} realm ${realm}`;
}
function sha(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
// Only finite, already validated OWN DATA enters these helpers. Never copy a
// lifetime/model/observation handle or freeze caller/vendor/global objects.
function freezeOwned<T>(value: T, seen = new WeakSet<object>()): T {
  if (value !== null && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    for (const child of Object.values(value)) freezeOwned(child, seen);
    Object.freeze(value);
  }
  return value;
}
function copyData<T>(value: T): T {
  const encoded = encodeGoalNativeEvidenceData(
    value,
    GOAL_NATIVE_EVIDENCE_LIMITS.maximumRecordBytes,
  );
  const copy: T = JSON.parse(encoded.text);
  return freezeOwned(copy);
}
function commitment(value: Record<string, unknown>): string {
  return encodeGoalNativeEvidenceData(
    value,
    GOAL_NATIVE_EVIDENCE_LIMITS.maximumRecordBytes,
  ).sha256;
}

/** Pure response DATA ONLY, derived from the inspected four-API offline
 * prototype. No SDK import/start, origin proof, usage/cost or option approval. */
export function goalSdkObservationResponseData(
  api: GoalSdkApi,
  model: string,
): string {
  if (typeof model !== "string" || !model.length || model.length > 256)
    fail("RESPONSE_MODEL_DATA");
  const sse = (events: ({ type: string } & Record<string, unknown>)[]) =>
    events
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join("");
  if (api === "anthropic-messages")
    return sse([
      {
        type: "message_start",
        message: {
          id: "msg_offline",
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 5, output_tokens: 0 },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: TEXT },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 2 },
      },
      { type: "message_stop" },
    ]);
  if (api === "google-generative-ai")
    return `data: ${JSON.stringify({
      candidates: [
        {
          content: {
            role: "model",
            parts: [{ text: TEXT }],
          },
          finishReason: "STOP",
          index: 0,
        },
      ],
      usageMetadata: {
        promptTokenCount: 5,
        candidatesTokenCount: 2,
        totalTokenCount: 7,
      },
      modelVersion: model,
    })}\n\n`;
  if (api !== "openai-responses" && api !== "openai-codex-responses")
    fail("RESPONSE_API_DATA");
  const message = {
    id: "msg_offline",
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: TEXT, annotations: [] }],
  };
  return sse([
    {
      type: "response.created",
      response: {
        id: "resp_offline",
        status: "in_progress",
        model,
        output: [],
      },
    },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...message, status: "in_progress", content: [] },
    },
    {
      type: "response.content_part.added",
      output_index: 0,
      content_index: 0,
      part: { type: "output_text", text: "", annotations: [] },
    },
    {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      delta: TEXT,
    },
    {
      type: "response.output_text.done",
      output_index: 0,
      content_index: 0,
      text: TEXT,
    },
    {
      type: "response.content_part.done",
      output_index: 0,
      content_index: 0,
      part: message.content[0],
    },
    { type: "response.output_item.done", output_index: 0, item: message },
    {
      type: "response.completed",
      response: {
        id: "resp_offline",
        status: "completed",
        model,
        output: [message],
        usage: {
          input_tokens: 5,
          output_tokens: 2,
          total_tokens: 7,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
    },
  ]);
}
export type GoalSdkObservedField =
  | Readonly<{ state: "omitted" | "unknown" }>
  | Readonly<{ state: "present"; value: GoalSdkJson }>;
export interface GoalSdkObservationWireData {
  readonly origin: string;
  readonly pathname: string;
  readonly queryNames: readonly string[];
  readonly querySha256: string;
  readonly headerNames: readonly string[];
  readonly bodyBytes: number;
  readonly bodySha256: string;
  readonly projection: Readonly<{
    state: "json" | "unknown";
    effort: Readonly<Record<string, GoalSdkObservedField>>;
    serializedCap: Readonly<Record<string, GoalSdkObservedField>>;
    temperature: GoalSdkObservedField;
    qualification: "observation-only";
  }>;
}
/** Pure public wire DATA projection: cannot mint producer/source custody. Hash
 * EXACT serialized bytes first. No auth/header/query values or raw body escape.
 * Unknown encoding/JSON stays UNKNOWN; omitted Codex caps are not repaired. */
export function projectGoalSdkObservationWire(
  api: GoalSdkApi,
  value: unknown,
): Readonly<GoalSdkObservationWireData> {
  const wire = sdkFields(JSON.parse(goalSdkJson(value)), [
    "url",
    "method",
    "headers",
    "bodyBase64",
    "redirect",
  ]);
  if (
    typeof wire.url !== "string" ||
    wire.method !== "POST" ||
    wire.redirect !== "error"
  )
    fail("WIRE_DATA");
  const url = new URL(wire.url);
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    fail("WIRE_URL_DATA");
  validateGoalSdkHeaders(wire.headers);
  const bytes = decodeGoalSdkBytes(
    wire.bodyBase64,
    GOAL_SDK_DEFAULT_LIMITS.requestBytes,
  );
  const bodySha256 = sha(bytes);
  const bodyBytes = bytes.byteLength;
  let body: unknown,
    known = false;
  try {
    const encoding = wire.headers.find(
      ([name]) => name === "content-encoding",
    )?.[1];
    const decoded =
      encoding === undefined || encoding === "identity"
        ? bytes
        : encoding === "zstd"
          ? zstdDecompressSync(bytes, {
              maxOutputLength: GOAL_SDK_DEFAULT_LIMITS.requestBytes,
            })
          : null;
    if (decoded !== null) {
      body = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(decoded),
      );
      goalSdkJson(body, GOAL_SDK_DEFAULT_LIMITS.requestBytes);
      known = body !== null && typeof body === "object" && !Array.isArray(body);
    }
  } catch {
    /* Keep exact body commitment, but do not guess compressed/invalid semantics. */
  }
  const field = (path: string): GoalSdkObservedField => {
    if (!known) return { state: "unknown" };
    let at = body;
    for (const key of path.split(".")) {
      if (at === null || typeof at !== "object" || Array.isArray(at))
        return { state: "unknown" };
      const d = Object.getOwnPropertyDescriptor(at, key);
      if (!d) return { state: "omitted" };
      at = d.value;
    }
    // JSON parsed and checked above: this assertion is DATA, never capability.
    return { state: "present", value: at as GoalSdkJson };
  };
  let effortPaths: string[],
    capPaths: string[],
    temperaturePath = "temperature";
  switch (api) {
    case "anthropic-messages":
      effortPaths = ["thinking", "output_config"];
      capPaths = ["max_tokens"];
      break;
    case "openai-responses":
    case "openai-codex-responses":
      effortPaths = ["reasoning"];
      capPaths = ["max_output_tokens"];
      break;
    case "google-generative-ai":
      effortPaths = ["generationConfig.thinkingConfig"];
      capPaths = ["generationConfig.maxOutputTokens"];
      temperaturePath = "generationConfig.temperature";
      break;
    default:
      return fail("WIRE_API_DATA");
  }
  return copyData({
    origin: url.origin,
    pathname: url.pathname,
    queryNames: [...url.searchParams.keys()].sort(),
    querySha256: sha(url.search),
    headerNames: wire.headers.map(([name]) => name).sort(),
    bodyBytes,
    bodySha256,
    projection: {
      state: known ? "json" : "unknown",
      effort: Object.fromEntries(
        effortPaths.map((path) => [path, field(path)]),
      ),
      serializedCap: Object.fromEntries(
        capPaths.map((path) => [path, field(path)]),
      ),
      temperature: field(temperaturePath),
      qualification: "observation-only",
    },
  });
}

type PreparedModel = WorkflowGoalNativeModelPreparation["models"][number];
export interface GoalSdkNativeRunObservation {
  readonly result: Readonly<GoalSdkRealmResult>;
  readonly wire: Readonly<GoalSdkObservationWireData>;
  readonly requestShapeHash: string;
}
export interface GoalSdkNativeRegimeObservation {
  readonly syntheticCredentialRegime: GoalSdkSyntheticRegimeId;
  readonly sdkIdentityHash: string;
  readonly record: GoalSdkNativeRunObservation;
  readonly enforce: GoalSdkNativeRunObservation;
  readonly sourceEnforceInstall: Extract<
    GoalSdkSourceInstall,
    { mode: "enforce" }
  >;
}
export interface WorkflowGoalNativeSdkObservationData {
  readonly schema: "goal-native-sdk-observation-v2";
  readonly rootRunId: string;
  readonly candidateHash: string;
  readonly nativePlan: WorkflowGoalNativeModelPreparation["nativePlan"];
  /** Observation ONLY: later factory compilation/use MUST recheck original ledger. */
  readonly budget: WorkflowGoalNativeModelPreparation["budget"];
  readonly sdkRoot: string;
  readonly publicRoots: GoalSdkPublicPackageRoots;
  readonly catalog: GoalSdkSourceCatalog;
  readonly bootstrapDigest: string;
  readonly contextSchema: typeof CONTEXT_SCHEMA;
  readonly models: readonly Readonly<{
    input: PreparedModel["input"];
    metadata: PreparedModel["metadata"];
    /** Never inferred from the cached provenance hash or synthetic results. */
    actualCredentialKind: "unresolved-not-observed";
    regimes: readonly Readonly<GoalSdkNativeRegimeObservation>[];
  }>[];
}
const observationBrand: unique symbol = Symbol("goal.nativeSdk.observation");
export interface WorkflowGoalNativeSdkObservation {
  readonly [observationBrand]: true;
}
const attempts = new WeakMap<
  PreparedWorkflowGoalHostLifetime,
  ObservationAttempt
>();
const observations = new WeakMap<
  WorkflowGoalNativeSdkObservation,
  {
    attempt: ObservationAttempt;
    data: Readonly<WorkflowGoalNativeSdkObservationData>;
  }
>();

// Strict original nested layout only: no search, alternate root or vendor import.
function installationRoot(sdkRoot: string): string {
  const root = dirname(dirname(dirname(sdkRoot)));
  if (
    // GV: also the product's own pinned CT SDK package (exact path; same pin as the initial lane).
    (basename(root) !== "pi-coding-agent" && root !== INITIAL_SDK_PACKAGE) ||
    sdkRoot !== join(root, "node_modules", "@earendil-works", "pi-ai")
  )
    fail("UNSUPPORTED_ORIGINAL_LAYOUT");
  return root;
}
function sources(sdkRoot: string) {
  const publicRoots = collectGoalSdkPublicPackageRoots({
    installationRoot: installationRoot(sdkRoot),
    sdkRoot,
  });
  const catalog = captureGoalSdkSourceCatalog({
    packageRoots: publicRoots.packageRoots,
  });
  const sdk = catalog.packages.filter((pkg) => pkg.path === sdkRoot);
  if (
    sdk.length !== 1 ||
    sdk[0].name !== "@earendil-works/pi-ai" ||
    sdk[0].version !== "1.5.2"
  )
    fail("SDK_IDENTITY");
  return { publicRoots, catalog }; // Metadata alone is NOT proof of source origin.
}
function exactText(result: GoalSdkRealmResult): boolean {
  const message = result.message;
  if (
    !message ||
    typeof message !== "object" ||
    Array.isArray(message) ||
    !Array.isArray(message.content)
  )
    return false;
  const parts = message.content;
  return (
    parts.length === 1 &&
    parts[0] !== null &&
    typeof parts[0] === "object" &&
    !Array.isArray(parts[0]) &&
    parts[0].type === "text" &&
    parts[0].text === TEXT
  );
}
/** Retained ORIGINAL references from the issuing attempt, never reconstructed
 * from emitted DATA or replaced by a fresh preparation's model handles. */
interface ObservationOriginalReferences {
  readonly prepared: Readonly<WorkflowGoalNativeModelPreparation>;
  readonly sdkRoot: string;
  readonly captured: ReturnType<typeof sources>;
  readonly assets: ReturnType<typeof captureGoalSdkRealmAssets>;
}
class ObservationAttempt {
  readonly promise: Promise<WorkflowGoalNativeSdkObservation>;
  private resolve!: (handle: WorkflowGoalNativeSdkObservation) => void;
  private reject!: (error: unknown) => void;
  private readonly realms: GoalSdkRealm[] = [];
  private original?: ObservationOriginalReferences;
  private currentness?: Promise<void>;
  private closing?: Promise<void>;
  constructor(readonly lifetime: PreparedWorkflowGoalHostLifetime) {
    this.promise = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    void this.promise.catch(() => undefined);
  }
  check(): void {
    assertWorkflowGoalHostLifetimeCurrent(this.lifetime);
    if (this.closing) fail("ATTEMPT_RETIRED");
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    let resolve!: () => void, reject!: (error: unknown) => void;
    this.closing = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    void this.closing.catch(() => undefined); // Publish BEFORE synchronous stop callbacks.
    const owned = [...this.realms];
    let stopFailed = false;
    for (const realm of owned) {
      try {
        realm.stop();
      } catch {
        stopFailed = true;
      }
    }
    void Promise.allSettled(owned.map((realm) => realm.result)).then(
      (results) => {
        if (
          stopFailed ||
          results.some(
            (result) =>
              result.status === "rejected" ||
              result.value.unresolved ||
              result.value.thread === "unresolved" ||
              result.value.broker.unresolved ||
              result.value.broker.cleanupFailed,
          )
        )
          reject(new Error("GOAL_SDK_OBSERVATION_OWNED_CLEANUP_UNRESOLVED"));
        else resolve();
      },
    );
    return this.closing; // NEVER preparation/outer-driver/UI/credential/Root drain.
  }
  start(): void {
    void this.run().then(this.resolve, this.reject);
  }
  refuse(): void {
    void this.close();
    this.reject(new Error("GOAL_SDK_OBSERVATION_LIFETIME_UNAVAILABLE"));
  }
  originalModel(bindingId: string): GoalSdkHostModel {
    this.check();
    if (!this.original) fail("ORIGINAL_REFERENCES_REQUIRED");
    const row = this.original.prepared.models.find((row) => row.input.id === bindingId);
    if (!row) fail("ORIGINAL_MODEL_BINDING_REQUIRED");
    try {
      const current = describeWorkflowGoalSdkModel(row.handle); // ORIGINAL H1 only.
      if (JSON.stringify(current) !== JSON.stringify(row.metadata))
        fail("MODEL_DRIFT");
      this.check(); // Fence retirement after the fixed metadata callbacks too.
      return row.handle;
    } catch {
      void this.close(); // Latch retirement synchronously; ONLY fixed owned realms.
      fail("MODEL_CURRENTNESS_FAILED_ATTEMPT_RETIRED");
    }
  }
  checkOriginalModels(): void {
    this.check();
    if (!this.original) fail("ORIGINAL_REFERENCES_REQUIRED");
    for (const row of this.original.prepared.models) {
      const current = describeWorkflowGoalSdkModel(row.handle);
      if (JSON.stringify(current) !== JSON.stringify(row.metadata))
        fail("MODEL_DRIFT");
    }
    this.check(); // A fixed host metadata callback cannot bypass retirement.
  }
  /** Fixed off-lease/off-authenticated-handler restriction, NOT a synchronous
   * physical-dispatch guard. Metadata/source waits are not bounded or atomic. */
  assertCurrent(): Promise<void> {
    this.check();
    if (this.currentness) return this.currentness;
    let resolve!: () => void, reject!: (error: unknown) => void;
    const pending = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    this.currentness = pending; // Publish BEFORE the fixed check callback runs.
    void pending.catch(() => undefined);
    void (async () => {
      try {
        await this.revalidateOriginal();
        this.checkOriginalModels();
        this.currentness = undefined; // ONLY success permits a later fresh check.
        resolve();
      } catch {
        // Latch retirement before yielding; join ONLY existing owned realms.
        try {
          await this.close();
        } catch (error) {
          reject(error);
          return;
        }
        reject(new Error("GOAL_SDK_OBSERVATION_CURRENTNESS_FAILED_ATTEMPT_RETIRED"));
      }
    })();
    return pending;
  }
  /** Shared issuance/currentness validation; fresh DATA only supplements the
   * retained original references. Budget counters are observations, not pins or
   * remaining-request permission; whole headroom belongs to the later factory. */
  private async revalidateOriginal(): Promise<
    Readonly<WorkflowGoalNativeModelPreparation>
  > {
    this.checkOriginalModels();
    const original = this.original;
    if (!original) fail("ORIGINAL_REFERENCES_REQUIRED");
    const { prepared, sdkRoot, captured, assets } = original;
    const fresh = await prepareWorkflowGoalNativeModels(this.lifetime);
    this.checkOriginalModels();
    if (
      fresh.rootRunId !== prepared.rootRunId ||
      fresh.candidateHash !== prepared.candidateHash ||
      fresh.nativePlan.nativePlanHash !== prepared.nativePlan.nativePlanHash ||
      JSON.stringify(fresh.nativePlan) !== JSON.stringify(prepared.nativePlan) ||
      fresh.models.length !== prepared.models.length
    )
      fail("PREPARATION_DRIFT");
    await assertWorkflowGoalHostLifetimeSourcesCurrent(this.lifetime);
    this.checkOriginalModels();
    assets.assertCurrent();
    const recaptured = sources(sdkRoot);
    if (
      captured.catalog.digest !== recaptured.catalog.digest ||
      JSON.stringify(captured.catalog.node) !== JSON.stringify(recaptured.catalog.node) ||
      JSON.stringify(captured.publicRoots) !== JSON.stringify(recaptured.publicRoots)
    )
      fail("SOURCE_DRIFT");
    for (const [index, row] of prepared.models.entries()) {
      const current = describeWorkflowGoalSdkModel(row.handle);
      if (
        JSON.stringify(current) !== JSON.stringify(row.metadata) ||
        JSON.stringify(fresh.models[index].metadata) !== JSON.stringify(row.metadata) ||
        JSON.stringify(fresh.models[index].input) !== JSON.stringify(row.input)
      )
        fail("MODEL_DRIFT");
    }
    for (const realm of this.realms) realm.assertSourceCurrent();
    assets.assertCurrent();
    this.checkOriginalModels();
    return fresh;
  }
  private async run(): Promise<WorkflowGoalNativeSdkObservation> {
    let stage: NoIssuerStage = "prepare";
    let realmReason: string | undefined;
    try {
      this.check();
      const prepared = await prepareWorkflowGoalNativeModels(this.lifetime);
      this.check();
      stage = "root";
      const sdkRoot = prepared.models[0]?.metadata.sdkRoot;
      if (
        !sdkRoot ||
        prepared.models.some((row) => row.metadata.sdkRoot !== sdkRoot)
      )
        fail("ONE_ORIGINAL_ROOT_REQUIRED");
      stage = "sources";
      const captured = sources(sdkRoot);
      stage = "assets";
      const assets = captureGoalSdkRealmAssets();
      this.check();
      assets.assertCurrent();
      this.original = { prepared, sdkRoot, captured, assets };
      const models: WorkflowGoalNativeSdkObservationData["models"][number][] =
        [];
      const observe = async (
        row: PreparedModel,
        source: GoalSdkSourceInstall,
        regime: Readonly<GoalSdkSyntheticRegime>,
      ): Promise<GoalSdkNativeRunObservation> => {
        this.check();
        assets.assertCurrent();
        const metadata = describeWorkflowGoalSdkModel(row.handle);
        if (
          metadata.metadataHash !== row.metadata.metadataHash ||
          metadata.authSourceHash !== row.metadata.authSourceHash
        )
          fail("MODEL_DRIFT");
        let wireData: Readonly<GoalSdkObservationWireData> | undefined;
        const onFetch = (
          wire: GoalSdkWireRequest,
          signal: AbortSignal,
        ): Response => {
          this.check();
          signal.throwIfAborted();
          assets.assertCurrent();
          if (wireData || wire.method !== "POST")
            fail("ONE_SYNTHETIC_POST_REQUIRED");
          wireData = projectGoalSdkObservationWire(metadata.model.api, wire);
          return new Response(
            goalSdkObservationResponseData(
              metadata.model.api,
              metadata.model.id,
            ),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        };
        const realm = createGoalSdkRealm(
          {
            sdkRoot,
            apiKey: regime.syntheticKey,
            request: {
              model: metadata.model,
              options: metadata.options,
              context: context(),
            },
            limits: { ...GOAL_SDK_DEFAULT_LIMITS },
            source,
            onFetch,
          },
          workflowGoalHostLifetimeSignal(this.lifetime),
        );
        this.realms.push(realm); // Track the fixed owned result BEFORE the first yield.
        this.check();
        const result = await realm.result;
        this.check();
        describeWorkflowGoalSdkModel(row.handle);
        this.checkOriginalModels();
        realmReason = result.sourceFailure ?? result.reason; // Closed vocabulary only.
        realm.assertSourceCurrent();
        assets.assertCurrent();
        if (
          result.bootstrapDigest !== assets.digest ||
          result.outcome !== "completed" ||
          result.thread !== "exited" ||
          result.unresolved ||
          result.broker.unresolved ||
          result.broker.cleanupFailed ||
          result.sourceFailure !== null ||
          !result.sourceProof ||
          !wireData ||
          wireData.projection.state !== "json" ||
          result.broker.logicalFetches !== 1 ||
          result.broker.forwardedFetches !== 1 ||
          !exactText(result) ||
          result.sourceProof.catalogDigest !== captured.catalog.digest ||
          result.sourceProof.entryParentURL !== assets.workerURL ||
          (source.mode === "enforce" &&
            result.sourceProof.digest !== source.proof.digest)
        )
          fail("REALM_NOT_OBSERVED");
        return copyData({
          result,
          wire: wireData,
          requestShapeHash: commitment({
            schema: "goal-native-sdk-observation-wire-v2",
            syntheticCredentialRegime: regime.id,
            input: row.input,
            metadataHash: metadata.metadataHash,
            api: metadata.model.api,
            contextSchema: CONTEXT_SCHEMA,
            wire: wireData,
          }),
        });
      };
      stage = "observe";
      for (const row of prepared.models) {
        this.check();
        const listed = goalSdkSyntheticRegimes({ api: row.metadata.model.api,
          provider: row.metadata.model.provider, baseUrl: row.metadata.model.baseUrl });
        const regimes: Readonly<GoalSdkNativeRegimeObservation>[] = [];
        for (const regime of listed.regimes) {
          this.check();
          const record = await observe(row, {
            catalog: captured.catalog,
            entryParentURL: assets.workerURL,
            mode: "record",
          }, regime);
          this.checkOriginalModels();
          if (!record.result.sourceProof) fail("RECORD_PROOF_REQUIRED");
          const sourceEnforceInstall: Extract<
            GoalSdkSourceInstall,
            { mode: "enforce" }
          > = {
            catalog: captured.catalog,
            entryParentURL: assets.workerURL,
            mode: "enforce",
            proof: record.result.sourceProof,
          };
          const enforce = await observe(row, sourceEnforceInstall, regime);
          this.checkOriginalModels();
          regimes.push({
            syntheticCredentialRegime: regime.id,
            record,
            enforce,
            sourceEnforceInstall,
            sdkIdentityHash: commitment({
              schema: "goal-native-sdk-observation-identity-v2",
              syntheticCredentialRegime: regime.id,
              sdkRoot,
              node: captured.catalog.node,
              catalogDigest: captured.catalog.digest,
              proofDigest: record.result.sourceProof.digest,
              bootstrapDigest: assets.digest,
              metadataHash: row.metadata.metadataHash,
              authSourceHash: row.metadata.authSourceHash,
              api: row.metadata.model.api,
            }),
          });
        }
        models.push({
          input: row.input,
          metadata: row.metadata,
          actualCredentialKind: listed.actualCredentialKind,
          regimes,
        });
      }
      // Preparation snapshots are NOT forever current. Use the SAME fixed
      // original-reference validation for issuance and later async restriction.
      stage = "revalidate";
      const fresh = await this.revalidateOriginal();
      this.checkOriginalModels();
      stage = "issue";
      // Reuse immutable OWN helper DATA (not vendor objects), sharing the large
      // catalog across installs instead of serializing a copy for every model.
      const data = freezeOwned<WorkflowGoalNativeSdkObservationData>({
        schema: "goal-native-sdk-observation-v2",
        rootRunId: prepared.rootRunId,
        candidateHash: prepared.candidateHash,
        nativePlan: prepared.nativePlan,
        budget: fresh.budget,
        sdkRoot,
        ...captured,
        bootstrapDigest: assets.digest,
        contextSchema: CONTEXT_SCHEMA,
        models,
      });
      this.checkOriginalModels(); // Private issuance is SYNCHRONOUS after every owned await.
      const handle = Object.freeze({ [observationBrand]: true as const });
      observations.set(handle, { attempt: this, data });
      return handle;
    } catch (error) {
      await this.close(); // A failed/UNKNOWN attempt can NEVER reopen or retry.
      fail(`ATTEMPT_FAILED_NO_ISSUER ${noIssuerCause(stage, error, realmReason)}`);
    }
  }
}

/** Takes ONLY a genuine opaque original lifetime. One private attempt forever;
 * no actor callbacks/roots/options, no native HTTP, auth or new request ledger. */
export async function observeWorkflowGoalNativeSdk(
  lifetime: PreparedWorkflowGoalHostLifetime,
): Promise<WorkflowGoalNativeSdkObservation> {
  assertWorkflowGoalHostLifetimeCurrent(lifetime); // FIRST: before FS/SDK/reflection.
  const prior = attempts.get(lifetime);
  if (prior) {
    prior.check(); // A previously issued promise cannot reopen a retired attempt.
    return prior.promise;
  }
  const attempt = new ObservationAttempt(lifetime);
  attempts.set(lifetime, attempt); // Publish state AND native promise before callbacks.
  try {
    bindWorkflowGoalHostLifetimeFence(lifetime, () => attempt.close());
    attempt.check();
  } catch {
    attempt.refuse();
    return attempt.promise;
  }
  attempt.start();
  return attempt.promise;
}
/** Async ORIGINAL-reference restriction ONLY, outside leases/authenticated
 * handlers. Returns no observation, grant or currentness token. Historical DATA
 * never certifies current sources, remaining budget or a future physical send.
 * Lifetime cleanup MUST NOT join this source wait/currentness promise. */
export async function assertWorkflowGoalNativeSdkObservationCurrent(
  lifetime: PreparedWorkflowGoalHostLifetime,
  handle: WorkflowGoalNativeSdkObservation,
): Promise<void> {
  assertWorkflowGoalHostLifetimeCurrent(lifetime); // FIRST: before lookup/reflection/FS.
  const state = observations.get(handle);
  if (!state || state.attempt.lifetime !== lifetime)
    fail("ORIGINAL_OBSERVATION_REQUIRED");
  try {
    await state.attempt.assertCurrent();
    state.attempt.checkOriginalModels(); // Fence this caller's late continuation too.
  } catch {
    await state.attempt.close(); // Coalesced fixed realm results, NEVER this check.
    fail("CURRENTNESS_FAILED_ATTEMPT_RETIRED");
  }
}
/** Readonly historical DATA observer, not a current-source/budget certificate.
 * Copied/foreign handles and another lifetime cannot reconstruct private custody. */
export function describeWorkflowGoalNativeSdkObservation(
  lifetime: PreparedWorkflowGoalHostLifetime,
  handle: WorkflowGoalNativeSdkObservation,
): Readonly<WorkflowGoalNativeSdkObservationData> {
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const state = observations.get(handle);
  if (!state || state.attempt.lifetime !== lifetime)
    fail("ORIGINAL_OBSERVATION_REQUIRED");
  state.attempt.check();
  return state.data;
}

/** HOST ONLY retained metadata-custody reference, never an actor API or paid/
 * callback permission. FIRST original lifetime, then private issued membership,
 * same-life/nonretired attempt, primitive ID, ORIGINAL prepared row and direct
 * current metadata. JSON/hashes cannot reconstruct this already captured H1.
 * Long source revalidation remains the separate off-lease async restriction. */
export function workflowGoalNativeSdkObservationModel(
  lifetime: PreparedWorkflowGoalHostLifetime,
  handle: WorkflowGoalNativeSdkObservation,
  bindingId: string,
): GoalSdkHostModel {
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const state = observations.get(handle);
  if (!state || state.attempt.lifetime !== lifetime)
    fail("ORIGINAL_OBSERVATION_REQUIRED");
  state.attempt.check();
  if (typeof bindingId !== "string") fail("PRIMITIVE_BINDING_ID_REQUIRED");
  return state.attempt.originalModel(bindingId);
}
