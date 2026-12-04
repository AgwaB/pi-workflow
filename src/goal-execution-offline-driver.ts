import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, openSync, readSync, realpathSync, writeSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { types } from "node:util";
import { Worker } from "node:worker_threads";
import { digest, goalHash, goalJson, GOAL_MAX_BYTES, GOAL_MAX_EVENTS, id, nat, obj, parse } from "./goal-json.js";
import { assertGoalExecutionCaptureBinding, assertGoalExecutionCaptureCurrent, goalExecutionCapturedSnapshot,
  goalExecutionDockerInputs, readGoalExecutionCapturedFile, type CapturedExecutionInputs } from "./goal-execution-capture.js";
import { runGoalDockerScoredJob as runGoalDockerJob, readGoalDockerScoredOutput, type GoalDockerScoredJobResult } from "./goal-execution-docker.js";
import { type GoalExecutionBridgeData, type GoalExecutionBridgeFrame, type GoalExecutionBridgeResponse } from "./goal-execution-bridge.js";
import { assertGoalExecutionDriverGrantCurrent, type GoalExecutionDriverGrant, type GoalExecutionDriverOutcome,
  type GoalExecutionProfile, type GoalExecutionRequest } from "./goal-execution-session.js";
import { parseGoalCampaignNativePlanText } from "./goal-execution-native-preparation.js";
import { compileGoalCampaignScheduleGeometry, type GoalCampaignAgent } from "./goal-execution-plan.js";
import { loadGoalExecutionRunnerProtocol } from "./goal-execution-runner-protocol.js";
import { parseGoalNativeOutputPublication } from "./goal-execution-publication.js";
import { inspectGoalSdkHostMetadata, workflowGoalOfflineSdkSource } from "./goal-execution-sdk-host.js";
import { readGoalSdkAssetBytes } from "./goal-execution-sdk-assets.js";
import { collectGoalSdkPublicPackageRoots } from "./goal-execution-sdk-packages.js";
import { captureGoalSdkSourceCatalog, snapshotGoalSdkSourceInstall, type GoalSdkSourceCatalog, type GoalSdkSourceProof } from "./goal-execution-sdk-source.js";
import { captureGoalSdkRealmAssets, createGoalSdkRealm, sdkFields, validateGoalSdkLimits, validateGoalSdkRequest,
  type GoalSdkContext, type GoalSdkRealm, type GoalSdkRealmResult, type GoalSdkRequest } from "./goal-execution-sdk-realm.js";
import { goalSdkObservationResponseData, projectGoalSdkObservationWire } from "./goal-execution-sdk-observation.js";
import { goalSdkSyntheticRegimes } from "./goal-execution-sdk-regimes.js";
import { assertGoalSdkDeclaredNumericWireOptions } from "./goal-execution-sdk-strict-wire.js";
import { encodeGoalNativeEvidenceData } from "./goal-native-evidence-codec.js";
import { assertGoalNativeAgentRequestOrder, encodeGoalNativeScoreInput, parseGoalNativeScoreDataText, validateGoalNativeScoreOutput,
  type GoalNativeScoreInputData, type GoalNativeScoreRequest } from "./goal-execution-native-score.js";
import { pageGoalNativeEvidenceData } from "./goal-native-evidence-page.js";
import { openGoalNativeEvidenceStore, type GoalNativeEvidenceReceipt, type GoalNativeEvidenceStore } from "./goal-native-evidence-store.js";
import { workflowGoalNativeRunPaths } from "./goal-native-run-paths.js";
import { assertWorkflowGoalHostLifetimeCurrent, assertWorkflowGoalHostLifetimeSourcesCurrent,
  bindWorkflowGoalHostLifetimeFence, workflowGoalHostExecutionBudgetSnapshot, workflowGoalHostExecutionContext,
  type PreparedWorkflowGoalHostLifetime } from "./goal-workflow-runtime.js";

/** Bounded, diagnostic-only text naming why an offline job did not complete.
 * Evidence DATA only: it never changes offline-failed, retries or grants. */
export function goalOfflineFailureReason(input: Readonly<{ errors: readonly string[]; jobStatus: string;
  entryExitCode: number | null; bridgePhase: string | null; exactFinal: boolean; finalSeen: boolean;
  scoringState: string; scoringFailure: string | null; coverage: boolean; pending: boolean;
  /** First original SDK row / record refusal cause (root cause precedes Docker cancellation). */
  sdkFailure?: string | null }>): string {
  const parts: string[] = [`job ${input.jobStatus}`];
  if (input.entryExitCode !== 0) parts.push(`entry exit ${input.entryExitCode ?? "none"}`);
  if (input.bridgePhase !== "completed") parts.push(`bridge ${input.bridgePhase ?? "none"}`);
  if (!input.exactFinal || !input.finalSeen) parts.push("no final frame");
  if (input.scoringState === "failed") parts.push(`scoring failed: ${String(input.scoringFailure ?? "unknown").slice(0, 200)}`);
  else if (input.scoringState !== "ready") parts.push(`scoring ${input.scoringState}`);
  if (!input.coverage) parts.push("trial coverage incomplete");
  if (input.pending) parts.push("request pending");
  const head = parts.join("; ");
  const cause = input.sdkFailure ? `${String(input.sdkFailure).slice(0, 300)} | ` : "";
  let text = `${cause}${input.errors.slice(0, 8).map(error => String(error).slice(0, 200)).join("; ")}${input.errors.length ? " | " : ""}${head}`;
  if (text.length > 1000) text = `${text.slice(0, 999)}…`;
  return text;
}

/** Fixed engineering choices, NOT model/science defaults. Every value is in the
 * offline profile commitment and retained evidence. No paid port is installed. */
export const WORKFLOW_GOAL_OFFLINE_TECHNICAL_PROFILE = Object.freeze({
  schema: "goal-offline-technical-v1", qualification: "offline-public-source-only",
  sdkVersion: "1.5.2", sdkTransport: "sse", sdkMaxRetries: 0, sdkDisableContinuation: true, sdkCacheRetention: "none",
  cpus: 1, dockerExecutable: "/usr/local/bin/docker",
  daemon: "desktop-homedir/.docker/run/docker.sock", goalHeadroomRequests: 1,
  pendingRequests: 1, contextChunkBytes: 2048, resultPageBytes: 2048, supportedAgentTools: 0,
  controlFrameBytes: 16384, controlPayloadBytes: 14000, controlFrames: GOAL_MAX_EVENTS,
  controlOperationMs: 10000, dockerControlMs: 10000, metadataMs: 30000,
  sdkWallMs: 60000, sdkOperationMs: 10000, sdkExitMs: 2000,
  sdkRequestBytes: 256 * 1024, sdkResponseBytes: 1024 * 1024, sdkChunkBytes: 8192,
  sdkEvidenceBytes: 1024 * 1024, sdkEventBytes: 65536, sdkEvents: 1024,
  outputPartition: "stdout-quarter-stderr-quarter-records-remainder",
  syntheticCoverage: "every-submitted-trial-agent-all-profile-regimes-record-and-enforce",
  finalHandshake: "request-final-then-bridge-final-frame",
  scoring: "one-owned-container-independent-entry-and-scorer-exec", scorePreparation: "async-submit-status-original-clock",
  network: "fixed-private-synthetic-SSE-only", numericWire: "strict-declared", scientificEligibility: "not-established",
} as const);
const T = WORKFLOW_GOAL_OFFLINE_TECHNICAL_PROFILE;
const MODEL_SOURCE_SHA256 = "f23dda9e5a472f9556c9b834d924504b771af8275d17a49496100a4f4b91e2dc";
const PROFILE_ID = "offline-fixed-v1";
function sha(value: string | Uint8Array): string { return createHash("sha256").update(value).digest("hex"); }
function fail(code: string): never { throw new Error(`GOAL_OFFLINE_${code}`); }
function own(value: unknown, keys: readonly string[]): Record<string, unknown> {
  // sdkFields reads only descriptor-validated fields; copy so later reads cannot
  // follow mutable caller aliases. No callback/authority can arrive in DATA.
  const data = sdkFields(value, keys);
  return Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(data, key)!.value]));
}
function freeze<TValue>(value: TValue): TValue {
  if (value && typeof value === "object") { for (const v of Object.values(value)) freeze(v); Object.freeze(value); }
  return value;
}
function authority(lifetime: PreparedWorkflowGoalHostLifetime) {
  const context = workflowGoalHostExecutionContext(lifetime);
  if ((context.execution as { mode?: unknown }).mode !== "offline-only" ||
      !context.allowedEffects.includes("execute-offline")) fail("EXPLICIT_OFFLINE_AUTHORITY_REQUIRED");
  return context;
}
/** Inert deterministic host-selected profile. No FS, SDK import or auth lookup. */
export function workflowGoalOfflineExecutionProfile(lifetime: PreparedWorkflowGoalHostLifetime): Readonly<GoalExecutionProfile> {
  assertWorkflowGoalHostLifetimeCurrent(lifetime);
  const context = authority(lifetime), source = workflowGoalOfflineSdkSource(lifetime);
  if (source.version !== "1.5.2" || source.qualification !== "offline-public-source-only") fail("PUBLIC_SDK_SOURCE_REQUIRED");
  return Object.freeze({ id: PROFILE_ID, kind: "offline", profileHash: goalHash({
    schema: "goal-offline-profile-v1", rootRunId: context.rootRunId, definitionHash: context.definitionHash,
    execution: context.execution, allowedEffects: context.allowedEffects, writePaths: context.writePaths,
    readPaths: context.readPaths, source, technical: T,
  }) });
}

/** Bounded finite DATA text decoder. NOT the unchanged integer authority codec.
 * A scanner rejects duplicate/escaped aliases BEFORE JSON.parse; canonical DATA
 * spelling preserves fractions and -0. Malformed UTF-8 and lone surrogates refuse. */
export function parseWorkflowGoalOfflineContextText(text: unknown, maximumBytes: number): GoalSdkContext {
  if (typeof text !== "string" || !Number.isSafeInteger(maximumBytes) || maximumBytes < 1 ||
      maximumBytes > GOAL_MAX_BYTES || Buffer.byteLength(text, "utf8") > maximumBytes ||
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text)) fail("CONTEXT_UTF8_BOUND");
  let at = 0, nodes = 0;
  const ws = () => { while (/[\t\n\r ]/.test(text[at] ?? "x")) at++; };
  const string = (): string => {
    const start = at++;
    while (at < text.length) {
      const char = text[at++];
      if (char === "\\") at++;
      else if (char === '"') {
        const value: unknown = JSON.parse(text.slice(start, at));
        if (typeof value !== "string") fail("CONTEXT_STRING");
        return value;
      }
    }
    return fail("CONTEXT_JSON");
  };
  const visit = (depth: number): void => {
    if (++nodes > 20000 || depth > 24) fail("CONTEXT_COMPLEXITY");
    ws(); const char = text[at];
    if (char === '"') { string(); return; }
    if (char === "{" || char === "[") {
      at++; const end = char === "{" ? "}" : "]", keys = new Set<string>(); ws();
      if (text[at] === end) { at++; return; }
      for (;;) {
        ws();
        if (char === "{") {
          if (text[at] !== '"') fail("CONTEXT_JSON");
          const key = string();
          if (["__proto__", "constructor", "prototype"].includes(key) || keys.has(key)) fail("CONTEXT_DUPLICATE_OR_ALIASED_KEY");
          keys.add(key); ws(); if (text[at++] !== ":") fail("CONTEXT_JSON");
        }
        visit(depth + 1); ws();
        if (text[at] === end) { at++; return; }
        if (text[at++] !== ",") fail("CONTEXT_JSON");
      }
    }
    const start = at;
    while (at < text.length && !/[\s,}\]]/.test(text[at])) at++;
    if (at === start) fail("CONTEXT_JSON");
    const value: unknown = JSON.parse(text.slice(start, at));
    if (value !== null && typeof value !== "boolean" && !(typeof value === "number" && Number.isFinite(value))) fail("CONTEXT_FINITE_DATA");
  };
  visit(0); ws(); if (at !== text.length) fail("CONTEXT_JSON");
  const data: unknown = JSON.parse(text);
  if (encodeGoalNativeEvidenceData(data, maximumBytes).text !== text) fail("CONTEXT_NONCANONICAL_DATA");
  own(data, Object.hasOwn(data as object, "systemPrompt")
    ? Object.hasOwn(data as object, "tools") ? ["messages", "systemPrompt", "tools"] : ["messages", "systemPrompt"]
    : Object.hasOwn(data as object, "tools") ? ["messages", "tools"] : ["messages"]);
  if (!Array.isArray((data as GoalSdkContext).messages)) fail("CONTEXT_MESSAGES");
  return freeze(data as GoalSdkContext); // Full model-bound DTO check occurs before SDK start.
}

interface OriginalRun {
  readonly request: Readonly<GoalExecutionRequest>;
  readonly capture: CapturedExecutionInputs;
  readonly receipts: Map<string, GoalNativeEvidenceReceipt>;
  store?: GoalNativeEvidenceStore;
  close: () => Promise<void>;
  complete: boolean;
}
const originals = new WeakMap<PreparedWorkflowGoalHostLifetime, Map<string, OriginalRun>>();
const allocated = new WeakSet<GoalExecutionDriverGrant>();
function originalRun(lifetime: PreparedWorkflowGoalHostLifetime, operationId: string): OriginalRun {
  assertWorkflowGoalHostLifetimeCurrent(lifetime); id(operationId);
  const original = originals.get(lifetime)?.get(operationId);
  if (!original || original.request.operationId !== operationId || !original.store) fail("ORIGINAL_EVIDENCE_UNAVAILABLE");
  assertGoalExecutionCaptureBinding(original.capture, lifetime, 0, operationId);
  return original;
}
/** HOST ONLY. Public IDs/hashes/copies do not authorize reads. The same genuine
 * lifetime and privately issued operation/store receipt are checked every time. */
export async function readWorkflowGoalOfflineEvidence(lifetime: PreparedWorkflowGoalHostLifetime, operationId: string, recordId: string): Promise<string> {
  const run = originalRun(lifetime, operationId); id(recordId);
  const receipt = run.receipts.get(recordId);
  if (!receipt) fail("ORIGINAL_RECEIPT_REQUIRED");
  const text = await run.store!.read(receipt);
  originalRun(lifetime, operationId); return text;
}
export async function pageWorkflowGoalOfflineEvidence(lifetime: PreparedWorkflowGoalHostLifetime, operationId: string, recordId: string, offset: number) {
  return pageGoalNativeEvidenceData(await readWorkflowGoalOfflineEvidence(lifetime, operationId, recordId), offset);
}
export function workflowGoalOfflineEvidenceRecords(lifetime: PreparedWorkflowGoalHostLifetime, operationId: string) {
  const run = originalRun(lifetime, operationId);
  return Object.freeze([...run.receipts.values()].map(receipt => receipt.view));
}
/** Bounded raw-owned resource retirement, never Core.stop/Root revocation. */
export function stopWorkflowGoalOfflineDriverOwned(lifetime: PreparedWorkflowGoalHostLifetime): Promise<void> {
  const owned = [...(originals.get(lifetime)?.values() ?? [])];
  return Promise.allSettled(owned.map(run => run.close())).then(results => {
    if (results.some(result => result.status === "rejected")) fail("OWNED_CLEANUP_UNRESOLVED");
  });
}

// The ONLY SDK metadata import runs in this newly written private file-backed
// worker, after the original offline grant. Import static catalog DATA, NEVER
// Models(), registry/getAvailable/auth/credentials or a provider collection.
function metadataRuntimeSource(sourceModuleURL: string, evidenceCodecURL: string, sdkRoot: string): string {
  return `import {parentPort,workerData} from 'node:worker_threads';\n` +
    `import {installGoalSdkSourceGuard} from ${JSON.stringify(sourceModuleURL)};\n` +
    `import {encodeGoalNativeEvidenceData} from ${JSON.stringify(evidenceCodecURL)};\n` +
    `globalThis.fetch=()=>{throw new Error('OFFLINE_METADATA_NETWORK_REFUSED')};\n` +
    `globalThis.WebSocket=class{constructor(){throw new Error('OFFLINE_METADATA_NETWORK_REFUSED')}};\n` +
    `for(const k of ['log','info','warn','error','debug','trace'])console[k]=()=>{};\n` +
    `try { const guard=installGoalSdkSourceGuard(workerData.source);\n` +
    `const {MODELS}=await import(${JSON.stringify(pathToFileURL(join(sdkRoot, "dist/models.generated.js")).href)});\n` +
    `const models=workerData.inputs.map(i=>{const p=MODELS[i.provider];if(!p||!Object.hasOwn(p,i.model))throw new Error('MISSING_STATIC_MODEL');return p[i.model]});\n` +
    `parentPort.postMessage(encodeGoalNativeEvidenceData({models,proof:guard.snapshot(),failure:guard.failureCode()},workerData.maximumBytes).text);\n` +
    `} catch {parentPort.postMessage(null)} finally {parentPort.close()}\n`;
}
function writeOwnedFile(path: string, bytes: Uint8Array, mode: number): void {
  const parent = dirname(path), info = lstatSync(parent, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(parent) !== parent ||
      typeof process.getuid !== "function" || info.uid !== BigInt(process.getuid()) ||
      (info.mode & 0o700n) !== 0o700n || (info.mode & 0o022n) !== 0n) fail("RUNTIME_PARENT");
  const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, mode);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const count = writeSync(fd, bytes, offset, bytes.length - offset);
      if (count < 1) fail("RUNTIME_WRITE"); offset += count;
    }
    fsyncSync(fd);
    const now = fstatSync(fd, { bigint: true });
    if (!now.isFile() || now.nlink !== 1n || now.uid !== info.uid || (now.mode & 0o7777n) !== BigInt(mode) || now.size !== BigInt(bytes.length)) fail("RUNTIME_FILE");
  } finally { closeSync(fd); }
  const parentFd = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(parentFd); } finally { closeSync(parentFd); }
}
function writeMetadataRuntime(path: string, text: string): void {
  writeOwnedFile(path, Buffer.from(text, "utf8"), 0o600);
  if (sha(readGoalSdkAssetBytes(path, 1024 * 1024)) !== sha(text)) fail("RUNTIME_SOURCE");
}

/** The SDK public source catalog (every package file hash) is large host DATA
 * (~1.5 MB for the pinned SDK), far beyond a declared-output record partition.
 * The original 'source' record carries it BY REFERENCE: an owned, immutable
 * (0400, O_EXCL, no-follow, nlink 1) content-addressed blob beside the run's
 * evidence catalog, bound by sha256 + exact bytes + catalog digest. Every read
 * re-verifies bytes/hash and re-validates the catalog schema and digest. */
export const GOAL_OFFLINE_SOURCE_CATALOG_MAX_BYTES = 64 * 1024 * 1024;
export interface GoalOfflineSourceCatalogReference {
  readonly schema: "goal-offline-sdk-catalog-blob-v1";
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly digest: string;
  readonly packages: number;
  readonly files: number;
}
const catalogRefKeys = ["schema", "path", "sha256", "bytes", "digest", "packages", "files"];
export function writeGoalOfflineSourceCatalogBlob(parent: string, operationId: string, catalog: GoalSdkSourceCatalog): Readonly<GoalOfflineSourceCatalogReference> {
  id(operationId);
  let encoded: ReturnType<typeof encodeGoalNativeEvidenceData>;
  try { encoded = encodeGoalNativeEvidenceData(catalog, GOAL_OFFLINE_SOURCE_CATALOG_MAX_BYTES); }
  catch { return fail("SOURCE_CATALOG_CAPACITY_OR_INVALID_DATA"); }
  const path = join(parent, `goal-native-sdk-catalog-${operationId}-${encoded.sha256}.json`);
  writeOwnedFile(path, Buffer.from(encoded.text, "utf8"), 0o400);
  const reference = Object.freeze({ schema: "goal-offline-sdk-catalog-blob-v1" as const, path, sha256: encoded.sha256,
    bytes: encoded.bytes, digest: catalog.digest, packages: catalog.packages.length, files: catalog.files.length });
  readGoalOfflineSourceCatalogBlob(reference); // Read-back proof before any record names it.
  return reference;
}
export function readGoalOfflineSourceCatalogBlob(value: unknown): GoalSdkSourceCatalog {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== catalogRefKeys.length || Object.keys(value).some(key => !catalogRefKeys.includes(key))) fail("SOURCE_CATALOG_REFERENCE");
  const ref = value as Record<string, unknown>;
  if (ref.schema !== "goal-offline-sdk-catalog-blob-v1" || typeof ref.path !== "string" || typeof ref.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(ref.sha256) || typeof ref.digest !== "string" || !/^[a-f0-9]{64}$/.test(ref.digest) ||
      !Number.isSafeInteger(ref.bytes) || (ref.bytes as number) < 1 || (ref.bytes as number) > GOAL_OFFLINE_SOURCE_CATALOG_MAX_BYTES ||
      !Number.isSafeInteger(ref.packages) || !Number.isSafeInteger(ref.files) ||
      !ref.path.startsWith("/") || !ref.path.endsWith(`-${ref.sha256}.json`)) fail("SOURCE_CATALOG_REFERENCE");
  const path = ref.path as string, size = ref.bytes as number;
  const before = lstatSync(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || typeof process.getuid !== "function" ||
      before.uid !== BigInt(process.getuid()) || (before.mode & 0o222n) !== 0n || before.size !== BigInt(size)) fail("SOURCE_CATALOG_BLOB");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const bytes = Buffer.alloc(size);
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== before.size) fail("SOURCE_CATALOG_BLOB");
    let offset = 0;
    while (offset < size) {
      const count = readSync(fd, bytes, offset, size - offset, null);
      if (!count) fail("SOURCE_CATALOG_BLOB"); offset += count;
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0) fail("SOURCE_CATALOG_BLOB");
  } finally { closeSync(fd); }
  if (sha(bytes) !== ref.sha256) fail("SOURCE_CATALOG_HASH");
  let catalog: GoalSdkSourceCatalog;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    // Schema + recomputed digest; descriptor-only, no SDK file reads/imports.
    catalog = snapshotGoalSdkSourceInstall({ catalog: JSON.parse(text), entryParentURL: pathToFileURL(path).href, mode: "record" }).catalog;
  } catch { return fail("SOURCE_CATALOG_INVALID"); }
  if (catalog.digest !== ref.digest || catalog.packages.length !== ref.packages || catalog.files.length !== ref.files) fail("SOURCE_CATALOG_BINDING");
  return catalog;
}

export interface WorkflowGoalOfflineDriverInput {
  readonly request: GoalExecutionRequest;
  readonly profile: GoalExecutionProfile;
  readonly capture: CapturedExecutionInputs;
  readonly grant: GoalExecutionDriverGrant;
  readonly signal: AbortSignal;
  /** ORIGINAL factory queue restriction only; not effect permission. */
  readonly assertMayStartRequest: () => void;
}
/** Actual fixed offline composition. No injectable Docker/SDK/auth/network
 * transport, approval, model/source-proof or cleanup callback. Constructor and
 * factory staging do not call this; ONLY the offlease Core driver does. */
export async function runWorkflowGoalOfflineDriver(lifetime: PreparedWorkflowGoalHostLifetime, value: WorkflowGoalOfflineDriverInput): Promise<GoalExecutionDriverOutcome> {
  assertWorkflowGoalHostLifetimeCurrent(lifetime); // FIRST before reflecting caller options.
  const d = own(value, ["request", "profile", "capture", "grant", "signal", "assertMayStartRequest"]);
  const request = Object.freeze(parse<GoalExecutionRequest>(d.request, obj({ operationId: id, profileId: id,
    expectedCandidateHash: digest, requestFingerprint: digest })));
  const profile = Object.freeze(parse<GoalExecutionProfile>(d.profile, obj({ id, kind(value) {
    if (value !== "offline") fail("OFFLINE_PROFILE_REQUIRED");
  }, profileHash: digest })));
  const capture = d.capture as CapturedExecutionInputs, grant = d.grant as GoalExecutionDriverGrant;
  assertGoalExecutionCaptureBinding(capture, lifetime, 0, request.operationId);
  const snapshot = goalExecutionCapturedSnapshot(capture);
  const original = () => {
    assertWorkflowGoalHostLifetimeCurrent(lifetime);
    assertGoalExecutionCaptureBinding(capture, lifetime, 0, request.operationId);
    if (assertGoalExecutionDriverGrantCurrent(grant, lifetime, 0, request.operationId,
        profile.profileHash, snapshot.snapshotHash) !== "offline" || snapshot.profileHash !== profile.profileHash ||
        snapshot.candidateHash !== request.expectedCandidateHash || request.profileId !== profile.id || profile.kind !== "offline") fail("ORIGINAL_OFFLINE_GRANT_REQUIRED");
    authority(lifetime);
  };
  original(); // Before FS, SDK metadata, Docker or effect callbacks.
  if (goalJson(profile) !== goalJson(workflowGoalOfflineExecutionProfile(lifetime))) fail("FIXED_PROFILE_MISMATCH");
  const assertMayStartRequest = d.assertMayStartRequest;
  if (typeof assertMayStartRequest !== "function" || types.isProxy(assertMayStartRequest) || types.isAsyncFunction(assertMayStartRequest)) fail("SYNCHRONOUS_ORIGINAL_QUEUE_GATE_REQUIRED");
  const externalSignal = d.signal as AbortSignal;
  if (!(externalSignal instanceof AbortSignal) || types.isProxy(externalSignal)) fail("ORIGINAL_SIGNAL_REQUIRED");
  externalSignal.throwIfAborted();
  if (allocated.has(grant) || originals.get(lifetime)?.has(request.operationId)) fail("CONSUMED_NO_REOPEN");
  allocated.add(grant);
  const context = authority(lifetime), declared = context.execution.limits;
  const jobDeadline = performance.now() + declared.jobTimeoutMs;
  const control = new AbortController();
  const abort = () => control.abort();
  externalSignal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, declared.jobTimeoutMs);
  const realms = new Set<GoalSdkRealm>(), workers = new Set<Worker>();
  const workerResults = new Set<Promise<unknown>>();
  const realmPublications = new Set<Promise<unknown>>();
  const dockerPublications = new Set<Promise<unknown>>();
  let storeOpening: Promise<GoalNativeEvidenceStore> | undefined, store: GoalNativeEvidenceStore | undefined;
  let docker: Promise<GoalDockerScoredJobResult> | undefined, closing: Promise<void> | undefined;
  let failed = false, publicationFailed = false, sdkFailure: string | null = null;
  // Known pre-write refusals (nothing reached the store): a failed run, NOT unresolved custody.
  const refusals = new WeakSet<object>();
  const refuse = (code: string): never => {
    const error = new Error(`GOAL_OFFLINE_${code}`); refusals.add(error); control.abort(); throw error;
  };
  const run: OriginalRun = { request, capture, receipts: new Map(), complete: false, close };
  let byOperation = originals.get(lifetime);
  if (!byOperation) { byOperation = new Map(); originals.set(lifetime, byOperation); }
  byOperation.set(request.operationId, run); // Reserve before first yield, no reopen.
  function close(): Promise<void> {
    if (closing) return closing;
    // Publish before stopping actual resources. NEVER join this outer driver,
    // source/capture preparation, producer settlement, UI or Root drain.
    closing = Promise.resolve().then(async () => {
      control.abort(); clearTimeout(timer); externalSignal.removeEventListener("abort", abort);
      let unresolved = false;
      for (const realm of realms) { try { realm.stop(); } catch { unresolved = true; } }
      const terminations = [...workers].map(worker => worker.terminate());
      const resources = await Promise.allSettled([...workerResults, ...terminations, ...realmPublications, ...dockerPublications,
        ...[...realms].map(realm => realm.result), ...(docker ? [docker] : [])]);
      if (resources.some(result => result.status === "rejected" && !refusals.has(result.reason))) unresolved = true;
      for (const realm of realms) {
        const result = await realm.result.catch(() => undefined);
        if (!result || result.unresolved || result.thread === "unresolved" || result.broker.unresolved || result.broker.cleanupFailed) unresolved = true;
      }
      if (docker) {
        const observation = await docker.catch(() => undefined), result = observation?.job;
        if (!result || !result.settled || !["not-created", "removed"].includes(result.cleanup.status)) unresolved = true;
      }
      const ownedStore = store ?? await storeOpening?.catch(() => { unresolved = true; return undefined; });
      if (ownedStore) { try { await ownedStore.close(); } catch { unresolved = true; } }
      if (unresolved || publicationFailed) fail("OWNED_CLEANUP_UNRESOLVED");
    });
    void closing.catch(() => undefined); return closing;
  }
  bindWorkflowGoalHostLifetimeFence(lifetime, close);
  const live = () => { if (closing || failed) fail("RETIRED_NO_REPLAY"); control.signal.throwIfAborted(); original(); if (performance.now() >= jobDeadline) fail("ORIGINAL_JOB_DEADLINE"); };
  const current = async () => { live(); await assertWorkflowGoalHostLifetimeSourcesCurrent(lifetime); live(); await assertGoalExecutionCaptureCurrent(capture); live(); };
  const effect = () => {
    live(); const observed: unknown = assertMayStartRequest();
    if (observed !== undefined) {
      if (observed instanceof Promise) void observed.catch(() => undefined);
      fail("SYNCHRONOUS_QUEUE_RESTRICTION_REQUIRED");
    }
    live();
  }; // No await between restriction and effect.
  const paths = workflowGoalNativeRunPaths(lifetime, request.operationId);
  // Conservative fixed partition: raw SDK/metadata/Docker-result records plus
  // BOTH independently bounded Docker streams can NEVER exceed declaration.
  const streamBytes = Math.floor(declared.outputBytes / 4), recordBytes = declared.outputBytes - 2 * streamBytes;
  if (streamBytes < 1 || recordBytes < 1) { await close(); fail("OUTPUT_CAPACITY"); }
  let usedRecordBytes = 0;
  const put = async (recordId: string, data: unknown, ownedStoppedResult = false): Promise<GoalNativeEvidenceReceipt> => {
    // An already-created resource's raw terminal observation can be retained
    // after INTERNAL cancellation. This does not start a new SDK/Docker effect.
    if (!ownedStoppedResult) live();
    let encoded: ReturnType<typeof encodeGoalNativeEvidenceData>;
    try { encoded = encodeGoalNativeEvidenceData(data, recordBytes); }
    catch { return refuse("RECORD_OUTPUT_OVERFLOW_OR_INVALID_DATA"); }
    if (encoded.bytes > recordBytes - usedRecordBytes) refuse("TOTAL_OUTPUT_OVERFLOW");
    usedRecordBytes += encoded.bytes; // No refund, reserve BEFORE store yield.
    try {
      const receipt = await store!.put(recordId, encoded.text);
      if (!ownedStoppedResult) live(); run.receipts.set(recordId, receipt); return receipt;
    } catch { publicationFailed = true; control.abort(); return fail("EVIDENCE_PUBLICATION_UNKNOWN"); }
  };
  try {
    await current();
    const planBytes = await readGoalExecutionCapturedFile(capture, context.execution.planPath, GOAL_MAX_BYTES); live();
    const nativePlan = parseGoalCampaignNativePlanText(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(planBytes));
    const budget = await workflowGoalHostExecutionBudgetSnapshot(lifetime); live();
    const geometry = compileGoalCampaignScheduleGeometry({ plan: nativePlan.declaration.campaign, authority: context.execution,
      writePaths: context.writePaths, readPaths: context.readPaths, remainingGoalRequests: budget.remaining,
      goalHeadroomRequests: T.goalHeadroomRequests });
    const captured = goalExecutionDockerInputs(capture);
    if (goalJson(captured.manifest.files.map(file => file.path)) !== goalJson([...geometry.plan.inputPaths].sort())) fail("EXACT_INPUT_SUBSET_MISMATCH");
    for (const input of nativePlan.modelInputs)
      if (input.maxTokens > declared.outputTokensPerRequest) fail("EXPLICIT_OUTPUT_TOKEN_CAP");
    const runner = await loadGoalExecutionRunnerProtocol(capture, context.execution.runnerPath, GOAL_MAX_BYTES); live();
    const offlineBytes = await readGoalExecutionCapturedFile(capture, context.execution.offlineTestPath, GOAL_MAX_BYTES); live();
    const offline = Object.freeze({ path: context.execution.offlineTestPath, sha256: sha(offlineBytes), bytes: offlineBytes.length });
    if (runner.scorerPath !== geometry.plan.protocol.scorerPath ||
        runner.protocol.failure.format !== geometry.plan.protocol.formatFailure) fail("RUNNER_PLAN_PROTOCOL_MISMATCH");
    const protocol = runner.protocol;
    // Refuse missing/incomplete/unsafe output contracts BEFORE any SDK, store or
    // Docker effect. Actual record bytes are preflighted later, before writes.
    const outputPaths = context.execution.outputPaths;
    if (outputPaths) {
      const publication = parseGoalNativeOutputPublication(protocol.publication);
      if (goalJson(publication.outputs.map(output => output.path)) !== goalJson(outputPaths) ||
          publication.outputs.some(output => !context.writePaths.includes(output.path) || context.readPaths.includes(output.path) ||
            context.protectedPaths.includes(output.path) || captured.manifest.files.some(file => file.path === output.path)))
        fail("EXPLICIT_WHOLE_SAFE_PUBLICATION_REQUIRED");
    } else if (protocol.publication !== undefined) fail("PUBLICATION_WITHOUT_OUTPUT_AUTHORITY");
    if (protocol.limits.contextBytes > T.sdkRequestBytes || protocol.limits.contextChunks > GOAL_MAX_EVENTS) fail("CONTEXT_TECHNICAL_BOUND");
    const agentSlots = geometry.trials.reduce((sum, trial) => sum + geometry.plan.cells.find(cell => cell.id === trial.cellId)!.agents.length, 0);
    // Worst-case two synthetic regimes, record+enforce per logical submission.
    // Refuse the WHOLE table rather than drop rows to fit the owned store.
    const maximumRecords = 9 + geometry.totals.requests * 5;
    if (maximumRecords > GOAL_MAX_EVENTS || agentSlots > GOAL_MAX_EVENTS) fail("WHOLE_TABLE_STORE_CAPACITY");
    if (geometry.plan.cells.some(cell => cell.toolsPerTrial !== 0 || cell.agents.some(agent => agent.tools !== T.supportedAgentTools)))
      fail("AGENT_TOOL_EXECUTION_NOT_QUALIFIED");
    const sdkSource = workflowGoalOfflineSdkSource(lifetime);
    effect();
    const roots = collectGoalSdkPublicPackageRoots({ installationRoot: sdkSource.installationRoot, sdkRoot: sdkSource.sdkRoot });
    const catalog = captureGoalSdkSourceCatalog({ packageRoots: roots.packageRoots }, { seedVerifiedStat: true });
    const packages = catalog.packages.filter(pkg => pkg.path === sdkSource.sdkRoot);
    if (packages.length !== 1 || packages[0].version !== "1.5.2" ||
        sha(readGoalSdkAssetBytes(join(sdkSource.sdkRoot, "dist/models.js"), 128 * 1024)) !== MODEL_SOURCE_SHA256) fail("PINNED_STATIC_SDK_SOURCE");
    const assets = captureGoalSdkRealmAssets(); assets.assertCurrent();
    const recheckSource = () => {
      live(); assets.assertCurrent();
      const freshRoots = collectGoalSdkPublicPackageRoots({ installationRoot: sdkSource.installationRoot, sdkRoot: sdkSource.sdkRoot });
      if (goalJson(freshRoots) !== goalJson(roots) || captureGoalSdkSourceCatalog({ packageRoots: freshRoots.packageRoots }, { reuseVerifiedStat: true }).digest !== catalog.digest) fail("SDK_SOURCE_DRIFT");
    };
    effect();
    // DATA ownership is the privately retained original operation, not a shared
    // lifetime slot. Epoch stays 0; no used operation/store can reopen.
    storeOpening = openGoalNativeEvidenceStore({ root: paths.catalogRoot, owner: run, ownerId: context.rootRunId,
      epoch: 0, maximumRecords, maximumRecordBytes: recordBytes, maximumTotalBytes: recordBytes });
    store = await storeOpening; run.store = store; live();
    const metadataPath = join(dirname(paths.catalogRoot), `goal-native-metadata-${request.operationId}.mjs`);
    const sourceModuleURL = new URL("./goal-execution-sdk-source.js", assets.workerURL).href;
    const evidenceCodecURL = new URL("./goal-native-evidence-codec.js", assets.workerURL).href;
    const metadataText = metadataRuntimeSource(sourceModuleURL, evidenceCodecURL, sdkSource.sdkRoot);
    effect(); writeMetadataRuntime(metadataPath, metadataText);
    const metadataDeadline = Math.min(jobDeadline, performance.now() + T.metadataMs);
    const metadata = async (mode: "record" | "enforce", proof?: GoalSdkSourceProof) => {
      await current(); recheckSource(); effect();
      if (performance.now() >= metadataDeadline || sha(readGoalSdkAssetBytes(metadataPath, 1024 * 1024)) !== sha(metadataText)) fail("METADATA_DEADLINE_OR_SOURCE");
      const worker = new Worker(pathToFileURL(metadataPath), { execArgv: [], env: {}, stdout: true, stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: declared.memoryMiB },
        workerData: { inputs: nativePlan.modelInputs, maximumBytes: recordBytes,
          source: { catalog, entryParentURL: pathToFileURL(metadataPath).href,
          ...(mode === "record" ? { mode } : { mode, proof }) } } });
      workers.add(worker);
      // Never forward vendor diagnostics or treat them as original evidence.
      worker.stdout.resume(); worker.stderr.resume();
      let message: string | undefined, error = false;
      const result = new Promise<{ models: unknown[]; proof: GoalSdkSourceProof; failure: null }>((resolve, reject) => {
        const stop = () => { void worker.terminate(); };
        const timeout = setTimeout(stop, Math.max(1, Math.ceil(metadataDeadline - performance.now())));
        control.signal.addEventListener("abort", stop, { once: true });
        worker.on("message", (value: unknown) => {
          if (message !== undefined || typeof value !== "string" || Buffer.byteLength(value) > recordBytes) { error = true; stop(); }
          else message = value;
        });
        worker.on("error", () => { error = true; });
        worker.once("exit", code => {
          clearTimeout(timeout); control.signal.removeEventListener("abort", stop); workers.delete(worker);
          try {
            if (code !== 0 || error || message === undefined) fail("METADATA_WORKER_UNKNOWN");
            const data = own(JSON.parse(message), ["models", "proof", "failure"]);
            encodeGoalNativeEvidenceData(data, recordBytes);
            if (!Array.isArray(data.models) || data.models.length !== nativePlan.modelInputs.length || data.failure !== null) fail("METADATA_ROWS");
            // SAFETY: exact own fields and complete model count checked above;
            // the trusted fixed worker's proof is independently enforced next.
            resolve(data as unknown as { models: unknown[]; proof: GoalSdkSourceProof; failure: null });
          } catch (cause) { reject(cause); }
        });
      });
      workerResults.add(result); void result.catch(() => undefined);
      const data = await result; live(); return data;
    };
    const modelRecord = await metadata("record"), modelEnforce = await metadata("enforce", modelRecord.proof);
    if (modelRecord.proof.digest !== modelEnforce.proof.digest ||
        encodeGoalNativeEvidenceData(modelRecord.models, recordBytes).sha256 !== encodeGoalNativeEvidenceData(modelEnforce.models, recordBytes).sha256) fail("METADATA_ENFORCEMENT_MISMATCH");
    const bindings = nativePlan.modelInputs.map((input, index) => {
      if (Object.is(input.temperature, -0)) fail("DECLARED_NUMERIC_NORMALIZATION_NOT_QUALIFIED");
      const actual = inspectGoalSdkHostMetadata([modelEnforce.models[index]], input);
      if (!actual.available) fail("UNSUPPORTED_EXPLICIT_MODEL_OR_OPTIONS");
      if (actual.options.transport !== T.sdkTransport || actual.options.maxRetries !== T.sdkMaxRetries ||
          actual.options.disableContinuation !== T.sdkDisableContinuation || actual.options.cacheRetention !== T.sdkCacheRetention)
        fail("FIXED_SDK_TECHNICAL_OPTIONS_MISMATCH");
      // This helper is a strict DTO projection ONLY: no fabricated H1/auth view.
      return Object.freeze({ input, model: actual.model, options: actual.options,
        metadataHash: actual.metadataHash, regimes: goalSdkSyntheticRegimes({ api: actual.model.api,
          provider: actual.model.provider, baseUrl: actual.model.baseUrl }).regimes });
    });
    recheckSource(); effect();
    const catalogReference = writeGoalOfflineSourceCatalogBlob(dirname(paths.catalogRoot), request.operationId, catalog); live();
    await put("source", { schema: "goal-offline-source-v2", qualification: sdkSource.qualification,
      actualCredentialKind: "unresolved-not-observed", sdkSource, roots, catalogReference, bootstrapDigest: assets.digest,
      metadataRuntimeSha256: sha(metadataText), metadataRecord: modelRecord, metadataEnforce: modelEnforce,
      bindings: bindings.map(({ input, model, options, metadataHash, regimes }) => ({ input, model, options, metadataHash,
        syntheticRegimes: regimes.map(regime => regime.id) })), technical: T });
    const description = encodeGoalNativeEvidenceData({ schema: "goal-offline-run-description-v1", offlineOnly: true,
      scientificEligibility: "not-established", request, profile, snapshot, nativePlan, geometry, runner, offline,
      scoring: { inputSchema: "goal-native-score-input-v1", outputSchema: "goal-native-score-data-v1",
        finalSchema: "goal-native-campaign-results-v1", prepare: "scoring-prepare", status: "scoring-status",
        source: "actual-host-owned-scorer-stdin-stdout", trialOrder: "all-declared-exact-order",
        outputFields: ["schema", "inputSha256", "primaryScore", "secondaryScore", "formatFailure", "trials"],
        trialFields: ["id", "outcome", "primary", "secondary", "agents", "details"],
        agentFields: ["id", "profileId", "requestIds"], outcomes: ["scored", "format-failed"],
        formatPolicy: protocol.failure.format, formatAppliesTo: ["primary", "secondary"] },
      technical: T, budget, bindings: bindings.map(binding => ({ id: binding.input.id, model: binding.model,
        options: binding.options, syntheticRegimes: binding.regimes.map(regime => regime.id) })) }, recordBytes);
    await put("description", JSON.parse(description.text));
    const requestRows = new Map<string, { trialId: string; agentId: string; state: "pending" | "completed" | "failed";
      receipt?: GoalNativeEvidenceReceipt; failure?: string }>();
    const trialStates = new Map<string, { deadline: number; requests: number; tokens: number }>();
    const agentStates = new Map<string, { deadline: number; requests: number; tokens: number; complete: boolean }>();
    let pending = false, nextRequest = 0, totalRequests = 0, activeTrialIndex = 0, finalSeen = false;
    let upload: { bytes: number; chunks: number; sha256: string; parts: string[]; offset: number } | undefined;
    let readyContext: { sha256: string; context: GoalSdkContext } | undefined;
    const sdkLimits = (deadline: number) => {
      const remaining = Math.floor(Math.min(jobDeadline, deadline) - performance.now());
      if (remaining < 1) fail("ORIGINAL_MODEL_DEADLINE");
      const wallMs = Math.min(T.sdkWallMs, remaining);
      return validateGoalSdkLimits({ wallMs, operationMs: Math.min(T.sdkOperationMs, wallMs), exitMs: T.sdkExitMs,
        requestBytes: T.sdkRequestBytes, responseBytes: T.sdkResponseBytes, chunkBytes: T.sdkChunkBytes,
        evidenceBytes: T.sdkEvidenceBytes, eventBytes: T.sdkEventBytes, events: T.sdkEvents });
    };
    const agentKey = (trialId: string, agentId: string) => `${trialId}/${agentId}`;
    const allCoverage = () => geometry.trials.every(trial => geometry.plan.cells.find(cell => cell.id === trial.cellId)!.agents.every(agent =>
      agentStates.get(agentKey(trial.id, agent.id))?.complete === true));

    let scoringState: "not-started" | "pending" | "ready" | "failed" = "not-started";
    let scoringFailure: string | null = null;
    let scoringInput: GoalNativeScoreInputData | undefined, scoringInputReceipt: GoalNativeEvidenceReceipt | undefined;
    // The long DATA read/encode is async submit/status under the original job.
    // Cleanup joins actual store handles/publications, NEVER this outer preparation.
    const prepareScoring = () => {
      if (scoringState !== "not-started" || pending || upload || readyContext || !allCoverage() ||
          [...requestRows.values()].some(row => row.state !== "completed" || !row.receipt)) fail("SCORING_PREPARATION_STATE");
      scoringState = "pending"; // Reserve once before the first continuation, no reopen/refund.
      const preparation = Promise.resolve().then(async () => {
        await current();
        const requests: GoalNativeScoreRequest[] = [];
        for (const [requestId, row] of requestRows) {
          if (!row.receipt) fail("ORIGINAL_SCORE_REQUEST_RECEIPT_REQUIRED");
          const logicalText = await store!.read(row.receipt); live();
          const logical = own(parseGoalNativeScoreDataText(logicalText, recordBytes),
            ["schema", "requestId", "trialId", "agentId", "profileId", "contextSha256", "syntheticOnly",
              "scientificEligibility", "records", "message", "tokens", "outcome"]);
          if (!Array.isArray(logical.records) || typeof logical.profileId !== "string") fail("ORIGINAL_SCORE_RECORDS_REQUIRED");
          const records: GoalNativeScoreRequest["records"][number][] = [];
          for (const value of logical.records) {
            const view = own(value, ["id", "sha256", "bytes"]); id(view.id); digest(view.sha256); nat(view.bytes);
            const original = run.receipts.get(view.id as string);
            if (!original || original.view.sha256 !== view.sha256 || original.view.bytes !== view.bytes) fail("ORIGINAL_SCORE_VARIANT_RECEIPT_REQUIRED");
            const text = await store!.read(original); live();
            records.push({ ...original.view, text });
          }
          requests.push({ requestId, trialId: row.trialId, agentId: row.agentId, profileId: logical.profileId,
            record: { ...row.receipt.view, text: logicalText }, records });
        }
        const input = encodeGoalNativeScoreInput({ schema: "goal-native-score-input-v1", offlineOnly: true,
          scientificEligibility: "not-established", operationId: request.operationId, candidateHash: snapshot.candidateHash,
          captureHash: snapshot.snapshotHash, profileHash: profile.profileHash, planHash: geometry.planHash,
          nativePlanHash: nativePlan.nativePlanHash, protocolHash: runner.protocolHash, scorerPath: runner.scorerPath,
          scorerSha256: runner.scorerSha256, formatFailure: protocol.failure.format,
          plan: geometry.plan, modelInputs: nativePlan.modelInputs, requests }, recordBytes);
        await current();
        const receipt = await put("scorer-input", input.data);
        if (receipt.view.sha256 !== input.sha256 || receipt.view.bytes !== input.bytes) fail("ORIGINAL_SCORE_INPUT_COMMITMENT");
        live(); scoringInputReceipt = receipt; scoringInput = input; scoringState = "ready";
      }).catch(error => {
        scoringFailure = error instanceof Error ? error.message : "Original scorer input preparation failed";
        scoringState = "failed"; failed = true; control.abort();
      });
      void preparation.catch(() => undefined);
    };
    const usageTokens = (result: GoalSdkRealmResult): number => {
      if (!result.message || typeof result.message !== "object" || Array.isArray(result.message)) fail("UNKNOWN_SYNTHETIC_USAGE");
      const usage = sdkFields((result.message as Record<string, unknown>).usage, ["input", "output", "cacheRead", "cacheWrite", "totalTokens", "cost"], ["reasoning", "cacheWrite1h"]);
      let sum = 0;
      for (const key of ["input", "output", "cacheRead", "cacheWrite"]) { nat(usage[key]); sum += usage[key] as number; }
      if (!Number.isSafeInteger(sum) || sum !== usage.totalTokens ||
          (usage.output as number) > declared.outputTokensPerRequest ||
          (usage.reasoning !== undefined && (nat(usage.reasoning), (usage.reasoning as number) > (usage.output as number))) ||
          (usage.cacheWrite1h !== undefined && (nat(usage.cacheWrite1h), (usage.cacheWrite1h as number) > (usage.cacheWrite as number)))) fail("SYNTHETIC_USAGE_OVERRUN");
      return sum;
    };
    const completeRequest = async (requestId: string, row: NonNullable<ReturnType<typeof requestRows.get>>,
      binding: typeof bindings[number], sdkRequest: GoalSdkRequest, trial: { deadline: number; requests: number; tokens: number },
      agent: { deadline: number; requests: number; tokens: number; complete: boolean }, deadline: number) => {
      const rows: Array<{ syntheticRegime: string; mode: string; wire: ReturnType<typeof projectGoalSdkObservationWire> | null;
        result: GoalSdkRealmResult; sourceAndTransportValid: boolean }> = [];
      const rowViews: Array<GoalNativeEvidenceReceipt["view"]> = []; let maximumTokens = 0;
      try {
        for (const regime of binding.regimes) {
          let proof: GoalSdkSourceProof | undefined;
          for (const mode of ["record", "enforce"] as const) {
            await current(); recheckSource();
            if (performance.now() >= deadline) fail("ORIGINAL_AGENT_TRIAL_DEADLINE");
            let wire: ReturnType<typeof projectGoalSdkObservationWire> | undefined;
            const realmLimits = sdkLimits(deadline);
            effect();
            const realm = createGoalSdkRealm({ sdkRoot: sdkSource.sdkRoot, apiKey: regime.syntheticKey, request: sdkRequest,
              limits: realmLimits, source: { catalog, entryParentURL: assets.workerURL,
                ...(mode === "record" ? { mode } : { mode, proof: proof! }) },
              onFetch(value, signal) {
                effect(); signal.throwIfAborted();
                if (wire || performance.now() >= deadline) fail("DUPLICATE_OR_EXPIRED_SYNTHETIC_FETCH");
                assets.assertCurrent();
                wire = projectGoalSdkObservationWire(binding.model.api, value);
                assertGoalSdkDeclaredNumericWireOptions(sdkRequest, value, realmLimits);
                // NO fetch/https/auth/credential port exists here, only fixed DATA.
                return new Response(goalSdkObservationResponseData(binding.model.api, binding.model.id),
                  { status: 200, headers: { "content-type": "text/event-stream" } });
              } }, control.signal);
            realms.add(realm);
            // Register the actual resource-result -> bounded owned-store write
            // before yielding. Retirement joins THIS chain, never completeRequest
            // or its outer preparation. Abort/currentness cannot erase a terminal
            // observation that already belongs to this SDK realm.
            const expectedProofDigest = proof?.digest;
            const terminal = realm.result.then(async result => {
              const valid = result.outcome === "completed" && result.thread === "exited" && !result.unresolved &&
                result.sourceFailure === null && !!result.sourceProof && result.sourceProof.catalogDigest === catalog.digest &&
                result.sourceProof.entryParentURL === assets.workerURL && result.bootstrapDigest === assets.digest &&
                result.broker.logicalFetches === 1 && result.broker.forwardedFetches === 1 && !result.broker.unresolved &&
                !result.broker.cleanupFailed && !result.broker.fetchPending && !result.broker.readPending && !result.broker.cancelPending &&
                !!wire && wire.projection.state === "json" && (mode !== "enforce" || result.sourceProof.digest === expectedProofDigest);
              const raw = { syntheticRegime: regime.id, mode, wire: wire ?? null, result, sourceAndTransportValid: valid };
              const receipt = await put(`${requestId}-${regime.id}-${mode}`, raw, true);
              return { raw, receipt };
            });
            realmPublications.add(terminal); void terminal.catch(() => undefined);
            const { raw, receipt: rawReceipt } = await terminal;
            const { result, sourceAndTransportValid: valid } = raw;
            live(); realm.assertSourceCurrent(); assets.assertCurrent();
            // These are observations only: no failed/UNKNOWN row is replaced.
            rows.push(raw); rowViews.push(rawReceipt.view); realm.stop();
            if (!valid || result.usage.state !== "provider-observed" || performance.now() >= deadline) fail("SDK_ROW_FAILED_OR_UNKNOWN");
            const message = sdkFields(result.message, ["role", "content", "timestamp", "api", "provider", "model", "usage", "stopReason"],
              ["responseModel", "responseId", "providerThinkingLevel", "thinkingLevel", "rawStopReason", "endTurn", "durationMs"]);
            if (message.role !== "assistant" || message.api !== binding.model.api || message.provider !== binding.model.provider ||
                message.model !== binding.model.id || message.stopReason !== "stop" || !Array.isArray(message.content) ||
                message.content.length !== 1 || sdkFields(message.content[0], ["type", "text"], ["textSignature"]).type !== "text" ||
                message.content[0].text !== "SDK SYNTHETIC OBSERVATION ONLY") fail("SYNTHETIC_MESSAGE_MISMATCH");
            maximumTokens = Math.max(maximumTokens, usageTokens(result));
            realms.delete(realm); // Actual thread already exited; raw result is sealed, not a live resource.
            if (mode === "record") proof = result.sourceProof!;
          }
        }
        // Synthetic variants are repeat fixture probes, not extra scientific
        // requests. Charge their worst observed usage to the logical DATA cap.
        trial.tokens += maximumTokens; agent.tokens += maximumTokens;
        const cell = geometry.plan.cells.find(cell => cell.id === geometry.trials.find(trial => trial.id === row.trialId)!.cellId)!;
        const declaredAgent = cell.agents.find(value => value.id === row.agentId)!;
        if (trial.tokens > cell.tokensPerTrial || agent.tokens > declaredAgent.tokens) fail("TRIAL_AGENT_TOKEN_OVERRUN");
        const receipt = await put(requestId, { schema: "goal-offline-sdk-request-v1", requestId,
          trialId: row.trialId, agentId: row.agentId, profileId: binding.input.id, contextSha256: sha(encodeGoalNativeEvidenceData(sdkRequest.context, protocol.limits.contextBytes).text),
          syntheticOnly: true, scientificEligibility: "not-established", records: rowViews,
          message: rows[rows.length - 1].result.message, tokens: maximumTokens, outcome: "completed" });
        if (performance.now() >= deadline) fail("ORIGINAL_RESULT_DEADLINE");
        row.receipt = receipt; row.state = "completed"; agent.complete = true;
      } catch (error) {
        row.failure = (error instanceof Error ? error.message : "SDK row failed").slice(0, 300);
        sdkFailure ??= `${requestId}: ${row.failure}`; row.state = "failed"; failed = true; control.abort();
      }
      finally { pending = false; }
    };
    const response = (payload: unknown): GoalExecutionBridgeResponse => ({ outcome: "known", payload: payload as GoalExecutionBridgeData });
    const onRequest = async (frame: GoalExecutionBridgeFrame, signal: AbortSignal): Promise<GoalExecutionBridgeResponse> => {
      live(); signal.throwIfAborted();
      const commandField = sdkFields(frame.payload, ["command"], ["offset", "bytes", "chunks", "sha256", "text", "trialId", "agentId", "contextSha256", "requestId"]);
      const command = commandField.command;
      // The existing byte bridge consumes final frames itself (no host handler).
      // Require an ordinary final-readiness request FIRST; it validates actual
      // retained results, then forbids all later requests. The final envelope is
      // independently checked from ORIGINAL Docker/bridge evidence below.
      if (frame.kind !== "request" || finalSeen) fail("FINAL_ALREADY_SEEN_OR_NONREQUEST");
      if (scoringState !== "not-started" && ["context-begin", "context-chunk", "sdk-submit"].includes(command as string))
        fail("SCORING_STARTED_NO_NEW_REQUESTS");
      switch (command) {
        case "scoring-prepare": {
          own(frame.payload, ["command"]); prepareScoring(); return response({ state: "pending" });
        }
        case "scoring-status": {
          own(frame.payload, ["command"]);
          return response({ state: scoringState, ...(scoringInput ? { inputSha256: scoringInput.sha256, inputBytes: scoringInput.bytes } : {}) });
        }
        case "final": {
          own(frame.payload, ["command"]);
          if (pending || upload || readyContext || !allCoverage() || scoringState !== "ready" || !scoringInputReceipt ||
              [...requestRows.values()].some(row => row.state !== "completed")) fail("INCOMPLETE_OR_FAILED_COVERAGE");
          finalSeen = true; return response({ offlineOnly: true, state: "final-ready" });
        }
        case "describe-page": {
          const data = own(frame.payload, ["command", "offset"]); nat(data.offset);
          return response(pageGoalNativeEvidenceData(description.text, data.offset as number));
        }
        case "context-begin": {
          const data = own(frame.payload, ["command", "bytes", "chunks", "sha256"]); nat(data.bytes); nat(data.chunks); digest(data.sha256);
          if (pending || upload || readyContext || (data.bytes as number) < 1 || (data.bytes as number) > protocol.limits.contextBytes ||
              (data.chunks as number) < 1 || (data.chunks as number) > protocol.limits.contextChunks ||
              (data.bytes as number) > (data.chunks as number) * T.contextChunkBytes) fail("CONTEXT_UPLOAD_BOUND");
          upload = { bytes: data.bytes as number, chunks: data.chunks as number, sha256: data.sha256 as string, parts: [], offset: 0 };
          return response({ accepted: true });
        }
        case "context-chunk": {
          const data = own(frame.payload, ["command", "offset", "text"]); nat(data.offset);
          if (!upload || data.offset !== upload.offset || typeof data.text !== "string" || !data.text.length ||
              Buffer.byteLength(data.text, "utf8") > T.contextChunkBytes || upload.parts.length >= upload.chunks ||
              /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(data.text)) fail("CONTEXT_CHUNK");
          upload.offset += Buffer.byteLength(data.text, "utf8"); upload.parts.push(data.text);
          if (upload.offset > upload.bytes) fail("CONTEXT_OVERFLOW");
          if (upload.parts.length === upload.chunks) {
            const text = upload.parts.join("");
            if (upload.offset !== upload.bytes || sha(text) !== upload.sha256) fail("CONTEXT_COMMITMENT");
            readyContext = { sha256: upload.sha256, context: parseWorkflowGoalOfflineContextText(text, protocol.limits.contextBytes) };
            upload = undefined;
          }
          return response({ accepted: true });
        }
        case "sdk-submit": {
          const data = own(frame.payload, ["command", "trialId", "agentId", "contextSha256"]); id(data.trialId); id(data.agentId); digest(data.contextSha256);
          if (pending || upload || !readyContext || readyContext.sha256 !== data.contextSha256) fail("PENDING_OR_CONTEXT_MISMATCH");
          let trialDecl = geometry.trials[activeTrialIndex];
          if (trialDecl?.id !== data.trialId && trialDecl && geometry.plan.cells.find(cell => cell.id === trialDecl.cellId)!.agents.every(agent =>
              agentStates.get(agentKey(trialDecl.id, agent.id))?.complete)) trialDecl = geometry.trials[++activeTrialIndex];
          if (!trialDecl || trialDecl.id !== data.trialId) fail("EXACT_TRIAL_ORDER");
          const cell = geometry.plan.cells.find(cell => cell.id === trialDecl.cellId)!;
          const agentDecl: GoalCampaignAgent | undefined = cell.agents.find(agent => agent.id === data.agentId);
          if (!agentDecl || agentDecl.after.some(parent => !agentStates.get(agentKey(trialDecl.id, parent))?.complete)) fail("EXACT_AGENT_DEPENDENCY");
          // A consumed predecessor result is final for its dependents. Check the
          // shared pure order rule BEFORE any new request reservation/effect.
          assertGoalNativeAgentRequestOrder({ agents: cell.agents.map(agent => ({ id: agent.id, after: agent.after })),
            requests: [...requestRows.values()].filter(row => row.trialId === trialDecl.id).map(row => row.agentId).concat(agentDecl.id) });
          const binding = bindings.find(binding => binding.input.id === agentDecl.profileId)!;
          const key = agentKey(trialDecl.id, agentDecl.id), now = performance.now();
          let trial = trialStates.get(trialDecl.id), agent = agentStates.get(key);
          if (!trial) { trial = { deadline: Math.min(jobDeadline, now + cell.secondsPerTrial * 1000), requests: 0, tokens: 0 }; trialStates.set(trialDecl.id, trial); }
          if (!agent) { agent = { deadline: Math.min(trial.deadline, now + agentDecl.seconds * 1000), requests: 0, tokens: 0, complete: false }; agentStates.set(key, agent); }
          const deadline = Math.min(jobDeadline, trial.deadline, agent.deadline);
          if (now >= deadline || trial.requests >= cell.requestsPerTrial || agent.requests >= agentDecl.requests ||
              trial.tokens >= cell.tokensPerTrial || agent.tokens >= agentDecl.tokens ||
              totalRequests >= geometry.totals.requests || nextRequest >= declared.campaignRequests) fail("ABSOLUTE_REQUEST_CAP_OR_DEADLINE");
          if (readyContext.context.tools?.length || readyContext.context.messages.some(message => message && typeof message === "object" &&
              !Array.isArray(message) && (message as Record<string, unknown>).role === "toolResult")) fail("CONTEXT_TOOLS_NOT_QUALIFIED");
          const sdkRequest = validateGoalSdkRequest({ model: binding.model, options: binding.options, context: readyContext.context });
          // The existing stock DTO codec normalizes -0. Refuse unsupported
          // normalization rather than silently changing any context DATA.
          if (encodeGoalNativeEvidenceData(sdkRequest.context, protocol.limits.contextBytes).text !==
              encodeGoalNativeEvidenceData(readyContext.context, protocol.limits.contextBytes).text) fail("SDK_CONTEXT_NORMALIZATION_NOT_QUALIFIED");
          // Reserve before yielding; polls/control frames never renew clocks.
          const requestId = `sdk-${++nextRequest}`;
          const row = { trialId: trialDecl.id, agentId: agentDecl.id, state: "pending" as const };
          requestRows.set(requestId, row); trial.requests++; agent.requests++; totalRequests++; pending = true; readyContext = undefined;
          void completeRequest(requestId, row, binding, sdkRequest, trial, agent, deadline);
          return response({ requestId, state: "pending" }); // NEVER await SDK/result here.
        }
        case "sdk-status": {
          const data = own(frame.payload, ["command", "requestId"]); id(data.requestId);
          const row = requestRows.get(data.requestId as string); if (!row) fail("ISSUED_REQUEST_REQUIRED");
          return response({ requestId: data.requestId, state: row.state });
        }
        case "sdk-page": {
          const data = own(frame.payload, ["command", "requestId", "offset"]); id(data.requestId); nat(data.offset);
          const row = requestRows.get(data.requestId as string);
          if (!row || row.state !== "completed" || !row.receipt) fail("ORIGINAL_RESULT_RECEIPT_REQUIRED");
          // Every page rereads original store custody, never cached result text.
          const page = pageGoalNativeEvidenceData(await store!.read(row.receipt), data.offset as number);
          live(); signal.throwIfAborted(); return response(page);
        }
        default: return fail("CLOSED_CONTROL_COMMAND_REQUIRED");
      }
    };
    await current(); recheckSource();
    const finalBudget = await workflowGoalHostExecutionBudgetSnapshot(lifetime); live();
    if (goalJson(finalBudget) !== goalJson(budget)) fail("SAME_ORIGINAL_LEDGER_DRIFT_NO_RETRY");
    const dockerExecutable = await realpath(T.dockerExecutable); live();
    const endpoint = `unix://${join(homedir(), ".docker/run/docker.sock")}`;
    effect();
    docker = runGoalDockerJob({ dockerExecutable, daemonEndpoint: endpoint, imageId: context.execution.imageId,
      inputRoot: captured.inputRoot, manifest: captured.manifest, expectedManifestSha256: captured.expectedManifestSha256,
      entryPath: context.execution.offlineTestPath, evidenceRoot: paths.requestEvidenceRoot,
      limits: { cpus: T.cpus, memoryBytes: declared.memoryMiB * 1024 * 1024, pids: declared.pids,
        scratchBytes: declared.scratchMiB * 1024 * 1024, wallMs: Math.max(1, Math.floor(jobDeadline - performance.now())),
        stdoutBytes: streamBytes, stderrBytes: streamBytes, controlTimeoutMs: T.dockerControlMs }, signal: control.signal,
      scorer: { path: runner.scorerPath, sha256: runner.scorerSha256, maximumInputBytes: recordBytes,
        input() {
          live();
          if (scoringState !== "ready" || !scoringInput || !scoringInputReceipt || !finalSeen) fail("ORIGINAL_READY_SCORER_INPUT_REQUIRED");
          return scoringInput.text;
        } },
      // Periodic currentness is NOT a new request start; a hold must not abort an
      // already-running job. New SDK starts separately use the queue restriction.
      async assertCurrent(signal) { signal.throwIfAborted(); await current(); signal.throwIfAborted(); },
      bridge: { limits: { frameBytes: T.controlFrameBytes, payloadBytes: T.controlPayloadBytes,
        inputBytes: Math.min(64 * 1024 * 1024, declared.outputBytes), replyBytes: Math.min(64 * 1024 * 1024, declared.outputBytes),
        frames: T.controlFrames, depth: 24, sequence: GOAL_MAX_EVENTS,
        wallMs: Math.max(1, Math.floor(jobDeadline - performance.now())), operationMs: T.controlOperationMs }, onRequest },
    }); // Fixed DEFAULT transport and program constructors; no injected production callbacks.
    // This chain is the actual resource's bounded terminal publication, not
    // an outer source/driver promise. Retirement joins it before store close.
    const terminalDocker = docker.then(async result => {
      await put("docker", { schema: "goal-offline-docker-evidence-v1", result, dockerExecutable,
        daemonEndpoint: endpoint, imageId: context.execution.imageId, technical: T }, true);
      let rawScore: string | null = null, scoreReceipt: GoalNativeEvidenceReceipt | null = null;
      if (result.scorer) {
        let readFailure: string | null = null;
        try { rawScore = await readGoalDockerScoredOutput(result); }
        catch (error) { readFailure = error instanceof Error ? error.message : "Original scorer output unavailable"; }
        scoreReceipt = await put("score-output", { schema: "goal-native-score-output-observation-v1",
          scorer: result.scorer, raw: rawScore, readFailure }, true);
      }
      return { result, rawScore, scoreReceipt };
    });
    dockerPublications.add(terminalDocker); void terminalDocker.catch(() => undefined);
    const observed = await terminalDocker, scored = observed.result, result = scored.job, job = result;
    let exactFinal = false;
    try { exactFinal = own(result.bridge?.finalPayload, ["command"]).command === "final"; } catch { /* Missing/unknown final is failed, never repaired. */ }
    const streamsComplete = (stream: { complete: boolean; truncated: boolean; overflow: boolean }) =>
      stream.complete && !stream.truncated && !stream.overflow;
    const completedPrograms = !failed && !control.signal.aborted && job.status === "completed" &&
      job.oomKilled === false && job.settled && job.cleanup.status === "removed" && job.evidenceStatus === "sealed" &&
      streamsComplete(job.stdout) && streamsComplete(job.stderr) &&
      scored.entry?.closed === true && scored.entry.exitCode === 0 && scored.entry.signal === null &&
      scored.scorer?.closed === true && scored.scorer.exitCode === 0 && scored.scorer.signal === null &&
      streamsComplete(scored.scorer.stdout) && streamsComplete(scored.scorer.stderr) &&
      scored.scorer.path === runner.scorerPath && scored.scorer.sha256 === runner.scorerSha256 &&
      scored.scorer.inputSha256 === scoringInput?.sha256 && scored.scorer.inputBytes === scoringInput?.bytes &&
      job.bridge?.phase === "completed" && !job.bridge.unresolved && finalSeen && !pending && allCoverage() &&
      [...requestRows.values()].every(row => row.state === "completed") && !publicationFailed;
    let campaign: GoalNativeEvidenceReceipt | undefined;
    if (exactFinal && completedPrograms && scoringInput && scoringInputReceipt && observed.rawScore !== null && observed.scoreReceipt) {
      recheckSource(); await current();
      let scores: ReturnType<typeof validateGoalNativeScoreOutput> | undefined;
      try { scores = validateGoalNativeScoreOutput(observed.rawScore, scoringInput, streamBytes); }
      catch (error) {
        await put("scorer-validation-failure", { schema: "goal-native-score-validation-failed-v1",
          output: observed.scoreReceipt.view, reason: error instanceof Error ? error.message : "Invalid scorer DATA",
          disposition: "stop-unscored-no-retry", scientificEligibility: "not-established" }, true);
      }
      if (scores) campaign = await put("campaign", { schema: "goal-native-campaign-results-v1", offlineOnly: true,
        scientificEligibility: "not-established", operationId: request.operationId, candidateHash: snapshot.candidateHash,
        captureHash: snapshot.snapshotHash, profileHash: profile.profileHash, planHash: geometry.planHash,
        nativePlanHash: nativePlan.nativePlanHash, protocolHash: runner.protocolHash,
        scorer: { path: runner.scorerPath, sha256: runner.scorerSha256, input: scoringInputReceipt.view,
          output: observed.scoreReceipt.view }, scores,
        requests: [...requestRows.entries()].map(([id, row]) => ({ id, trialId: row.trialId, agentId: row.agentId,
          state: row.state, record: row.receipt!.view })) });
    }
    const completed = exactFinal && completedPrograms && !!campaign;
    const receipt = await put("summary", { schema: "goal-offline-evidence-v1", status: completed ? "offline-completed" : "offline-failed",
      offlineOnly: true, scientificEligibility: "not-established", paidExecution: "not-installed", request, profile, snapshot,
      catalogDigest: catalog.digest, bootstrapDigest: assets.digest, nativePlanHash: nativePlan.nativePlanHash,
      campaignHash: campaign?.view.sha256 ?? null, scoreHash: observed.scoreReceipt?.view.sha256 ?? null,
      scoringPreparation: { state: scoringState, failure: scoringFailure, input: scoringInputReceipt?.view ?? null },
      trials: geometry.trials.map(trial => ({ id: trial.id, agents: geometry.plan.cells.find(cell => cell.id === trial.cellId)!.agents.map(agent =>
        ({ id: agent.id, profileId: agent.profileId, complete: agentStates.get(agentKey(trial.id, agent.id))?.complete === true })) })),
      sdkFailure, requests: [...requestRows.entries()].map(([id, row]) => ({ id, trialId: row.trialId, agentId: row.agentId, state: row.state, failure: row.failure ?? null })),
      recordBytes: usedRecordBytes, dockerStdoutBytes: job.stdout.bytes, dockerStderrBytes: job.stderr.bytes, technical: T }, !completed);
    const index = completed ? await put("index", {
      schema: "goal-native-execution-evidence-index-v1", operationId: request.operationId,
      offlineOnly: true, scientificEligibility: "not-established",
      // The index is an ORIGINAL opaque store record. It names every prior
      // sealed record; its own commitment is retained independently by Core.
      records: [...run.receipts.values()].map(value => value.view),
    }) : undefined;
    run.complete = completed;
    await close();
    return { kind: "known", output: { schema: "goal-offline-summary-v1", status: completed ? "offline-completed" : "offline-failed",
      offlineOnly: true, evidenceHash: receipt.view.sha256,
      ...(completed ? {} : { failure: goalOfflineFailureReason({ errors: job.errors, jobStatus: job.status,
        entryExitCode: scored.entry?.exitCode ?? null, bridgePhase: job.bridge?.phase ?? null, exactFinal, finalSeen,
        scoringState, scoringFailure, coverage: allCoverage(), pending, sdkFailure }) }), ...(index ? { indexHash: index.view.sha256 } : {}),
      ...(campaign && observed.scoreReceipt ? { campaignHash: campaign.view.sha256, scoreHash: observed.scoreReceipt.view.sha256 } : {}),
      records: run.receipts.size, profiles: bindings.length,
      trials: geometry.trials.length, agents: agentSlots, requests: requestRows.size } };
  } catch (cause) {
    failed = true; control.abort();
    try { await close(); } catch (cleanup) { throw new AggregateError([cause, cleanup], "Goal offline actual owned cleanup unresolved; no retry"); }
    throw cause;
  }
}
