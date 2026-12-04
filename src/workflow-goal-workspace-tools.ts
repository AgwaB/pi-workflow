import { createHash, randomBytes } from "node:crypto";
import { assertGoalProviderExtensionPin, resolveGoalProviderExtension, type GoalProviderExtensionPin } from "./goal-provider-extension.js";
import { prepareInitialSdkBootstrap } from "./goal-initial-sdk-bootstrap.js";
import type { HeldInitialNativeExtensions } from "./goal-initial-native-extensions.js";
import { joinInitialSdkOwnedCleanup, type InitialSdkOwnedAuth } from "./goal-initial-sdk-auth-operation.js";
import { channel as diagnosticChannel } from "node:diagnostics_channel";
import { isDeepStrictEqual, types as utilTypes } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  resolveGoalWorkspaceReadableSource,
  type GoalWorkspaceHostHandle } from "./goal-workspace-host.js";
import type { GoalCandidateSourceReadContinuation, GoalCandidateSourceReadReceipt } from "./types.js";
import { GOAL_MAX_BYTES, goalHash, goalJson } from "./goal-json.js";
import { goalFileContentIdentity, goalFileValueCheck, goalWorkspacePathCheck, type GoalWorkspacePath } from "./goal-workspace.js";
import {
  GOAL_NATIVE_EVIDENCE_PAGE_BYTES,
  type GoalNativeEvidencePage,
} from "./goal-native-evidence-page.js";
import { writeJsonExclusive, writeJsonAtomicDurable, syncFileAndDirectory, outsideRunLeaseContext, type RunLeaseAfterReleaseWait } from "./store.js";
import { isWorkflowStopRequestedError } from "./workflow-stop.js";
import { createAssistantMessageEventStream, type Provider } from "@earendil-works/pi-ai";
import { getApiProvider } from "@earendil-works/pi-ai/compat";
import { GOAL_REQUEST_UNSENT_RETRY_BACKOFF_MS, openGoalRequestTransportScope, waitGoalRequestUnsentBackoff } from "./goal-request-transport-observer.js";
import { GOAL_CEILING_FETCH_APIS, GOAL_CEILING_PROVIDERS, goalRequestBudgetNote, withGoalRequestBudgetNote } from "./goal-request-ceiling.js";
import { exchangeGoalAuthenticatedLocalChannel, openGoalAuthenticatedLocalChannel, openGoalAuthenticatedLocalSession,
  GOAL_AUTHENTICATED_ACTIVE_TIMEOUT, GOAL_AUTHENTICATED_RESPONSE_LIMIT, goalAuthenticatedRequestWasSent,
  type GoalAuthenticatedLocalClient, type GoalAuthenticatedLocalPeer } from "./goal-authenticated-local-channel.js";

const requestDiagnostics = diagnosticChannel("pi-workflow:goal-request");
const candidateRequestDiagnostics = diagnosticChannel("pi-workflow:goal-candidate-request");
function publishCandidateReceived(metadata: Readonly<Record<string, string>>) {
  if (!candidateRequestDiagnostics.hasSubscribers) return;
  try { candidateRequestDiagnostics.publish(Object.freeze({ phase: "received", ...metadata })); } catch {
    /* Observation cannot authorize, reject, or reorder host work. */
  }
}

export const GOAL_CANDIDATE_TOOLS = ["goal_candidate_read", "goal_candidate_write"] as const;
export type GoalCandidateTool = (typeof GOAL_CANDIDATE_TOOLS)[number];
export interface GoalCandidateToolChannel extends GoalAuthenticatedLocalClient {
  tools: readonly GoalCandidateTool[]
  /** Schema/UI hint only. The original host's private binding grants reads. */
  executionEvidence?: true;
}
export type GoalExecutionEvidenceReadResult = Readonly<{
  schema: "goal-native-execution-evidence-read-v1";
  status: "ok";
  snapshotHash: string;
  recordId: string;
  page: GoalNativeEvidencePage;
}>;
export type GoalExecutionEvidenceReadBinding = Readonly<{
  snapshotHash: string;
  requiredRecords: readonly string[];
  read(
    recordId: string,
    offset: number,
  ): Promise<GoalExecutionEvidenceReadResult>;
}>;
type Result = Record<string, unknown>;
type Operation = {
  fingerprint: string;
  authority?: string;
  promise: Promise<Result>;
  result?: Result;
  phase: "pending" | "awaiting-ack" | "settled" | "unknown";
  intent: unknown;
  path: string;
  owned: boolean;
  acknowledged: boolean;
  peer?: GoalAuthenticatedLocalPeer;
  sourceReceipt?: Readonly<GoalCandidateSourceReadReceipt>;
  executionEvidence?: GoalExecutionEvidenceReadResult;
  sourceInvalidation?: { path: string; expectedDigest: string };
  /** Held by a graceful pause before it started: no authority check, no effect. */
  held?: boolean
};

/**
 * A request or tool operation a graceful pause held and then refused: it never
 * started, so nothing was reserved or changed. Channels answer it as a denial.
 */
export class GoalHeldRequestDenied extends Error {
  constructor(cause?: unknown) {
    super("Goal paused while this request was held; it was not sent", { cause });
    this.name = "GoalHeldRequestDenied";
  }
}

const GOAL_NATIVE_READ_CONTENT_CHARS = 320_000;
const GOAL_NATIVE_CONTEXT_STRUCTURE_LIMIT = 4_096 * 16;
const GOAL_NATIVE_READ_HASH = /^[a-f0-9]{64}$/;
const GOAL_NATIVE_READ_SCHEMA = "goal-native-read-context-v1" as const;

export type GoalNativeReadWitness = Readonly<{
  schema: typeof GOAL_NATIVE_READ_SCHEMA;
  attemptRoot: string;
  contextRoot: string;
  readRoot: string;
  coverage: "none" | "complete" | "incomplete";
  readOperations: number;
  readToolResults: number;
  sourceChars: number;
  retainedToolResultChars: number;
  /** Separate DATA branch, absent byte-for-byte for file-only Contexts. */
  executionEvidence?: Readonly<{
    root: string;
    operations: number;
    toolResults: number;
    chars: number;
  }>;
}>;

type NativeReadLeaf = Readonly<{ operationId: string; hash: string; sourceChars: number }>;

function nativeReadAttemptRoot(attemptKey: string): string {
  return goalHash({ domain: "goal-native-read-attempt-v1", attemptKey });
}

const NATIVE_ASYNC_FUNCTION_PROTOTYPE = Object.getPrototypeOf(async function () {});

function assertSafeNativeToolExecute(value: unknown): void {
  if (typeof value !== "function")
    throw new Error("Goal native read tool execute is not a function");
  if (utilTypes.isProxy(value))
    throw new Error("Goal native read tool execute contains a proxy");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Function.prototype && prototype !== NATIVE_ASYNC_FUNCTION_PROTOTYPE)
    throw new Error("Goal native read tool execute has an unsafe prototype");
  if ((prototype === NATIVE_ASYNC_FUNCTION_PROTOTYPE &&
      Object.getPrototypeOf(prototype) !== Function.prototype) ||
      Object.getPrototypeOf(Function.prototype) !== Object.prototype ||
      Object.getPrototypeOf(Object.prototype) !== null)
    throw new Error("Goal native read tool execute has an unsafe prototype chain");
  for (const inherited of prototype === Function.prototype
    ? [Function.prototype, Object.prototype] : [prototype, Function.prototype, Object.prototype]) {
    if (Object.getOwnPropertyDescriptor(inherited, "toJSON") !== undefined)
      throw new Error("Goal native read tool execute contains inherited toJSON behavior");
  }
  const ownKeys = Reflect.ownKeys(value);
  const allowed = new Set(["length", "name", "arguments", "caller", "prototype"]);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (descriptors.toJSON !== undefined)
    throw new Error("Goal native read tool execute contains toJSON behavior");
  if (Object.values(descriptors).some(descriptor => !("value" in descriptor)))
    throw new Error("Goal native read tool execute contains an accessor");
  if (ownKeys.length > allowed.size || ownKeys.some(key => typeof key !== "string" || !allowed.has(key)))
    throw new Error("Goal native read tool execute contains unsafe metadata");
  const length = descriptors.length?.value;
  if (
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    typeof descriptors.name?.value !== "string" ||
    (descriptors.arguments !== undefined &&
      descriptors.arguments.value !== null) ||
    (descriptors.caller !== undefined && descriptors.caller.value !== null)
  )
    throw new Error(
      "Goal native read tool execute has an invalid intrinsic shape",
    );
  const callbackPrototype = descriptors.prototype?.value;
  if (callbackPrototype !== undefined) {
    if (callbackPrototype === null || typeof callbackPrototype !== "object" ||
        utilTypes.isProxy(callbackPrototype) ||
        Object.getPrototypeOf(callbackPrototype) !== Object.prototype)
      throw new Error("Goal native read tool execute has an unsafe callback prototype");
    const callbackPrototypeKeys = Reflect.ownKeys(callbackPrototype);
    const callbackPrototypeDescriptors = Object.getOwnPropertyDescriptors(callbackPrototype);
    if (callbackPrototypeKeys.length !== 1 || callbackPrototypeKeys[0] !== "constructor" ||
        !("value" in callbackPrototypeDescriptors.constructor) ||
        callbackPrototypeDescriptors.constructor.value !== value)
      throw new Error("Goal native read tool execute has unsafe callback prototype metadata");
  }
}

function assertSafeNativeContext(value: unknown): void {
  type Position = "context" | "tools" | "tool" | "execute" | "other";
  type Inspection = Readonly<{ value: unknown; position: Position; exiting?: true }>;
  const visiting = new WeakSet<object>();
  const done = new WeakMap<object, Set<Position>>();
  const pending: Inspection[] = [{ value, position: "context" }];
  let nodes = 0, keys = 0;
  while (pending.length) {
    const inspection = pending.pop()!;
    const current = inspection.value;
    if (inspection.position === "tools" && current !== undefined && !Array.isArray(current))
      throw new Error("Goal native read context tools must be an array");
    if (inspection.position === "tool" &&
        (current === null || typeof current !== "object" || Array.isArray(current)))
      throw new Error("Goal native read context tool must be a record");
    if (inspection.position === "execute") {
      assertSafeNativeToolExecute(current);
      continue;
    }
    if (current === null || current === undefined ||
        ["string", "number", "boolean"].includes(typeof current)) continue;
    if (typeof current === "function")
      throw new Error("Goal native read context contains a function");
    if (typeof current === "symbol")
      throw new Error("Goal native read context contains a symbol");
    if (typeof current === "bigint")
      throw new Error("Goal native read context contains a non-JSON primitive");
    if (typeof current !== "object")
      throw new Error("Goal native read context contains an unsupported value");
    if (inspection.exiting) {
      visiting.delete(current);
      const positions = done.get(current) ?? new Set<Position>();
      positions.add(inspection.position);
      done.set(current, positions);
      continue;
    }
    if (utilTypes.isProxy(current))
      throw new Error("Goal native read context contains a proxy");
    if (visiting.has(current))
      throw new Error("Goal native read context contains a cycle");
    if (done.get(current)?.has(inspection.position)) continue;
    const array = Array.isArray(current);
    const prototype = Object.getPrototypeOf(current);
    if (array ? prototype !== Array.prototype : ![Object.prototype, null].includes(prototype))
      throw new Error("Goal native read context contains a nonplain object");
    const prototypeToJSON = prototype === null ? undefined :
      Object.getOwnPropertyDescriptor(prototype, "toJSON");
    if (prototypeToJSON !== undefined)
      throw new Error("Goal native read context contains inherited toJSON behavior");
    const ownKeys = Reflect.ownKeys(current);
    nodes += 1; keys += ownKeys.length;
    if (nodes > GOAL_NATIVE_CONTEXT_STRUCTURE_LIMIT || keys > GOAL_NATIVE_CONTEXT_STRUCTURE_LIMIT)
      throw new Error("Goal native read context structure exceeds its inspection ceiling");
    const descriptors = Object.getOwnPropertyDescriptors(current);
    if (array) {
      const length = descriptors.length;
      if (!length || !("value" in length) || !Number.isSafeInteger(length.value) ||
          length.value < 0 || length.value > 4_096)
        throw new Error("Goal native read context contains an unbounded array");
    }
    visiting.add(current);
    pending.push({ value: current, position: inspection.position, exiting: true });
    for (let index = ownKeys.length - 1; index >= 0; index--) {
      const key = ownKeys[index];
      if (typeof key !== "string")
        throw new Error("Goal native read context contains a symbol");
      const descriptor = Object.getOwnPropertyDescriptor(descriptors, key)?.value as PropertyDescriptor | undefined;
      if (!descriptor || !("value" in descriptor))
        throw new Error("Goal native read context contains an accessor");
      if (key === "toJSON")
        throw new Error("Goal native read context contains toJSON behavior");
      if (!array || key !== "length") {
        const position: Position =
          inspection.position === "context" && key === "tools" ? "tools" :
          inspection.position === "tools" && /^(0|[1-9][0-9]*)$/.test(key) &&
            Number(key) < (descriptors.length?.value as number) ? "tool" :
          inspection.position === "tool" && key === "execute" ? "execute" : "other";
        pending.push({ value: descriptor.value, position });
      }
    }
  }
}

type NativePayloadContainer = Record<string, unknown> | unknown[];
type NativePayloadAssignment = (value: unknown) => void;

function inspectNativePayloadContainer(value: object, immutable: boolean): {
  array: boolean;
  descriptors: Record<string, PropertyDescriptor>;
  keys: string[];
} {
  if (utilTypes.isProxy(value))
    throw new Error("Goal request payload contains a proxy");
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : ![Object.prototype, null].includes(prototype))
    throw new Error("Goal request payload contains an unsafe prototype");
  if (Object.getPrototypeOf(Object.prototype) !== null ||
      Object.getPrototypeOf(Array.prototype) !== Object.prototype)
    throw new Error("Goal request payload intrinsic prototype chain changed");
  for (const inherited of array ? [Array.prototype, Object.prototype] : prototype === null ? [] : [Object.prototype]) {
    if (Object.getOwnPropertyDescriptor(inherited, "toJSON") !== undefined)
      throw new Error("Goal request payload contains inherited toJSON behavior");
  }
  if (immutable && (!Object.isFrozen(value) || (!array && prototype !== null)))
    throw new Error("Goal request payload snapshot is not recursively immutable plain data");
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some(key => typeof key !== "string"))
    throw new Error("Goal request payload contains a symbol");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = ownKeys as string[];
  if (array) {
    const length = descriptors.length;
    if (!length || !("value" in length) || !Number.isSafeInteger(length.value) ||
        length.value < 0 || length.value > GOAL_NATIVE_CONTEXT_STRUCTURE_LIMIT ||
        keys.length !== length.value + 1)
      throw new Error("Goal request payload contains an invalid or unbounded array");
    for (let index = 0; index < length.value; index++) {
      if (keys[index] !== String(index))
        throw new Error("Goal request payload contains a sparse or decorated array");
    }
    if (keys[keys.length - 1] !== "length")
      throw new Error("Goal request payload contains invalid array metadata");
  }
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!descriptor || !("value" in descriptor))
      throw new Error("Goal request payload contains an accessor");
    if (key === "toJSON")
      throw new Error("Goal request payload contains toJSON behavior");
    if (key !== "length" && !descriptor.enumerable)
      throw new Error("Goal request payload contains hidden metadata");
    if (immutable && (descriptor.configurable || descriptor.writable))
      throw new Error("Goal request payload snapshot is mutable");
  }
  return { array, descriptors, keys };
}

function assertNativePayloadPrimitive(value: unknown): void {
  if (value === null || value === undefined ||
      typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value === "function")
    throw new Error("Goal request payload contains a function");
  if (typeof value === "symbol")
    throw new Error("Goal request payload contains a symbol");
  if (typeof value === "bigint" || typeof value === "number")
    throw new Error("Goal request payload contains a non-JSON primitive");
  throw new Error("Goal request payload contains an unsupported value");
}

function snapshotGoalNativePayload(value: unknown): NativePayloadContainer {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Goal request payload must be a plain record");
  type Pending = Readonly<{
    source: unknown;
    assign: NativePayloadAssignment;
    exiting?: { source: object; target: NativePayloadContainer };
  }>;
  const state = new WeakMap<object, "visiting" | "done">();
  const clones = new WeakMap<object, NativePayloadContainer>();
  let snapshot: unknown;
  let nodes = 0, keys = 0;
  const pending: Pending[] = [{ source: value, assign: next => { snapshot = next; } }];
  while (pending.length) {
    const item = pending.pop()!;
    if (item.exiting) {
      state.set(item.exiting.source, "done");
      Object.freeze(item.exiting.target);
      continue;
    }
    const current = item.source;
    if (current === null || typeof current !== "object") {
      assertNativePayloadPrimitive(current);
      item.assign(current);
      continue;
    }
    const prior = state.get(current);
    if (prior === "visiting")
      throw new Error("Goal request payload contains a cycle");
    if (prior === "done") {
      item.assign(clones.get(current)!);
      continue;
    }
    const inspected = inspectNativePayloadContainer(current, false);
    nodes += 1;
    keys += inspected.keys.length;
    if (nodes > GOAL_NATIVE_CONTEXT_STRUCTURE_LIMIT || keys > GOAL_NATIVE_CONTEXT_STRUCTURE_LIMIT)
      throw new Error("Goal request payload structure exceeds its inspection ceiling");
    const target: NativePayloadContainer = inspected.array
      ? new Array(inspected.descriptors.length.value)
      : (Object.create(null) as Record<string, unknown>);
    item.assign(target);
    state.set(current, "visiting");
    clones.set(current, target);
    pending.push({
      source: current,
      assign: item.assign,
      exiting: { source: current, target },
    });
    for (let index = inspected.keys.length - 1; index >= 0; index--) {
      const key = inspected.keys[index];
      if (inspected.array && key === "length") continue;
      const child = inspected.descriptors[key].value;
      pending.push({ source: child, assign: next => {
        Object.defineProperty(target, key, {
          value: next, enumerable: true, configurable: true, writable: true,
        });
      } });
    }
  }
  return snapshot as NativePayloadContainer;
}

function assertGoalNativePayloadSnapshot(value: unknown): void {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Goal request payload snapshot must be a plain record");
  type Inspection = Readonly<{ value: unknown; exiting?: object }>;
  const state = new WeakMap<object, "visiting" | "done">();
  const pending: Inspection[] = [{ value }];
  let nodes = 0, keys = 0;
  while (pending.length) {
    const inspection = pending.pop()!;
    if (inspection.exiting) {
      state.set(inspection.exiting, "done");
      continue;
    }
    const current = inspection.value;
    if (current === null || typeof current !== "object") {
      assertNativePayloadPrimitive(current);
      continue;
    }
    const prior = state.get(current);
    if (prior === "visiting")
      throw new Error("Goal request payload snapshot contains a cycle");
    if (prior === "done") continue;
    const inspected = inspectNativePayloadContainer(current, true);
    nodes += 1; keys += inspected.keys.length;
    if (nodes > GOAL_NATIVE_CONTEXT_STRUCTURE_LIMIT || keys > GOAL_NATIVE_CONTEXT_STRUCTURE_LIMIT)
      throw new Error("Goal request payload snapshot exceeds its inspection ceiling");
    state.set(current, "visiting");
    pending.push({ value: current, exiting: current });
    for (let index = inspected.keys.length - 1; index >= 0; index--) {
      const key = inspected.keys[index];
      if (!inspected.array || key !== "length")
        pending.push({ value: inspected.descriptors[key].value });
    }
  }
}

function safeNativeRecord(value: unknown, label: string): Record<string, PropertyDescriptor> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || utilTypes.isProxy(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    throw new Error(`Goal native read ${label} must be a non-proxy plain record`);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).some(key => typeof key !== "string") ||
      Object.values(descriptors).some(descriptor => !("value" in descriptor)))
    throw new Error(`Goal native read ${label} contains an accessor or symbol`);
  return descriptors;
}

function safeNativeArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value) || utilTypes.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype)
    throw new Error(`Goal native read ${label} must be a non-proxy array`);
  const descriptors = Object.getOwnPropertyDescriptors(value as object);
  const length = descriptors.length?.value;
  if (!Number.isSafeInteger(length) || length < 0 || length > 4_096)
    throw new Error(`Goal native read ${label} has an invalid or unbounded length`);
  if (Reflect.ownKeys(value).some(key => typeof key !== "string") ||
      Object.entries(descriptors).some(([key, descriptor]) =>
        key !== "length" && (!/^(0|[1-9][0-9]*)$/.test(key) || !("value" in descriptor))))
    throw new Error(`Goal native read ${label} contains an accessor or invalid index`);
  const captured = Array.from({ length }, (_unused, index) => {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !("value" in descriptor))
      throw new Error(`Goal native read ${label} is sparse or contains an accessor`);
    return descriptor.value;
  });
  return Object.freeze(captured);
}

function nativeData(descriptors: Record<string, PropertyDescriptor>, key: string): unknown {
  return descriptors[key]?.value;
}

function nativeReadParams(value: unknown): Readonly<Record<string, unknown>> {
  const descriptors = safeNativeRecord(value, "tool arguments");
  if (Object.hasOwn(descriptors, "kind")) {
    if (
      Object.keys(descriptors).length !== 3 ||
      Object.keys(descriptors).some(
        (key) => !["kind", "recordId", "offset"].includes(key),
      ) ||
      nativeData(descriptors, "kind") !== "execution-evidence"
    )
      throw new Error(
        "Goal native execution evidence selector must be exclusive",
      );
    const recordId = nativeData(descriptors, "recordId"),
      offset = nativeData(descriptors, "offset");
    nativeEvidenceRecordId(recordId);
    if (!nativeEvidenceInteger(offset))
      throw new Error("Goal native execution evidence offset is invalid");
    // Reject hidden metadata/toJSON/prototype behavior before dispatch, not by coercion.
    inspectNativePayloadContainer(value as Record<string, unknown>, false);
    return Object.freeze({ kind: "execution-evidence", recordId, offset });
  }
  if (Object.keys(descriptors).some(key => !["path", "cursor", "maxPages"].includes(key)))
    throw new Error("Goal native read tool arguments contain unsupported fields");
  const path = nativeData(descriptors, "path");
  goalWorkspacePathCheck(path);
  const cursor = nativeData(descriptors, "cursor");
  if (cursor !== undefined && (typeof cursor !== "string" || cursor.length > 256))
    throw new Error("Goal native read cursor is invalid");
  const maxPages = nativeData(descriptors, "maxPages");
  if (maxPages !== undefined && (!Number.isSafeInteger(maxPages) || (maxPages as number) < 1 || (maxPages as number) > 32))
    throw new Error("Goal native read page cap is invalid");
  return Object.freeze({ path, ...(cursor === undefined ? {} : { cursor }),
    ...(maxPages === undefined ? {} : { maxPages }) });
}

// Same canonical public DATA IDs as the opaque evidence store; never paths.
const GOAL_NATIVE_EVIDENCE_RECORD_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;
function nativeEvidenceRecordId(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !GOAL_NATIVE_EVIDENCE_RECORD_ID.test(value) ||
    /[^a-zA-Z0-9_.:-]/.test(value)
  )
    throw new Error(
      "Goal native execution evidence canonical record ID required",
    );
}
function nativeEvidenceHash(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === 64 &&
    GOAL_NATIVE_READ_HASH.test(value)
  );
}
function nativeEvidenceInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    !Object.is(value, -0) &&
    value >= 0
  );
}
function nativeEvidenceDescriptors(
  value: unknown,
  keys: readonly string[],
  label: string,
) {
  const descriptors = safeNativeRecord(value, label);
  inspectNativePayloadContainer(value as Record<string, unknown>, false);
  if (
    Object.keys(descriptors).length !== keys.length ||
    Object.keys(descriptors).some((key) => !keys.includes(key))
  )
    throw new Error(
      `Goal native execution evidence ${label} has unsupported fields`,
    );
  return descriptors;
}

/** Copy only descriptor-owned bounded DATA. Fractional/-0 SDK values stay inside page.text. */
function nativeEvidenceReadResult(
  value: unknown,
  selector: Readonly<{ recordId: unknown; offset: unknown }>,
  expectedSnapshot?: string,
): GoalExecutionEvidenceReadResult {
  nativeEvidenceRecordId(selector.recordId);
  if (!nativeEvidenceInteger(selector.offset))
    throw new Error("Goal native execution evidence offset is invalid");
  const result = nativeEvidenceDescriptors(
    value,
    ["schema", "status", "snapshotHash", "recordId", "page"],
    "result",
  );
  const snapshotHash = nativeData(result, "snapshotHash"),
    recordId = nativeData(result, "recordId");
  if (
    nativeData(result, "schema") !== "goal-native-execution-evidence-read-v1" ||
    nativeData(result, "status") !== "ok" ||
    !nativeEvidenceHash(snapshotHash) ||
    (expectedSnapshot !== undefined && snapshotHash !== expectedSnapshot) ||
    recordId !== selector.recordId
  )
    throw new Error(
      "Goal native execution evidence result snapshot/record binding mismatch",
    );
  const page = nativeEvidenceDescriptors(
    nativeData(result, "page"),
    [
      "schema",
      "sha256",
      "totalBytes",
      "offset",
      "bytes",
      "nextOffset",
      "eof",
      "text",
    ],
    "page",
  );
  const sha256 = nativeData(page, "sha256"),
    totalBytes = nativeData(page, "totalBytes");
  const offset = nativeData(page, "offset"),
    bytes = nativeData(page, "bytes"),
    nextOffset = nativeData(page, "nextOffset");
  const eof = nativeData(page, "eof"),
    text = nativeData(page, "text");
  if (
    nativeData(page, "schema") !== "goal-native-evidence-page-v1" ||
    !nativeEvidenceHash(sha256) ||
    !nativeEvidenceInteger(totalBytes) ||
    totalBytes > 128 * 1024 * 1024 ||
    !nativeEvidenceInteger(offset) ||
    offset !== selector.offset ||
    offset > totalBytes ||
    !nativeEvidenceInteger(bytes) ||
    bytes > GOAL_NATIVE_EVIDENCE_PAGE_BYTES ||
    !nativeEvidenceInteger(nextOffset) ||
    nextOffset !== offset + bytes ||
    nextOffset > totalBytes ||
    typeof eof !== "boolean" ||
    eof !== (nextOffset === totalBytes) ||
    (!eof && bytes === 0) ||
    typeof text !== "string" ||
    text.length > GOAL_NATIVE_EVIDENCE_PAGE_BYTES ||
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
      text,
    ) ||
    Buffer.byteLength(text, "utf8") !== bytes
  )
    throw new Error(
      "Goal native execution evidence page census/UTF-8/continuation is invalid",
    );
  if (
    offset === 0 &&
    eof &&
    createHash("sha256").update(text, "utf8").digest("hex") !== sha256
  )
    throw new Error("Goal native execution evidence full-record hash mismatch");
  return Object.freeze({
    schema: "goal-native-execution-evidence-read-v1",
    status: "ok",
    snapshotHash,
    recordId: selector.recordId,
    page: Object.freeze({
      schema: "goal-native-evidence-page-v1",
      sha256,
      totalBytes,
      offset,
      bytes,
      nextOffset,
      eof,
      text,
    }),
  });
}

function nativeEvidenceLeaf(
  operationId: unknown,
  params: Readonly<Record<string, unknown>>,
  value: unknown,
  snapshotHash?: string,
): NativeReadLeaf {
  if (
    typeof operationId !== "string" ||
    !operationId.length ||
    operationId.length > 256
  )
    throw new Error(
      "Goal native execution evidence operation identity is invalid",
    );
  const result = nativeEvidenceReadResult(
    value,
    { recordId: params.recordId, offset: params.offset },
    snapshotHash,
  );
  return Object.freeze({
    operationId,
    sourceChars: result.page.text.length,
    hash: goalHash({
      domain: "goal-native-execution-evidence-leaf-v1",
      operationId,
      ...result,
    }),
  });
}
function nativeEvidenceRoot(
  leaves: ReadonlyMap<string, NativeReadLeaf>,
): string {
  return goalHash({
    domain: "goal-native-execution-evidence-root-v1",
    root: nativeReadRoot(leaves),
    operations: leaves.size,
  });
}

/** Only the host supplies this TCB port; actor JSON/hints cannot create it. */
function captureNativeEvidenceBinding(
  value: GoalExecutionEvidenceReadBinding | undefined,
): GoalExecutionEvidenceReadBinding | undefined {
  if (value === undefined) return undefined;
  const descriptors = nativeEvidenceDescriptors(
    value,
    ["snapshotHash", "requiredRecords", "read"],
    "trusted binding",
  );
  const snapshotHash = nativeData(descriptors, "snapshotHash"),
    reader = nativeData(descriptors, "read");
  if (
    !nativeEvidenceHash(snapshotHash) ||
    typeof reader !== "function" ||
    utilTypes.isProxy(reader)
  )
    throw new Error(
      "Goal native execution evidence trusted binding is invalid",
    );
  const requiredRecords = safeNativeArray(
    nativeData(descriptors, "requiredRecords"),
    "required DATA records",
  );
  inspectNativePayloadContainer(
    nativeData(descriptors, "requiredRecords") as string[],
    false,
  );
  for (const recordId of requiredRecords) nativeEvidenceRecordId(recordId);
  if (new Set(requiredRecords).size !== requiredRecords.length)
    throw new Error(
      "Goal native execution evidence duplicate required record ID",
    );
  return Object.freeze({
    snapshotHash,
    requiredRecords: Object.freeze(requiredRecords as string[]),
    read: (recordId: string, offset: number) =>
      Reflect.apply(reader, value, [
        recordId,
        offset,
      ]) as Promise<GoalExecutionEvidenceReadResult>,
  });
}

function nativePageBytes(page: Record<string, unknown>): { bytes: Buffer; sourceChars: number } {
  const encoding = page.encoding, content = page.content;
  if (!["utf8", "base64"].includes(encoding as string) || typeof content !== "string")
    throw new Error("Goal native read page encoding/content is invalid");
  const bytes = Buffer.from(content, encoding as BufferEncoding);
  if (bytes.toString(encoding as BufferEncoding) !== content)
    throw new Error("Goal native read page content is noncanonical");
  let lineBreaks = 0;
  for (const byte of bytes) if (byte === 10) lineBreaks++;
  const lines = bytes.length === 0 ? 0 : lineBreaks + (bytes[bytes.length - 1] === 10 ? 0 : 1);
  if (!Number.isSafeInteger(page.returnedBytes) || page.returnedBytes !== bytes.length ||
      !Number.isSafeInteger(page.returnedLines) || page.returnedLines !== lines ||
      typeof page.eof !== "boolean" ||
      (page.eof ? page.nextCursor !== null :
        typeof page.nextCursor !== "string" || !page.nextCursor.length || page.nextCursor.length > 256))
    throw new Error("Goal native read page census/cursor is invalid");
  return { bytes, sourceChars: content.length };
}

function nativeReadLeaf(input: {
  operationId: unknown; path: unknown; artifact: unknown; expectedDigest: unknown;
  page: unknown; sourceReceipt: unknown; absentCursor?: unknown;
}): NativeReadLeaf {
  if (typeof input.operationId !== "string" || !input.operationId.length || input.operationId.length > 256)
    throw new Error("Goal native read operation identity is invalid");
  goalWorkspacePathCheck(input.path);
  if (typeof input.expectedDigest !== "string" || !GOAL_NATIVE_READ_HASH.test(input.expectedDigest))
    throw new Error("Goal native read expected digest is invalid");
  const pageDescriptors = safeNativeRecord(input.page, "page");
  const page = Object.fromEntries(Object.entries(pageDescriptors).map(([key, descriptor]) => [key, descriptor.value]));
  const { bytes, sourceChars } = nativePageBytes(page);
  const artifactIdentity = goalFileIdentity(input.artifact);
  let receipt: Record<string, unknown> | null;
  if (input.artifact === null) {
    if (
      input.sourceReceipt !== undefined ||
      input.expectedDigest !== goalHash(null) ||
      (input.absentCursor !== undefined && input.absentCursor !== "") ||
      page.encoding !== "utf8" ||
      page.content !== "" ||
      bytes.length !== 0 ||
      page.returnedLines !== 0 ||
      page.nextCursor !== null ||
      page.eof !== true
    )
      throw new Error("Goal native read absent-source semantics are invalid");
    receipt = null;
  } else {
    const receiptDescriptors = safeNativeRecord(
      input.sourceReceipt,
      "source receipt",
    );
    receipt = Object.fromEntries(
      Object.entries(receiptDescriptors).map(([key, descriptor]) => [
        key,
        descriptor.value,
      ]),
    );
    if (
      receipt.path !== input.path ||
      receipt.expectedDigest !== input.expectedDigest ||
      receipt.sourceDigest !== goalHash(artifactIdentity) ||
      typeof receipt.evidenceRef !== "string" ||
      !receipt.evidenceRef.length ||
      receipt.evidenceRef.length > 4_096 ||
      !(
        receipt.cursor === null ||
        (typeof receipt.cursor === "string" && receipt.cursor.length <= 256)
      ) ||
      receipt.nextCursor !== page.nextCursor ||
      receipt.eof !== page.eof ||
      receipt.encoding !== page.encoding ||
      receipt.content !== page.content ||
      receipt.returnedBytes !== page.returnedBytes ||
      receipt.returnedLines !== page.returnedLines
    )
      throw new Error(
        "Goal native read source receipt does not reconstruct the actual page",
      );
  }
  const contentHash = createHash("sha256").update(bytes).digest("hex");
  const hash = goalHash({
    domain: "goal-native-read-leaf-v1",
    operationId: input.operationId,
    path: input.path,
    artifact: artifactIdentity,
    expectedDigest: input.expectedDigest,
    sourceReceipt: receipt === null ? null : {
      path: receipt.path, expectedDigest: receipt.expectedDigest, sourceDigest: receipt.sourceDigest,
      evidenceRef: receipt.evidenceRef, cursor: receipt.cursor, nextCursor: receipt.nextCursor,
      eof: receipt.eof, encoding: receipt.encoding, contentHash,
      contentChars: sourceChars, returnedBytes: receipt.returnedBytes, returnedLines: receipt.returnedLines,
    },
    page: { encoding: page.encoding, contentHash, contentChars: sourceChars,
      returnedBytes: page.returnedBytes, returnedLines: page.returnedLines,
      nextCursor: page.nextCursor, eof: page.eof },
  });
  return Object.freeze({ operationId: input.operationId, hash, sourceChars });
}

function nativeReadRoot(leaves: ReadonlyMap<string, NativeReadLeaf>): string {
  const hash = createHash("sha256").update("goal-native-read-root-v1\0");
  for (const operationId of [...leaves.keys()].sort()) {
    const leaf = leaves.get(operationId)!;
    hash.update(String(Buffer.byteLength(operationId))).update(":").update(operationId)
      .update(":").update(leaf.hash).update("\0");
  }
  return hash.update(String(leaves.size)).digest("hex");
}

function immutableNativeReadWitness(value: unknown): GoalNativeReadWitness {
  const descriptors = safeNativeRecord(value, "witness");
  const allowed = ["schema", "attemptRoot", "contextRoot", "readRoot", "coverage", "readOperations",
    "readToolResults", "sourceChars", "retainedToolResultChars"];
  const evidenceValue = nativeData(descriptors, "executionEvidence");
  let executionEvidence: GoalNativeReadWitness["executionEvidence"];
  if (Object.hasOwn(descriptors, "executionEvidence")) {
    const data = nativeEvidenceDescriptors(
      evidenceValue,
      ["root", "operations", "toolResults", "chars"],
      "witness DATA branch",
    );
    const root = nativeData(data, "root"),
      operations = nativeData(data, "operations");
    const toolResults = nativeData(data, "toolResults"),
      chars = nativeData(data, "chars");
    if (
      !nativeEvidenceHash(root) ||
      !nativeEvidenceInteger(operations) ||
      operations > 4_096 ||
      !nativeEvidenceInteger(toolResults) ||
      toolResults !== operations ||
      !nativeEvidenceInteger(chars) ||
      chars > GOAL_NATIVE_READ_CONTENT_CHARS ||
      nativeData(descriptors, "coverage") === "none"
    )
      throw new Error("Goal native read witness DATA branch is invalid");
    executionEvidence = Object.freeze({ root, operations, toolResults, chars });
  }
  if (
    Object.keys(descriptors).length !==
      allowed.length + (executionEvidence ? 1 : 0) ||
    Object.keys(descriptors).some(
      (key) => !allowed.includes(key) && key !== "executionEvidence",
    ) ||
    nativeData(descriptors, "schema") !== GOAL_NATIVE_READ_SCHEMA ||
    !["none", "complete", "incomplete"].includes(
      nativeData(descriptors, "coverage") as string,
    ) ||
    ["attemptRoot", "contextRoot", "readRoot"].some(
      (key) =>
        typeof nativeData(descriptors, key) !== "string" ||
        !GOAL_NATIVE_READ_HASH.test(nativeData(descriptors, key) as string),
    ) ||
    [
      "readOperations",
      "readToolResults",
      "sourceChars",
      "retainedToolResultChars",
    ].some(
      (key) =>
        !Number.isSafeInteger(nativeData(descriptors, key)) ||
        (nativeData(descriptors, key) as number) < 0,
    ) ||
    (nativeData(descriptors, "retainedToolResultChars") as number) >
      GOAL_NATIVE_READ_CONTENT_CHARS ||
    (nativeData(descriptors, "sourceChars") as number) +
      (executionEvidence?.chars ?? 0) >
      (nativeData(descriptors, "retainedToolResultChars") as number) ||
    (nativeData(descriptors, "readToolResults") as number) >
      (nativeData(descriptors, "readOperations") as number) ||
    (nativeData(descriptors, "coverage") === "none" &&
      (nativeData(descriptors, "readOperations") !== 0 ||
        nativeData(descriptors, "readToolResults") !== 0))
  )
    throw new Error("Goal native read witness is invalid");
  return Object.freeze({
    ...Object.fromEntries(
      allowed.map((key) => [key, nativeData(descriptors, key)]),
    ),
    ...(executionEvidence ? { executionEvidence } : {}),
  }) as GoalNativeReadWitness;
}

/**
 * Observes only authentic native goal_candidate_read call/result linkage and
 * actual tool-result text. It intentionally ignores unrelated SDK/UI metadata;
 * the locked original adapter remains responsible for transforming this exact
 * native Context into the opaque HTTP body committed by the request channel.
 * pi-agent-core carries AgentTool.execute in Context.tools, but each qualified
 * pi-ai OpenAI adapter projects only the Tool definition fields. The validator
 * therefore accepts only that exact runtime callback position after descriptor
 * and intrinsic-prototype inspection; it never invokes or serializes execute.
 * This is ordinary provider-path observation, not G002/G003 qualification and
 * not an independent decoder or claim about compressed body contents.
 */
export function captureGoalNativeReadWitness(
  context: unknown,
  attemptKey: string,
): GoalNativeReadWitness {
  if (typeof attemptKey !== "string" || !attemptKey.length || attemptKey.length > 256)
    throw new Error("Goal native read attempt identity is invalid");
  assertSafeNativeContext(context);
  const contextDescriptors = safeNativeRecord(context, "context");
  const messages = safeNativeArray(nativeData(contextDescriptors, "messages"), "messages");
  const sourceCalls = new Map<string, { params: Readonly<Record<string, unknown>>; result: boolean }>();
  const leaves = new Map<string, NativeReadLeaf>();
  const evidenceLeaves = new Map<string, NativeReadLeaf>();
  const contextHash = createHash("sha256").update("goal-native-read-context-root-v1\0");
  let readToolResults = 0, sourceChars = 0, retainedToolResultChars = 0;
  let evidenceCalls = 0,
    evidenceChars = 0;
  const addLeaf = (leaf: NativeReadLeaf) => {
    if (leaves.has(leaf.operationId) || evidenceLeaves.has(leaf.operationId))
      throw new Error("Goal native read operation is duplicated");
    leaves.set(leaf.operationId, leaf);
    sourceChars += leaf.sourceChars;
  };
  for (let messageIndex = 0; messageIndex < messages.length; messageIndex++) {
    const messageDescriptors = safeNativeRecord(messages[messageIndex], `message ${messageIndex}`);
    const role = nativeData(messageDescriptors, "role");
    if (role === "assistant") {
      const content = safeNativeArray(nativeData(messageDescriptors, "content"), `assistant content ${messageIndex}`);
      for (
        let contentIndex = 0;
        contentIndex < content.length;
        contentIndex++
      ) {
        const itemDescriptors = safeNativeRecord(content[contentIndex], `assistant item ${messageIndex}:${contentIndex}`);
        if (nativeData(itemDescriptors, "type") !== "toolCall" ||
            nativeData(itemDescriptors, "name") !== GOAL_CANDIDATE_TOOLS[0]) continue;
        const id = nativeData(itemDescriptors, "id");
        if (typeof id !== "string" || !id.length || id.length > 256 || sourceCalls.has(id))
          throw new Error("Goal native read tool call identity is invalid or duplicated");
        const params = nativeReadParams(nativeData(itemDescriptors, "arguments"));
        sourceCalls.set(id, { params, result: false });
        if (params.kind === "execution-evidence") evidenceCalls++;
        contextHash
          .update(
            goalHash({
              domain: "goal-native-read-call-v1",
              messageIndex,
              contentIndex,
              toolCallId: id,
              toolName: GOAL_CANDIDATE_TOOLS[0],
              params,
            }),
          )
          .update("\0");
      }
      continue;
    }
    if (role !== "toolResult") continue;
    const toolCallId = nativeData(messageDescriptors, "toolCallId");
    const toolName = nativeData(messageDescriptors, "toolName");
    const content = safeNativeArray(nativeData(messageDescriptors, "content"), `tool result content ${messageIndex}`);
    let retainedText = "";
    for (let contentIndex = 0; contentIndex < content.length; contentIndex++) {
      const itemDescriptors = safeNativeRecord(content[contentIndex], `tool result item ${messageIndex}:${contentIndex}`);
      if (nativeData(itemDescriptors, "type") !== "text" || typeof nativeData(itemDescriptors, "text") !== "string")
        throw new Error("Goal native read requires text-only tool results");
      const text = nativeData(itemDescriptors, "text") as string;
      retainedToolResultChars += text.length;
      if (retainedToolResultChars > GOAL_NATIVE_READ_CONTENT_CHARS)
        throw new Error("Goal native read retained tool-result content exceeds its ceiling");
      retainedText += text;
    }
    if (toolName !== GOAL_CANDIDATE_TOOLS[0] || nativeData(messageDescriptors, "isError") !== false)
      throw new Error("Goal native read coverage requires read-only non-error tool results");
    if (typeof toolCallId !== "string" || !sourceCalls.has(toolCallId))
      throw new Error("Goal native read tool result lacks its original call association");
    const call = sourceCalls.get(toolCallId)!;
    if (call.result || content.length !== 1)
      throw new Error("Goal native read tool result is duplicated or fragmented");
    call.result = true;
    let result: Result;
    try {
      result = JSON.parse(retainedText) as Result;
    } catch {
      throw new Error("Goal native read tool-result text is not actual JSON");
    }
    const isEvidence = call.params.kind === "execution-evidence";
    const maxPages = call.params.maxPages;
    if (isEvidence) {
      const leaf = nativeEvidenceLeaf(toolCallId, call.params, result);
      if (evidenceLeaves.has(leaf.operationId) || leaves.has(leaf.operationId))
        throw new Error(
          "Goal native execution evidence operation is duplicated",
        );
      evidenceLeaves.set(leaf.operationId, leaf);
      evidenceChars += leaf.sourceChars;
    } else if (result?.schema === "goal-candidate-read-batch-v1") {
      if (
        !Number.isSafeInteger(maxPages) ||
        (maxPages as number) < 2 ||
        result.requestedPages !== maxPages ||
        result.historicalPages === true ||
        result.inconsistentPages === true ||
        !(
          (result.status === "ok" &&
            result.eof === true &&
            result.stopReason === "eof") ||
          (result.status === "partial" &&
            result.partial === true &&
            ["page-limit", "aggregate-limit", "time-budget"].includes(
              result.stopReason as string,
            ))
        )
      )
        throw new Error(
          "Goal native read batch is blocked, UNKNOWN, historical, or inconsistent",
        );
      const pages = safeNativeArray(result.pages, "batch pages");
      if (
        !pages.length ||
        pages.length > 32 ||
        result.returnedPages !== pages.length
      )
        throw new Error("Goal native read batch page census is invalid");
      for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
        const pageDescriptors = safeNativeRecord(
          pages[pageIndex],
          `batch page ${pageIndex}`,
        );
        const operationId = nativeData(pageDescriptors, "operationId");
        if (pageIndex === 0 && operationId !== toolCallId)
          throw new Error(
            "Goal native read batch lost its original tool call identity",
          );
        const localPath = nativeData(pageDescriptors, "path");
        const localArtifact = nativeData(pageDescriptors, "artifact");
        const localExpectedDigest = nativeData(
          pageDescriptors,
          "expectedDigest",
        );
        const localIdentity = nativeData(
          pageDescriptors,
          "sourceReceiptIdentity",
        );
        const sharedIdentity =
          localIdentity === undefined
            ? result.sourceReceiptIdentity
            : localIdentity;
        let reconstructedReceipt: unknown;
        const compactReceipt = nativeData(pageDescriptors, "sourceReceipt");
        if (compactReceipt !== undefined) {
          const identityDescriptors = safeNativeRecord(
            sharedIdentity,
            "batch source receipt identity",
          );
          const receiptDescriptors = safeNativeRecord(
            compactReceipt,
            "batch source receipt",
          );
          reconstructedReceipt = Object.freeze({
            ...Object.fromEntries(
              Object.entries(identityDescriptors).map(([key, descriptor]) => [
                key,
                descriptor.value,
              ]),
            ),
            ...Object.fromEntries(
              Object.entries(receiptDescriptors).map(([key, descriptor]) => [
                key,
                descriptor.value,
              ]),
            ),
            encoding: nativeData(
              safeNativeRecord(
                nativeData(pageDescriptors, "page"),
                "batch page payload",
              ),
              "encoding",
            ),
            content: nativeData(
              safeNativeRecord(
                nativeData(pageDescriptors, "page"),
                "batch page payload",
              ),
              "content",
            ),
          });
        }
        addLeaf(
          nativeReadLeaf({
            operationId,
            path: localPath === undefined ? result.path : localPath,
            artifact:
              localArtifact === undefined ? result.artifact : localArtifact,
            expectedDigest:
              localExpectedDigest === undefined
                ? result.expectedDigest
                : localExpectedDigest,
            page: nativeData(pageDescriptors, "page"),
            sourceReceipt: reconstructedReceipt,
            absentCursor: call.params.cursor,
          }),
        );
      }
    } else {
      if ((maxPages !== undefined && maxPages !== 1) || result?.status !== "ok")
        throw new Error("Goal native read single-page result is invalid");
      const receipt =
        result.sourceReceipt === undefined
          ? undefined
          : {
              ...(result.sourceReceipt as Record<string, unknown>),
              encoding: (result.page as Record<string, unknown>)?.encoding,
              content: (result.page as Record<string, unknown>)?.content,
            };
      addLeaf(
        nativeReadLeaf({
          operationId: toolCallId,
          path: result.path,
          artifact: result.artifact,
          expectedDigest: result.expectedDigest,
          page: result.page,
          sourceReceipt: receipt,
          absentCursor: call.params.cursor,
        }),
      );
    }
    if (!isEvidence) readToolResults++;
    contextHash
      .update(
        goalHash({
          domain: "goal-native-read-result-v1",
          messageIndex,
          toolCallId,
          toolName,
          textChars: retainedText.length,
          textHash: createHash("sha256")
            .update(retainedText, "utf8")
            .digest("hex"),
        }),
      )
      .update("\0");
  }
  const missing = [...sourceCalls.values()].some(call => !call.result);
  const coverage = sourceCalls.size === 0 ? "none" : missing ? "incomplete" : "complete";
  return immutableNativeReadWitness({
    schema: GOAL_NATIVE_READ_SCHEMA,
    attemptRoot: nativeReadAttemptRoot(attemptKey),
    contextRoot: contextHash.update(String(sourceCalls.size)).update(":").update(String(readToolResults + evidenceLeaves.size))
      .digest("hex"),
    readRoot: nativeReadRoot(leaves),
    coverage,
    readOperations: leaves.size,
    readToolResults,
    sourceChars,
    retainedToolResultChars,
    ...(evidenceCalls
      ? {
          executionEvidence: {
            root: nativeEvidenceRoot(evidenceLeaves),
            operations: evidenceLeaves.size,
            toolResults: evidenceLeaves.size,
            chars: evidenceChars,
          },
        }
      : {}),
  });
}

/** Restriction transport only; disk evidence never restores original live custody. */
export async function openGoalCandidateToolChannel(input: {
  directory: string;
  evidenceRoot: string;
  identity: unknown;
  attemptKey: string;
  workspace: GoalWorkspaceHostHandle;
  tools: readonly GoalCandidateTool[];
  sourceProgress?: GoalCandidateSourceReadContinuation;
  /** Trusted ORIGINAL host closure, never actor JSON or a channel hint. */
  executionEvidence?: GoalExecutionEvidenceReadBinding;
  assertCurrent(): Promise<string>;
  assertLive(): void;
  stopped: AbortSignal;
}) {
  if (!input.tools.length || !input.tools.includes("goal_candidate_read") ||
      new Set(input.tools).size !== input.tools.length || input.tools.some((tool ) => !GOAL_CANDIDATE_TOOLS.includes(tool)))
    throw new Error("Goal candidate unsupported tool ceiling");
  const tools = Object.freeze([...input.tools]);
  const executionEvidence = captureNativeEvidenceBinding(
    input.executionEvidence,
  );
  const evidenceEpochs = new Map<
    string,
    Readonly<{ sha256: string; totalBytes: number }>
  >();
  const referenceManifest = input.workspace.baseline.referenceManifest;
  const readablePaths = [
    ...input.workspace.baseline.scope,
    ...(referenceManifest?.files.map((file) => file.path) ?? []),
  ];
  const channelIdentity = referenceManifest
    ? {
        owner: input.identity,
        referenceManifestHash: goalHash(referenceManifest),
      }
    : input.identity;
  const socketPath = join(input.directory, "tools.sock");
  let channelId = "";
  const operations = new Map<string, Operation>();
  const admitted = new Set<Promise<unknown>>();
  let closed = false, poisoned = false, queue = Promise.resolve();
  let originalAuthority: string | undefined;
  const live = () => {
    if (closed) throw new Error("Goal candidate channel retired");
    input.stopped.throwIfAborted(); input.assertLive();
  };
  // Graceful pause: a new operation waits, before it starts, until the hold
  // ends or the channel stops; a stopped wait ends as a denial with no effect.
  let hold: { active: boolean; denied: boolean; waiting: Set<{ since: number }> } | undefined;
  const departedPeers = new WeakSet<GoalAuthenticatedLocalPeer>();
  const waitWhileHeld = async (operation: Operation) => {
    const state = hold;
    if (!state?.active) return;
    const entry = { since: Date.now() };
    state.waiting.add(entry);
    operation.held = true;
    try {
      while (state.active) {
        live();
        await new Promise((resolve ) => setTimeout(resolve, 50));
      }
      // Nobody is left to receive the result of a worker that disconnected.
      if (operation.peer && departedPeers.has(operation.peer))
        throw new Error("Goal candidate worker disconnected while its operation was held");
      if (state.denied) throw new GoalHeldRequestDenied();
      operation.held = false; // released: it starts normally
    } finally { state.waiting.delete(entry); }
  };
  const track = <T>(promise: Promise<T>): Promise<T> => {
    admitted.add(promise);
    void promise.then(() => admitted.delete(promise), () => admitted.delete(promise));
    return promise;
  };
  const unknown = async (operation: Operation, cause: unknown): Promise<Result> => {
    poisoned = true; operation.phase = "unknown";
    operation.result = { status: "unknown", message: `Goal candidate outcome UNKNOWN: ${String(cause)}` };
    // Only a positively returned original exclusive creation permits mutation.
    // Collision/uncertain creation retains its exact bytes and in-memory UNKNOWN.
    if (operation.owned)
      await writeJsonAtomicDurable(operation.path, { intent: operation.intent, phase: "unknown", result: operation.result }).catch(() => undefined);
    return operation.result;
  };
  const check = async (operation?: Operation) => {
    live(); const authority = await input.assertCurrent(); live();
    if (originalAuthority !== undefined && originalAuthority !== authority) throw new Error("Goal candidate original backend authority changed");
    originalAuthority = authority;
    if (operation?.authority && operation.authority !== authority) throw new Error("Goal candidate original backend authority changed");
    return authority;
  };
  const request = (
    data: any,
    peer: GoalAuthenticatedLocalPeer,
  ): Promise<Result> => {
    if (typeof data.toolCallId !== "string" || !data.toolCallId.length || data.toolCallId.length > 256)
      throw new Error("Goal candidate invalid request identity/arguments");
    const params = data.params;
    const validate = () => {
      if (!params || typeof params !== "object" || Array.isArray(params) ||
        Object.keys(data).some((key ) => !["toolCallId", "tool", "params"].includes(key)))
      throw new Error("Goal candidate invalid request arguments");
      if (data.tool === GOAL_CANDIDATE_TOOLS[0]) {
        const descriptors = safeNativeRecord(params, "tool arguments");
        if (
          ["kind", "recordId", "offset"].some((key) =>
            Object.hasOwn(descriptors, key),
          )
        ) {
          const selected = nativeReadParams(params);
          if (
            selected.kind !== "execution-evidence" ||
            !tools.includes(data.tool) ||
            !executionEvidence
          )
            throw new Error(
              "Goal candidate original execution evidence binding unavailable",
            );
          return; // DATA has no path, membership or filesystem continuation.
        }
      }
      const action = params.operation ?? "replace";
      const writeFields: Record<string, string[]> = {
      replace: ["path", "expectedDigest", "content"],
      begin: ["path", "operation", "expectedDigest", "bytes", "sha256"],
      chunk: ["path", "operation", "uploadId", "offset", "encoding", "content"],
      commit: ["path", "operation", "uploadId"],
    };
      const allowed = data.tool === GOAL_CANDIDATE_TOOLS[0] ? ["path", "cursor", "maxPages"]
      : typeof action === "string" && Object.hasOwn(writeFields, action) ? writeFields[action] : undefined;
      if (!allowed) throw new Error("Goal candidate unsupported replacement operation");
      if (!tools.includes(data.tool) || Object.keys(params).some((key ) => !allowed.includes(key)))
      throw new Error("Goal candidate unsupported tool/arguments");
      goalWorkspacePathCheck(params.path);
      if (!(
          data.tool === GOAL_CANDIDATE_TOOLS[0]
            ? readablePaths
            : input.workspace.baseline.scope).includes(params.path)) throw new Error("Goal candidate path outside admitted operation scope");
      if (data.tool === GOAL_CANDIDATE_TOOLS[0] && params.cursor !== undefined &&
        (typeof params.cursor !== "string" || params.cursor.length > 256))
      throw new Error("Goal candidate invalid source cursor");
      if (data.tool === GOAL_CANDIDATE_TOOLS[0] && params.maxPages !== undefined &&
        (typeof params.maxPages !== "number" || !Number.isSafeInteger(params.maxPages) ||
          params.maxPages < 1 || params.maxPages > 32))
      throw new Error("Goal candidate invalid source page cap");
      if (data.tool === GOAL_CANDIDATE_TOOLS[1]) {
      if ((action === "replace" || action === "begin") &&
          (typeof params.expectedDigest !== "string" || !/^[a-f0-9]{64}$/.test(params.expectedDigest)))
        throw new Error("Goal candidate invalid expected digest");
      if (action === "replace" && (typeof params.content !== "string" || Buffer.byteLength(params.content) > 8192))
        throw new Error("Goal candidate invalid write arguments");
      if (action === "begin" && (!Number.isSafeInteger(params.bytes) || params.bytes < 0 ||
          (params.sha256 !== undefined && (typeof params.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(params.sha256)))))
        throw new Error("Goal candidate invalid replacement census");
      if ((action === "chunk" || action === "commit") &&
          (typeof params.uploadId !== "string" || !params.uploadId.length || params.uploadId.length > 256))
        throw new Error("Goal candidate invalid upload identity");
      if (action === "chunk") {
        if (!Number.isSafeInteger(params.offset) || params.offset < 0 ||
            !["utf8", "base64"].includes(params.encoding) || typeof params.content !== "string" ||
            !params.content.length || params.content.length > 5464)
          throw new Error("Goal candidate invalid replacement chunk");
        const bytes = Buffer.from(params.content, params.encoding);
        if (!bytes.length || bytes.length > 4096 ||
            bytes.toString(params.encoding) !== params.content)
          throw new Error("Goal candidate noncanonical or oversized replacement chunk");
      }
    }
    };
    const fingerprint = goalHash({ tool: data.tool, params });
    const previous = operations.get(data.toolCallId);
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        return Promise.resolve({ status: "blocked", denial: true, message: "Goal candidate tool call ID reused with changed request" });
      // An uncertain effect is historical evidence, not a fresh request to
      // validate against authority that may since have changed.
      if (previous.phase === "unknown") return Promise.resolve(previous.result!);
      return track((async () => {
        if (previous.phase === "settled") {
          try { await check(previous); validate(); return previous.result!; }
          catch (error) { return { status: "blocked", denial: true, message: String(error) }; }
        }
        await check(previous);
        validate();
        if (previous.phase === "awaiting-ack") return unknown(previous, "prior response has no settled acknowledgement");
        const result = await previous.promise;
        await check(previous);
        const phaseAfterWait = previous.phase as Operation["phase"];
        if (previous.peer !== peer && phaseAfterWait !== "settled")
          return { status: "unknown", message: "Goal candidate original operation has not been durably acknowledged" };
        return result;
      })());
    }
    if (poisoned) return Promise.resolve({ status: "blocked", denial: true, message: "Goal candidate unresolved UNKNOWN outcome" });
    // Reserve identity synchronously, before any authority/disk/effect await.
    const operation: Operation = { fingerprint, phase: "pending", owned: false, acknowledged: false, promise: Promise.resolve({}),
      peer,
      path: join(input.evidenceRoot, channelId, `${goalHash(data.toolCallId)}.json`),
      intent: { schema: "goal-candidate-operation-v1", channelId, identity: channelIdentity,
        attemptKey: input.attemptKey, toolCallId: data.toolCallId, tool: data.tool, params, fingerprint } };
    operations.set(data.toolCallId, operation);
    operation.promise = track(
      queue.then(async () => {
        let creationAttempted = false;
        try {
          await waitWhileHeld(operation);
          operation.authority = await check();
          if (poisoned)
            throw new Error("Goal candidate unresolved UNKNOWN outcome");
          validate();
          if (
            data.tool === GOAL_CANDIDATE_TOOLS[0] &&
            params.kind === "execution-evidence"
          ) {
            const binding = executionEvidence;
            if (!binding)
              throw new Error(
                "Goal candidate original execution evidence binding unavailable",
              );
            const evidenceLive = () => {
              live();
              if (
                poisoned ||
                operation.phase === "unknown" ||
                !operation.peer ||
                departedPeers.has(operation.peer)
              )
                throw new Error(
                  "Goal candidate execution evidence lost its original live peer",
                );
            };
            evidenceLive();
            operation.intent = {
              ...(operation.intent as object),
              authority: operation.authority,
            };
            creationAttempted = true;
            if (
              !(await writeJsonExclusive(operation.path, {
                intent: operation.intent,
                phase: "pending",
              }))
            )
              throw new Error(
                "Goal candidate existing intent is not live authority",
              );
            operation.owned = true;
            await syncFileAndDirectory(operation.path);
            await check(operation);
            evidenceLive();
            // No workspace resolver, file read, source receipt or sourceProgress on this branch.
            const result = nativeEvidenceReadResult(
              await binding.read(params.recordId, params.offset),
              params,
              binding.snapshotHash,
            );
            await check(operation);
            evidenceLive();
            const epoch = evidenceEpochs.get(result.recordId);
            if (
              epoch &&
              (epoch.sha256 !== result.page.sha256 ||
                epoch.totalBytes !== result.page.totalBytes)
            )
              throw new Error(
                "Goal candidate execution evidence record epoch changed",
              );
            evidenceEpochs.set(
              result.recordId,
              Object.freeze({
                sha256: result.page.sha256,
                totalBytes: result.page.totalBytes,
              }),
            );
            await writeJsonAtomicDurable(operation.path, {
              intent: operation.intent,
              phase: "awaiting-ack",
              result,
            });
            await check(operation);
            evidenceLive();
            operation.phase = "awaiting-ack";
            operation.result = result;
            operation.executionEvidence = result;
            return result;
          }
          const referenceRead =
            data.tool === GOAL_CANDIDATE_TOOLS[0] &&
            !input.workspace.baseline.scope.includes(params.path);
          // The original reference resolver already performs this complete
          // inspection. Keep W's wrapper-visible pre/post observations unchanged.
          const before = referenceRead
            ? undefined
            : await input.workspace.inspectCandidate();
          await check(operation);
          const file = referenceRead
            ? await resolveGoalWorkspaceReadableSource(
                input.workspace,
                params.path,
              )
            : before?.files.find((value) => value.path === params.path);
          if (referenceRead) await check(operation);
          if (!file) throw new Error("Goal candidate omitted admitted path");
          const action = params.operation ?? "replace";
          if (
            data.tool === GOAL_CANDIDATE_TOOLS[1] &&
            (action === "replace" || action === "begin") &&
            params.expectedDigest !== goalHash(file.value)
          )
            throw new Error("Goal candidate stale digest");
          if (
            data.tool === GOAL_CANDIDATE_TOOLS[0] &&
            file.value === null &&
            params.cursor !== undefined &&
            params.cursor !== ""
          )
            throw new Error("Goal candidate cursor belongs to a missing file");
          const sourceCursor =
            data.tool === GOAL_CANDIDATE_TOOLS[0] && file.value !== null
              ? input.sourceProgress
                ? input.sourceProgress.resolve(params.path, params.cursor)
                : params.cursor === ""
                  ? undefined
                  : params.cursor
              : undefined;
          operation.intent = {
            ...(operation.intent as object),
            authority: operation.authority,
            ...(data.tool === GOAL_CANDIDATE_TOOLS[0] && file.value !== null
              ? { source: { cursor: sourceCursor ?? null } }
              : {}),
          };
          creationAttempted = true;
          if (
            !(await writeJsonExclusive(operation.path, {
              intent: operation.intent,
              phase: "pending",
            }))
          )
            throw new Error(
              "Goal candidate existing intent is not live authority",
            );
          operation.owned = true;
          await syncFileAndDirectory(operation.path);
          await check(operation);
          if (poisoned)
            throw new Error("Goal candidate unresolved UNKNOWN outcome");
          let result: Result;
          let sourceReceipt: GoalCandidateSourceReadReceipt | undefined;
          if (data.tool === GOAL_CANDIDATE_TOOLS[0]) {
            if (file.value === null) {
              if (params.cursor !== undefined && params.cursor !== "")
                throw new Error(
                  "Goal candidate cursor belongs to a missing file",
                );
              result = {
                status: "ok",
                path: file.path,
                artifact: null,
                expectedDigest: goalHash(null),
                page: {
                  encoding: "utf8",
                  content: "",
                  returnedBytes: 0,
                  returnedLines: 0,
                  nextCursor: null,
                  eof: true,
                },
              };
            } else {
              // The only continuation cursor comes from a prior authenticated
              // host receipt. Worker-supplied locators can select that exact
              // receipt but cannot advance, replace, or mint one.
              const cursor = sourceCursor;
              const expectedDigest = goalHash(file.value);
              const page = await input.workspace.readSourcePage(
                params.path,
                cursor,
              );
              await check(operation);
              const currentFile = await resolveGoalWorkspaceReadableSource(
                input.workspace,
                params.path,
              );
              await check(operation);
              if (
                !currentFile ||
                goalHash(currentFile.value) !== goalHash(file.value) ||
                !isDeepStrictEqual(
                  goalFileIdentity(page.artifact),
                  goalFileContentIdentity(file.value),
                )
              )
                throw new Error(
                  "Goal candidate source changed during page observation",
                );
              const sourceEvidence =
                input.sourceProgress?.handoff(params.path, expectedDigest) ??
                [];
              result = { ...page, expectedDigest, sourceEvidence };
              sourceReceipt = {
                path: page.path,
                expectedDigest,
                sourceDigest: goalHash(goalFileContentIdentity(page.artifact)),
                evidenceRef: operation.path,
                cursor: cursor ?? null,
                nextCursor: page.page.nextCursor,
                eof: page.page.eof,
                encoding: page.page.encoding,
                content: page.page.content,
                returnedBytes: page.page.returnedBytes,
                returnedLines: page.page.returnedLines,
              };
              const {
                encoding: _encoding,
                content: _content,
                ...receiptEvidence
              } = sourceReceipt;
              result = { ...result, sourceReceipt: receiptEvidence };
            }
          } else if (action === "begin") {
            result = {
              status: "ok",
              ...(await input.workspace.beginCandidateReplacement({
                path: params.path,
                expectedDigest: params.expectedDigest,
                bytes: params.bytes,
                sha256: params.sha256,
                attemptKey: input.attemptKey,
                operationId: data.toolCallId,
              })),
            };
          } else if (action === "chunk") {
            result = {
              status: "ok",
              ...(await input.workspace.appendCandidateReplacement({
                path: params.path,
                uploadId: params.uploadId,
                offset: params.offset,
                hex: Buffer.from(params.content, params.encoding).toString(
                  "hex",
                ),
                attemptKey: input.attemptKey,
                operationId: data.toolCallId,
              })),
            };
          } else if (action === "commit") {
            result = {
              status: "ok",
              candidate: await input.workspace.commitCandidateReplacement({
                path: params.path,
                uploadId: params.uploadId,
                attemptKey: input.attemptKey,
                operationId: data.toolCallId,
              }),
            };
          } else {
            result = {
              status: "ok",
              candidate: await input.workspace.writeCandidate(
                params.path,
                params.expectedDigest,
                params.content,
              ),
            };
          }
          if (
            data.tool === GOAL_CANDIDATE_TOOLS[1] &&
            (action === "replace" || action === "commit")
          )
            operation.sourceInvalidation = {
              path: params.path,
              expectedDigest: goalHash(file.value),
            };
          await check(operation);
          await writeJsonAtomicDurable(operation.path, {
            intent: operation.intent,
            phase: "awaiting-ack",
            result,
          });
          await check(operation);
          if (operation.phase === "unknown")
            return unknown(
              operation,
              "response lost during outcome publication",
            );
          operation.phase = "awaiting-ack";
          operation.result = result;
          operation.sourceReceipt =
            sourceReceipt && Object.freeze({ ...sourceReceipt });
          return result;
        } catch (error) {
          if (operation.phase === "unknown") return unknown(operation, error);
          if (creationAttempted) return unknown(operation, error);
          operation.phase = "settled";
          operation.result = {
            status: "blocked",
            denial: true,
            message: String(error),
          };
          if (operation.authority) {
            try {
              operation.intent = {
                ...(operation.intent as object),
                authority: operation.authority,
              };
              if (
                !(await writeJsonExclusive(operation.path, {
                  intent: operation.intent,
                  phase: "settled",
                  result: operation.result,
                }))
              )
                throw new Error(
                  "Goal candidate denial evidence already exists",
                );
              operation.owned = true;
              await syncFileAndDirectory(operation.path);
            } catch (error) {
              return unknown(operation, error);
            }
          }
          return operation.result;
        }
      }),
    );
    queue = operation.promise.then(
      () => undefined,
      () => undefined,
    );
    return operation.promise;
  };
  await mkdir(input.directory, { mode: 0o700 });
  // Socket callbacks outlive launch preparation; original Goal checks still authorize every operation.
  const server = await outsideRunLeaseContext(() => openGoalAuthenticatedLocalChannel({
    socketPath, attemptKey: input.attemptKey, stopped: input.stopped, requestLimit: 32_768,
    async onRequest(data, peer) {
      const promise = request(data, peer);
      if (candidateRequestDiagnostics.hasSubscribers && typeof data.toolCallId === "string" &&
          typeof data.tool === "string" && data.params && typeof data.params === "object")
        publishCandidateReceived({ attemptKey: input.attemptKey, channelId, toolCallId: data.toolCallId,
          tool: data.tool, fingerprint: goalHash({ tool: data.tool, params: data.params }) });
      return await promise;
    },
    async onAcknowledged(data: Record<string, unknown>, result, peer) {
      if (typeof data.toolCallId !== "string") throw new Error("Goal candidate acknowledgement identity invalid");
      const operation = operations.get(data.toolCallId);
      const requestFingerprint = goalHash({ tool: data.tool, params: data.params });
      if (result.denial === true && result.status === "blocked") {
        if (operation?.peer === peer && operation.owned && operation.phase === "settled" &&
            operation.fingerprint === requestFingerprint && isDeepStrictEqual(result, operation.result))
          operation.acknowledged = true;
        return { status: "acknowledged" };
      }
      if (!operation) throw new Error("Goal candidate unknown acknowledgement");
      if (operation.phase !== "settled" && operation.peer !== peer)
        throw new Error("Goal candidate acknowledgement belongs to another authenticated connection");
      if (operation.peer !== peer) {
        if (operation.fingerprint !== requestFingerprint || !isDeepStrictEqual(result, operation.result))
          throw new Error("Goal candidate duplicate response identity mismatch");
        return { status: "acknowledged" };
      }
      if (operation.fingerprint !== requestFingerprint) {
        if (result.status !== "blocked") throw new Error("Goal candidate denial settlement mismatch");
        return { status: "acknowledged" };
      }
      await check(operation); await operation.promise; await check(operation);
      if (operation.phase === "settled") return { status: "acknowledged" };
      if (operation.phase === "unknown") return operation.result!;
      if (operation.phase !== "awaiting-ack" || !operation.owned)
        throw new Error("Goal candidate acknowledgement unavailable");
      try {
        await writeJsonAtomicDurable(operation.path, { intent: operation.intent, phase: "settled", result: operation.result });
        await check(operation);
        if (poisoned) return await unknown(operation, "channel became UNKNOWN during acknowledgement");
        if (operation.sourceReceipt) input.sourceProgress?.settle({ ...operation.sourceReceipt });
        if (operation.sourceInvalidation) input.sourceProgress?.invalidate(
          operation.sourceInvalidation.path, operation.sourceInvalidation.expectedDigest);
        if (poisoned) return await unknown(operation, "channel became UNKNOWN during continuation settlement");
        operation.phase = "settled";
        operation.acknowledged = true;
        return { status: "acknowledged" };
      } catch (error) { return await unknown(operation, error); }
    },
    onDisconnect(peer) {
      departedPeers.add(peer);
      const detached: Operation[] = [];
      for (const operation of operations.values()) {
        // A held operation never started; it ends as a denial, not UNKNOWN.
        if (operation.peer !== peer || operation.phase === "settled" || operation.phase === "unknown" || operation.held) continue;
        operation.phase = "unknown"; poisoned = true; detached.push(operation);
      }
      return Promise.all(detached.map(async (operation ) => {
        await operation.promise.catch(() => undefined);
        return unknown(operation, "original authenticated connection lost before ACK settlement");
      })).then(() => undefined);
    },
  }));
  const channel = Object.freeze({
    socketPath: server.socketPath,
    attemptKey: server.attemptKey,
    channelId: server.channelId,
    secret: server.secret,
    hostKeyPin: server.hostKeyPin,
    tools,
    ...(executionEvidence ? { executionEvidence: true as const } : {}),
  });
  channelId = goalHash({
    identity: channelIdentity,
    attemptKey: input.attemptKey,
    channelId: channel.channelId,
  });
  let draining: Promise<void> | undefined;
  let drainComplete = false;
  const drain = (): Promise<void> => {
    if (draining) return draining;
    closed = true;
    draining = (async () => {
      await server.drain();
      while (admitted.size) await Promise.allSettled([...admitted]);
      for (const operation of operations.values()) {
        if (operation.held && operation.phase === "pending") continue; // never started; settles as a denial
        if (operation.phase === "pending" || operation.phase === "awaiting-ack") await unknown(operation, "channel retired without settled acknowledgement");
      }
      input.stopped.removeEventListener("abort", onAbort);
      if (poisoned) throw new Error("Goal candidate drain retains unresolved UNKNOWN outcome");
      drainComplete = true;
    })();
    return draining;
  };
  const onAbort = () => { void drain().catch(() => undefined); };
  input.stopped.addEventListener("abort", onAbort, { once: true });
  if (input.stopped.aborted) await drain();
  const extensionPath = join(input.directory, "tools.mjs");
  const extensionBytes = `import { registerGoalCandidateTools } from ${JSON.stringify(import.meta.url)};\nexport default pi => registerGoalCandidateTools(pi, ${JSON.stringify(channel)});\n`;
  try { await writeFile(extensionPath, extensionBytes, { mode: 0o600 }); }
  catch (error) { await drain(); throw error; }
  // Original-channel ACK observation only, including after successful drain.
  // Callers must separately bind current custody, source identity, and native
  // context retention; this method neither revives transport nor proves judgment.
  const assertCompleteSourceReadCoverage = (expected: readonly GoalWorkspacePath[]): void => {
    if (tools.length !== 1 || tools[0] !== "goal_candidate_read")
      throw new Error("Goal candidate complete source coverage requires a read-only channel");
    const capturedExpected: unknown = JSON.parse(goalJson(expected));
    if (!Array.isArray(capturedExpected) || !capturedExpected.length)
      throw new Error("Goal candidate source coverage requires nonempty expected paths");
    if (poisoned) throw new Error("Goal candidate source coverage retains UNKNOWN outcome");
    if (admitted.size || (draining && !drainComplete))
      throw new Error("Goal candidate source coverage awaits original request/drain settlement");
    const expectedByPath = new Map<string, {
      value: GoalWorkspacePath["value"];
      expectedDigest: string;
      sourceDigest: string;
      identity: ReturnType<typeof goalFileContentIdentity>;
    }>();
    for (const source of capturedExpected) {
      if (!source || typeof source !== "object" || Array.isArray(source) ||
          Object.keys(source).length !== 2 ||
          !Object.hasOwn(source, "path") || !Object.hasOwn(source, "value"))
        throw new Error("Goal candidate invalid expected source coverage path");
      const path = Object.getOwnPropertyDescriptor(source, "path");
      const value = Object.getOwnPropertyDescriptor(source, "value");
      if (!path || !("value" in path) || !value || !("value" in value))
        throw new Error("Goal candidate accessor expected source coverage path");
      goalWorkspacePathCheck(path.value);
      if (!readablePaths.includes(path.value))
        throw new Error("Goal candidate foreign expected source coverage path");
      if (value.value !== null) goalFileValueCheck(value.value);
      const expectedPath = path.value as string;
      const expectedValue = value.value as GoalWorkspacePath["value"];
      if (expectedByPath.has(expectedPath)) throw new Error("Goal candidate duplicate expected source coverage path");
      const identity = goalFileContentIdentity(expectedValue);
      expectedByPath.set(expectedPath, {
        value: expectedValue,
        expectedDigest: goalHash(expectedValue),
        sourceDigest: goalHash(identity),
        identity,
      });
    }
    for (const operation of operations.values()) {
      if (!operation.owned || !operation.peer || operation.phase !== "settled" || !operation.acknowledged)
        throw new Error("Goal candidate source coverage requires acknowledged settled owned original operations");
    }
    const readOperation = (operation: Operation, path: string): boolean => {
      const intent = operation.intent as { tool?: unknown; params?: { path?: unknown } };
      return (
        intent.tool === "goal_candidate_read" && intent.params?.path === path);
    };
    for (const [path, source] of expectedByPath) {
      const pathReceipts = [...operations.values()].flatMap((operation ) =>
        operation.sourceReceipt && readOperation(operation, path) ? [operation.sourceReceipt] : []);
      if (source.value === null) {
        if (pathReceipts.length) throw new Error(`Goal candidate source coverage observes a different content epoch for ${path}`);
        const absent = [...operations.values()].some((operation ) => {
          if (!readOperation(operation, path) || operation.sourceReceipt) return false;
          const result = operation.result as { status?: unknown; path?: unknown; artifact?: unknown;
            expectedDigest?: unknown; page?: { encoding?: unknown; content?: unknown; returnedBytes?: unknown;
              nextCursor?: unknown; eof?: unknown } };
          return (
            result?.status === "ok" && result.path === path && result.artifact === null &&
            result.expectedDigest === source.expectedDigest && result.page?.encoding === "utf8" &&
            result.page.content === "" && result.page.returnedBytes === 0 &&
            result.page.nextCursor === null && result.page.eof === true);
        });
        if (!absent) throw new Error(`Goal candidate source coverage lacks settled absent read for ${path}`);
        continue;
      }
      const absentObservation = [...operations.values()].some((operation ) => {
        if (!readOperation(operation, path) || operation.sourceReceipt) return false;
        return ((
            operation.result as { status?: unknown; artifact?: unknown } | undefined)?.status === "ok" &&
          (operation.result as { artifact?: unknown }).artifact === null);
      });
      if (absentObservation) throw new Error(`Goal candidate source coverage observes a different content epoch for ${path}`);
      const receipts = pathReceipts.map((receipt ) => ({ receipt }));
      const matching = receipts.filter(({ receipt }) =>
        receipt.path === path && receipt.expectedDigest === source.expectedDigest && receipt.sourceDigest === source.sourceDigest);
      if (matching.length !== receipts.length)
        throw new Error(`Goal candidate source coverage observes a different content epoch for ${path}`);
      if (!matching.length) throw new Error(`Goal candidate source coverage lacks original read receipt for ${path}`);
      let cursor: string | null = null, bytes = 0, lineBreaks = 0, lastByte: number | undefined;
      const hash = createHash("sha256");
      const seen = new Set<string | null>();
      for (;;) {
        if (seen.has(cursor)) throw new Error(`Goal candidate source coverage cursor cycle for ${path}`);
        seen.add(cursor);
        const pages = matching.filter(({ receipt }) => receipt.cursor === cursor);
        if (!pages.length) throw new Error(`Goal candidate source coverage cursor gap for ${path}`);
        const receipt = pages[0].receipt;
        if (pages.some(({ receipt: other }) => other.nextCursor !== receipt.nextCursor ||
            other.eof !== receipt.eof || other.encoding !== receipt.encoding ||
            other.content !== receipt.content || other.returnedBytes !== receipt.returnedBytes ||
            other.returnedLines !== receipt.returnedLines))
          throw new Error(`Goal candidate conflicting original source receipts for ${path}`);
        let page: Buffer;
        if (receipt.encoding === "utf8") {
          page = Buffer.from(receipt.content, "utf8");
          if (page.toString("utf8") !== receipt.content) throw new Error("Goal candidate noncanonical UTF-8 source receipt");
        } else if (receipt.encoding === "base64") {
          page = Buffer.from(receipt.content, "base64");
          if (page.toString("base64") !== receipt.content) throw new Error("Goal candidate noncanonical base64 source receipt");
        } else throw new Error("Goal candidate invalid source receipt encoding");
        if (!Number.isSafeInteger(receipt.returnedBytes) || receipt.returnedBytes !== page.length)
          throw new Error("Goal candidate source receipt byte census mismatch");
        bytes += page.length;
        for (const byte of page) if (byte === 10) lineBreaks++;
        if (page.length) lastByte = page[page.length - 1];
        hash.update(page);
        if (receipt.eof) {
          if (receipt.nextCursor !== null) throw new Error("Goal candidate source receipt EOF cursor mismatch");
          break;
        }
        if (typeof receipt.nextCursor !== "string" || !receipt.nextCursor.length)
          throw new Error("Goal candidate source coverage lacks EOF receipt");
        cursor = receipt.nextCursor;
      }
      const lines = bytes === 0 ? 0 : lineBreaks + (lastByte === 10 ? 0 : 1);
      if (bytes !== source.identity!.bytes || lines !== source.identity!.lines ||
          hash.digest("hex") !== source.identity!.sha256)
        throw new Error(`Goal candidate source coverage content mismatch for ${path}`);
    }
  };
  const assertNativeReadCoverage = (
    expected: readonly GoalWorkspacePath[],
    witness: GoalNativeReadWitness,
  ): void => {
    assertCompleteSourceReadCoverage(expected);
    const observed = immutableNativeReadWitness(witness);
    if (observed.attemptRoot !== nativeReadAttemptRoot(input.attemptKey))
      throw new Error("Goal candidate native read witness belongs to another attempt");
    if (observed.coverage !== "complete")
      throw new Error("Goal candidate native read witness is incomplete");
    const leaves = new Map<string, NativeReadLeaf>();
    const evidenceLeaves = new Map<string, NativeReadLeaf>();
    const recordPages = new Map<string, GoalNativeEvidencePage[]>();
    let sourceChars = 0,
      evidenceChars = 0;
    for (const [operationId, operation] of operations) {
      const intent = operation.intent as {
        tool?: unknown;
        params?: Record<string, unknown>;
      };
      const result = operation.result;
      if (
        intent.tool !== GOAL_CANDIDATE_TOOLS[0] ||
        !intent.params ||
        result?.status !== "ok"
      )
        throw new Error(
          "Goal candidate native read coverage contains a nonqualifying original operation",
        );
      if (intent.params.kind === "execution-evidence") {
        if (
          !executionEvidence ||
          !operation.executionEvidence ||
          result !== operation.executionEvidence ||
          operation.sourceReceipt ||
          operation.sourceInvalidation
        )
          throw new Error(
            "Goal candidate native DATA coverage lacks the original bound DATA read",
          );
        const data = nativeEvidenceReadResult(
          result,
          { recordId: intent.params.recordId, offset: intent.params.offset },
          executionEvidence.snapshotHash,
        );
        const leaf = nativeEvidenceLeaf(
          operationId,
          intent.params,
          data,
          executionEvidence.snapshotHash,
        );
        evidenceLeaves.set(operationId, leaf);
        evidenceChars += leaf.sourceChars;
        const pages = recordPages.get(data.recordId) ?? [];
        pages.push(data.page);
        recordPages.set(data.recordId, pages);
        continue; // DATA never contributes to file readRoot/sourceChars/required paths.
      }
      const receipt =
        operation.sourceReceipt === undefined
          ? undefined
          : { ...operation.sourceReceipt };
      const leaf = nativeReadLeaf({
        operationId,
        path: result.path,
        artifact: result.artifact,
        expectedDigest: result.expectedDigest,
        page: result.page,
        sourceReceipt: receipt,
        absentCursor: intent.params.cursor,
      });
      if (leaves.has(operationId))
        throw new Error("Goal candidate native read operation is duplicated");
      leaves.set(operationId, leaf);
      sourceChars += leaf.sourceChars;
    }
    if (observed.readOperations !== leaves.size || observed.sourceChars !== sourceChars ||
        observed.readRoot !== nativeReadRoot(leaves))
      throw new Error("Goal candidate native read witness does not match original ACK-settled operations");
    if (evidenceLeaves.size) {
      const data = observed.executionEvidence;
      if (
        !data ||
        data.operations !== evidenceLeaves.size ||
        data.toolResults !== evidenceLeaves.size ||
        data.chars !== evidenceChars ||
        data.root !== nativeEvidenceRoot(evidenceLeaves)
      )
        throw new Error(
          "Goal candidate native DATA witness does not match original ACK-settled operations",
        );
    } else if (observed.executionEvidence) {
      throw new Error(
        "Goal candidate native DATA witness has no original ACK-settled operations",
      );
    }
    // Required DATA must begin at byte zero and follow the original operation
    // order through actual EOF. Hashes/labels without these ACKed pages do not count.
    for (const recordId of executionEvidence?.requiredRecords ?? []) {
      const pages = recordPages.get(recordId);
      if (!pages?.length)
        throw new Error(
          `Goal candidate native DATA coverage lacks required record ${recordId}`,
        );
      const first = pages[0],
        hash = createHash("sha256");
      let nextOffset = 0,
        eof = false;
      for (const page of pages) {
        if (
          eof ||
          page.offset !== nextOffset ||
          page.sha256 !== first.sha256 ||
          page.totalBytes !== first.totalBytes
        )
          throw new Error(
            `Goal candidate native DATA coverage gap/overlap/epoch mismatch for ${recordId}`,
          );
        hash.update(page.text, "utf8");
        nextOffset = page.nextOffset;
        eof = page.eof;
      }
      if (
        !eof ||
        nextOffset !== first.totalBytes ||
        hash.digest("hex") !== first.sha256
      )
        throw new Error(
          `Goal candidate native DATA coverage lacks complete EOF/hash for ${recordId}`,
        );
    }
  };
  /** Graceful pause: hold new operations while started ones finish and are acknowledged. */
  const beginHold = () => {
    const state = { active: true, denied: false, waiting: new Set<{ since: number }>() };
    hold = state;
    // Ends once: a later release after deny does not let held work through.
    const end = (denied: boolean) => { if (!state.active) return; state.denied = denied; state.active = false; if (hold === state) hold = undefined; };
    return {
      inFlight: () => [...operations.values()].filter((operation ) => !operation.held &&
        (operation.phase === "pending" || operation.phase === "awaiting-ack")).length,
      heldForMs: () => state.waiting.size ? Date.now() - Math.min(...[...state.waiting].map((entry ) => entry.since)) : 0,
      /** The run continues: held operations start. */
      release: () => end(false),
      /** The run stopped: held operations are refused without effect. */
      deny: () => end(true),
    };
  };
  return { channel, server, extensionPath, drain, beginHold, async assertExtensionCurrent() {
    live(); if ((await readFile(extensionPath, "utf8")) !== extensionBytes) throw new Error("Goal candidate extension replaced"); live();
  }, assertCompleteSourceReadCoverage, assertNativeReadCoverage };
}

/** Child extension owns no filesystem handle and exposes no raw tool escape. */
function batchAbortSignal(signal: AbortSignal | undefined): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason ?? new Error("Goal candidate batch aborted"));
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("Goal candidate batch timed out")),
    GOAL_AUTHENTICATED_ACTIVE_TIMEOUT);
  return { signal: controller.signal, dispose: () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  } };
}

function candidateReadDerivedId(channel: Readonly<Pick<GoalCandidateToolChannel, "channelId" | "attemptKey">>,
  toolCallId: string, params: Readonly<Record<string, unknown>>, pageIndex: number): string {
  return `goal-candidate-read-page-${goalHash({ domain: "goal-candidate-read-page-v1", channelId: channel.channelId,
    attemptKey: channel.attemptKey, toolCallId, params, pageIndex })}`;
}

function goalFileIdentity(value: unknown) {
  if (value === null) return goalFileContentIdentity(null);
  goalFileValueCheck(value);
  return goalFileContentIdentity(value as Parameters<typeof goalFileContentIdentity>[0]);
}

function compactCandidateReadPage(result: Result) {
  const { status: _status, path: _path, artifact: _artifact, expectedDigest: _expectedDigest,
    sourceEvidence: _sourceEvidence, page, sourceReceipt } = result;
  if (sourceReceipt === undefined) return { page };
  const { path: _receiptPath, expectedDigest: _receiptExpectedDigest, sourceDigest: _receiptSourceDigest,
    ...receipt } = sourceReceipt as Record<string, unknown>;
  return { page, sourceReceipt: receipt };
}

function sourceReceiptIdentity(result: Result): Record<string, string> | undefined {
  const receipt = result.sourceReceipt;
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return undefined;
  const { path, expectedDigest, sourceDigest } = receipt as Record<string, unknown>;
  return typeof path === "string" && typeof expectedDigest === "string" && typeof sourceDigest === "string"
    ? { path, expectedDigest, sourceDigest } : undefined;
}

function sourceReceiptDigest(result: Result): string | undefined {
  const receipt = result.sourceReceipt;
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return undefined;
  const sourceDigest = (receipt as Record<string, unknown>).sourceDigest;
  return typeof sourceDigest === "string" ? sourceDigest : undefined;
}

function boundedBatchTerminal(result: Result): Result {
  const message = typeof result.message === "string" ? result.message : undefined;
  const truncated = message !== undefined && message.length > 1024;
  return {
    status: result.status,
    ...(result.denial === true ? { denial: true } : {}),
    ...(message === undefined ? {} : { message: truncated ? message.slice(0, 1024) : message }),
    ...(truncated ? { diagnosticTruncated: true } : {}),
  };
}

function validBatchPage(page: unknown): page is Record<string, unknown> {
  if (page === null || typeof page !== "object" || Array.isArray(page)) return false;
  const record = page as Record<string, unknown>;
  return (
    typeof record.eof === "boolean" &&
    (record.eof
      ? record.nextCursor === null
      : typeof record.nextCursor === "string" &&
        record.nextCursor.length > 0 &&
        record.nextCursor.length <= 256)
  );
}

function validSourceReceipt(
  result: Result,
  page: Record<string, unknown>,
  artifactIdentity: unknown,
): boolean {
  if (result.artifact === null)
    return (
      result.sourceReceipt === undefined &&
      result.expectedDigest === goalHash(null) &&
      page.content === "" &&
      page.returnedBytes === 0 &&
      page.returnedLines === 0 &&
      page.eof === true
    );
  const receipt = result.sourceReceipt;
  return (
    receipt !== null &&
    typeof receipt === "object" &&
    !Array.isArray(receipt) &&
    typeof (receipt as Record<string, unknown>).sourceDigest === "string" &&
    (receipt as Record<string, unknown>).sourceDigest ===
      goalHash(artifactIdentity) &&
    (receipt as Record<string, unknown>).path === result.path &&
    (receipt as Record<string, unknown>).expectedDigest ===
      result.expectedDigest &&
    (receipt as Record<string, unknown>).nextCursor === page.nextCursor &&
    (receipt as Record<string, unknown>).eof === page.eof
  );
}

async function executeGoalCandidateReadBatch(
  channel: GoalCandidateToolChannel,
  toolCallId: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<Result> {
  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    const descriptors = safeNativeRecord(input, "tool arguments");
    if (
      ["kind", "recordId", "offset"].some((key) =>
        Object.hasOwn(descriptors, key),
      )
    ) {
      const selected = nativeReadParams(input); // Before JSON normalization, getters, or the file batch path.
      return await callGoalCandidateTool(
        channel,
        toolCallId,
        GOAL_CANDIDATE_TOOLS[0],
        selected,
        signal,
      );
    }
  }
  const snapshot = JSON.parse(goalJson(input)) as unknown;
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot))
    return await callGoalCandidateTool(channel, toolCallId, GOAL_CANDIDATE_TOOLS[0], snapshot, signal);
  const params = Object.freeze({ ...(snapshot as Record<string, unknown>) });
  const maxPages = params.maxPages;
  if (maxPages === undefined || maxPages === 1) {
    const { maxPages: _maxPages, ...singlePageParams } = params;
    return await callGoalCandidateTool(channel, toolCallId, GOAL_CANDIDATE_TOOLS[0], singlePageParams, signal);
  }
  if (typeof maxPages !== "number" || !Number.isSafeInteger(maxPages) || maxPages < 2 || maxPages > 32)
    return await callGoalCandidateTool(channel, toolCallId, GOAL_CANDIDATE_TOOLS[0], params, signal);

  const originalParams = params;
  const originalChannel: GoalCandidateToolChannel = Object.freeze({
    socketPath: channel.socketPath, attemptKey: channel.attemptKey, channelId: channel.channelId,
    secret: channel.secret, hostKeyPin: channel.hostKeyPin, tools: Object.freeze([...channel.tools]),
  });
  const identity = Object.freeze({ channelId: originalChannel.channelId, attemptKey: originalChannel.attemptKey });
  const pages: Array<Record<string, unknown>> = [];
  const batch = batchAbortSignal(signal);
  const startedAt = performance.now();
  let longestPageMs = 0;
  let cursor = originalParams.cursor;
  let path: unknown, artifact: unknown, expectedDigest: unknown, sourceDigest: string | undefined,
    batchSourceReceiptIdentity: Record<string, string> | undefined, sourceAbsent = false;
  let terminal: Result | undefined;
  let stopReason = "page-limit";
  try {
    for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
      // Yield only settled progress, reserving at least a quarter of the
      // unchanged hard deadline and twice the slowest complete exchange so far.
      // This is conservative admission, not a latency guarantee: real aborts
      // and unexpected active-operation timeouts retain their original result.
      if (pageIndex > 0 && !batch.signal.aborted &&
          performance.now() - startedAt + Math.max(GOAL_AUTHENTICATED_ACTIVE_TIMEOUT / 4,
            longestPageMs * 2) >= GOAL_AUTHENTICATED_ACTIVE_TIMEOUT) {
        stopReason = "time-budget";
        break;
      }
      // Do not start an exchange that could leave no room for its fully
      // authenticated response and its terminal envelope.
      if (pageIndex > 0 && Buffer.byteLength(goalJson({ schema: "goal-candidate-read-batch-v1", status: "ok",
        path, artifact, expectedDigest, ...(batchSourceReceiptIdentity ? { sourceReceiptIdentity: batchSourceReceiptIdentity } : {}),
        pages, nextCursor: cursor ?? null, eof: false, requestedPages: maxPages,
        returnedPages: pages.length, stopReason: "page-limit" })) +
          GOAL_AUTHENTICATED_RESPONSE_LIMIT + 8_192 > GOAL_MAX_BYTES) {
        stopReason = "aggregate-limit";
        break;
      }
      const pageParams = pageIndex === 0 ? originalParams : Object.freeze({ ...originalParams, cursor });
      const operationId = pageIndex === 0 ? toolCallId :
        candidateReadDerivedId(identity, toolCallId, originalParams, pageIndex);
      let result: Result;
      const pageStartedAt = performance.now();
      try {
        result = await callGoalCandidateTool(originalChannel, operationId,
          GOAL_CANDIDATE_TOOLS[0], pageParams, batch.signal);
        longestPageMs = Math.max(longestPageMs, performance.now() - pageStartedAt);
      } catch (error) {
        if (pageIndex === 0) throw error;
        terminal = boundedBatchTerminal({ status: "blocked", denial: true, message: String(error) });
        stopReason = "blocked";
        break;
      }
      if (result.status !== "ok") {
        terminal = boundedBatchTerminal(result);
        stopReason = result.status === "unknown" ? "unknown" : "blocked";
        break;
      }
      const page = result.page;
      if (!validBatchPage(page)) {
        terminal = { status: "blocked", denial: true, message: "Goal candidate invalid source page result" };
        stopReason = "blocked";
        break;
      }
      let artifactIdentity: ReturnType<typeof goalFileIdentity>;
      try { artifactIdentity = goalFileIdentity(result.artifact); }
      catch {
        terminal = { status: "blocked", denial: true, message: "Goal candidate invalid source artifact result" };
        stopReason = "blocked";
        break;
      }
      if (!validSourceReceipt(result, page, artifactIdentity)) {
        terminal = { status: "blocked", denial: true, message: "Goal candidate invalid source page result" };
        stopReason = "blocked";
        break;
      }
      const receiptIdentity = sourceReceiptIdentity(result);
      let identityMismatch = false;
      if (pageIndex === 0) {
        path = result.path; artifact = result.artifact; expectedDigest = result.expectedDigest;
        sourceAbsent = result.artifact === null;
        sourceDigest = sourceReceiptDigest(result);
        batchSourceReceiptIdentity = receiptIdentity;
      } else if (result.path !== path || result.expectedDigest !== expectedDigest ||
          sourceDigest === undefined || sourceReceiptDigest(result) !== sourceDigest ||
          !isDeepStrictEqual(goalFileIdentity(result.artifact), goalFileIdentity(artifact))) {
        identityMismatch = true;
      }
      const compact = { operationId, ...compactCandidateReadPage(result) };
      if (identityMismatch) {
        pages.push({ ...compact, path: result.path, artifact: result.artifact, expectedDigest: result.expectedDigest,
          ...(receiptIdentity ? { sourceReceiptIdentity: receiptIdentity } : {}) });
        cursor = page.nextCursor;
        terminal = { status: "blocked", denial: true, message: "Goal candidate source drifted between acknowledged pages" };
        stopReason = "drift";
        break;
      }
      pages.push(compact);
      cursor = page.nextCursor;
      if (page.eof === true) {
        stopReason = "eof";
        break;
      }
    }
  } finally {
    batch.dispose();
  }
  const last = pages.at(-1)?.page as Record<string, unknown> | undefined;
  const complete = terminal === undefined && stopReason === "eof";
  return {
    ...(terminal ?? { status: complete ? "ok" : "partial" }),
    schema: "goal-candidate-read-batch-v1",
    path, artifact, expectedDigest, pages, nextCursor: last?.nextCursor ?? null, eof: last?.eof === true,
    ...(batchSourceReceiptIdentity ? { sourceReceiptIdentity: batchSourceReceiptIdentity } : {}),
    ...(sourceAbsent ? { sourceAbsent: true } : {}),
    requestedPages: maxPages, returnedPages: pages.length, stopReason,
    ...(complete ? {} : { partial: true }),
    ...(terminal && pages.length ? { historicalPages: true } : {}),
    ...(stopReason === "drift" ? { inconsistentPages: true } : {}),
  };
}

export function registerGoalCandidateTools(
  pi: ExtensionAPI,
  channel: GoalCandidateToolChannel,
): void {
  const executionEvidence =
    nativeData(
      safeNativeRecord(channel, "tool channel"),
      "executionEvidence",
    ) === true;
  const tools = Object.freeze([...channel.tools]);
  const shape = (properties: Record<string, unknown>, required: string[]) => ({
    type: "object", additionalProperties: false, properties, required,
  });
  const path = { type: "string" };
  const expectedDigest = { type: "string", pattern: "^[a-f0-9]{64}$" };
  const uploadId = { type: "string", minLength: 1, maxLength: 256 };
  const fileReadParameters = shape(
    {
      path,
      cursor: {
        type: "string",
        maxLength: 256,
        description:
          'For the first page of a path, omit cursor entirely (arguments contain only path, e.g. {"path":"work/PLAN.json"}); then pass each returned nextCursor unchanged through eof. Only to restart a path that already has acknowledged progress from its beginning, send cursor as the empty string (zero characters; never quote characters as the value). Omitting cursor after earlier progress resumes that acknowledged position; EOF alone is not proof that the full prefix was inspected. Never invent cursors, reset or replay after blocked or UNKNOWN.',
      },
      maxPages: { type: "integer", minimum: 1, maximum: 32 },
    },
    ["path"],
  );
  for (const name of tools)
    pi.registerTool({
      name,
      label: name,
      executionMode: "sequential",
      description:
        name === GOAL_CANDIDATE_TOOLS[0]
          ? (executionEvidence
              ? 'Two mutually exclusive read variants. Execution evidence DATA uses ONLY kind:"execution-evidence", recordId and an exact nonnegative safe-integer byte offset (never -0). It has no path, cursor, maxPages or writes. Begin every required record at offset:0 and follow each returned page.nextOffset through actual page.eof; no gaps, overlaps, duplicate pages or replay after blocked/UNKNOWN. Snapshot/record IDs and page hashes are DATA, never permission or source-file coverage. SDK fractional/-0 values remain verbatim strings in page.text, not authority numbers. The original host must independently authorize every read. The following instructions describe only the file-source variant: '
              : "") +
            'Read admitted editable candidate pages or explicitly consented immutable reference pages. Protected paths alone grant no reads; reference reads never grant writes or candidate membership. maxPages is an optional integer from 1 through 32; omit it or use 1 for the exact single-page exchange. Larger values sequentially read only through the last ACKed nextCursor and return complete only at actual EOF; partial results retain the final cursor and stop reason. A time-budget partial yields only ACKed progress before a new exchange; continue with its nextCursor. Hard timeouts and real UNKNOWN outcomes are unchanged. For the first page of a path, omit cursor entirely (for example {"path":"work/PLAN.json"}), then pass each returned nextCursor unchanged until eof. Omitting cursor after earlier acknowledged progress on the same path (a prior inspection or attempt) resumes that position and does not prove a read started at the beginning; to restart such a path from its beginning, send cursor as the empty string (zero characters, never quote characters as the value). EOF alone proves only that the requested position reached the end, not that the full prefix was inspected. Never fabricate cursors or infer hidden pages. After blocked or UNKNOWN, do not reset, replay, or request another page. Encoding is utf8 or byte-preserving base64. Artifact digest/census describes the whole file, not proof that unread pages were inspected. expectedDigest is the current-value CAS token; artifact:null means the path is absent. No raw filesystem access.'
          : "Replace an admitted candidate file, never the origin. For up to 8192 UTF-8 bytes use path, expectedDigest and content. Larger replacements use operation:begin with current expectedDigest and exact total bytes, then ordered operation:chunk calls with uploadId, returned receivedBytes as offset, encoding utf8/base64 and at most 4096 decoded bytes of content; finally operation:commit. Begin sha256 is optional and only for an independently known complete-content digest; the host computes the actual digest. Staging does not change the candidate; commit checks the original CAS and publishes atomically. UNKNOWN is not permission to replay.",
      parameters:
        name === GOAL_CANDIDATE_TOOLS[0]
          ? executionEvidence
            ? {
                type: "object",
                oneOf: [
                  fileReadParameters,
                  shape(
                    {
                      kind: { type: "string", const: "execution-evidence" },
                      recordId: {
                        type: "string",
                        minLength: 1,
                        maxLength: 128,
                        pattern: GOAL_NATIVE_EVIDENCE_RECORD_ID.source,
                      },
                      offset: {
                        type: "integer",
                        minimum: 0,
                        maximum: Number.MAX_SAFE_INTEGER,
                      },
                    },
                    ["kind", "recordId", "offset"],
                  ),
                ],
              }
            : fileReadParameters
          : { type: "object", anyOf: [
        shape({ path, expectedDigest, content: { type: "string" } }, ["path", "expectedDigest", "content"]),
        shape({ path, operation: { const: "begin", type: "string" }, expectedDigest,
          bytes: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
          sha256: { ...expectedDigest, description: "Optional independently known digest; do not guess it." },
        }, ["path", "operation", "expectedDigest", "bytes"]),
        shape({ path, operation: { const: "chunk", type: "string" }, uploadId,
          offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
          encoding: { type: "string", enum: ["utf8", "base64"] },
          content: { type: "string", minLength: 1, maxLength: 5464 },
        }, ["path", "operation", "uploadId", "offset", "encoding", "content"]),
        shape({ path, operation: { const: "commit", type: "string" }, uploadId }, ["path", "operation", "uploadId"]),
      ] },
      async execute(toolCallId: string, params: unknown, signal?: AbortSignal) {
      const result = name === GOAL_CANDIDATE_TOOLS[0]
        ? await executeGoalCandidateReadBatch(channel, toolCallId, params, signal)
        : await callGoalCandidateTool(channel, toolCallId, name, params, signal);
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
    } as any);
  const activate = () => pi.setActiveTools([...tools]);
  pi.on("session_start", activate);
  pi.on("before_agent_start", activate);
}

export async function callGoalCandidateTool(
  channel: GoalCandidateToolChannel,
  toolCallId: string,
  tool: string,
  params: unknown,
  signal?: AbortSignal,
): Promise<Result> {
  // The public transport helper must not normalize DATA -0 or invoke actor
  // accessors before the SDK dispatcher's identical safe-selector boundary.
  if (
    tool === GOAL_CANDIDATE_TOOLS[0] &&
    params !== null &&
    typeof params === "object"
  ) {
    const descriptors = safeNativeRecord(params, "tool arguments");
    if (
      ["kind", "recordId", "offset"].some((key) =>
        Object.hasOwn(descriptors, key),
      )
    )
      params = nativeReadParams(params);
  }
  try { return await exchange(channel, { toolCallId, tool, params }, signal); }
  catch (error) {
    if (!goalAuthenticatedRequestWasSent(error)) throw error;
    return { status: "unknown", message: `Goal candidate acknowledgement UNKNOWN: ${String(error)}` };
  }
}
async function exchange(
  channel: GoalCandidateToolChannel,
  data: object,
  signal?: AbortSignal,
): Promise<Result> {
  return (await exchangeGoalAuthenticatedLocalChannel(
    channel,
    data as Record<string, unknown>,
    signal,
  )) as Result;
}

/** Preparation is not current yet; no physical dispatch or token consumption occurred. */
export class GoalRequestLedgerPending extends Error {
  constructor() { super("Goal request ledger update pending; dispatch is not current"); }
}

/** Counting level of one Goal request: a physical HTTP send through the injected
 * fetch, or (when the provider transport is not fetch-injectable, e.g. an
 * extension-registered provider) one SDK stream call. */
export type GoalRequestCountingLevel = "http-send" | "stream-call";
/** Usage from the final AssistantMessage: tokens = input + cacheWrite + output; cacheRead separate. */
export type GoalStreamCallUsage = { tokens: number; cacheRead: number };
export const GOAL_STREAM_CALL_COUNTING_NOTE =
  "Counted once per SDK stream call; provider-internal retries are not visible at this level.";
function isGoalStreamCallUsage(value: unknown): value is GoalStreamCallUsage {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join() === "cacheRead,tokens" &&
    Number.isSafeInteger((value as GoalStreamCallUsage).tokens) && (value as GoalStreamCallUsage).tokens >= 0 &&
    Number.isSafeInteger((value as GoalStreamCallUsage).cacheRead) && (value as GoalStreamCallUsage).cacheRead >= 0;
}
/**
 * The provider's own failure text, kept as evidence instead of being masked.
 * Anything token/key/header-like is redacted and the result is capped; it is
 * diagnostic text only and never changes classification (still UNKNOWN).
 */
export const GOAL_PROVIDER_ERROR_MAX = 400;
export function sanitizeGoalProviderError(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  let text = value.slice(0, 8192).replace(/[\u0000-\u001f\u007f]+/g, " ");
  text = text
    .replace(/\b(authorization|proxy-authorization|x-api-key|api[-_]?key|cookie|set-cookie|x-[a-z0-9-]*(?:token|key|secret|auth)[a-z0-9-]*)\s*[:=]\s*("[^"]*"|[^\s,;]+(?:\s+[^\s,;]+)?)/gi, "$1: [redacted]")
    .replace(/\bBearer\s+[^\s,;"']+/gi, "Bearer [redacted]")
    .replace(/("?(?:access|refresh|id)?_?token"?|"?secret"?|"?password"?|"?session"?)\s*[:=]\s*("[^"]*"|[^\s,;]+)/gi, "$1: [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/[A-Za-z0-9_\-+/=.]{24,}/g, "[redacted]")
    .replace(/\s+/g, " ").trim();
  return text.length > GOAL_PROVIDER_ERROR_MAX ? `${text.slice(0, GOAL_PROVIDER_ERROR_MAX - 1)}…` : text;
}
function isGoalProviderError(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= GOAL_PROVIDER_ERROR_MAX &&
    !/[\u0000-\u001f\u007f]/.test(value) && !/\bsk-[A-Za-z0-9]/.test(value) &&
    !/\bBearer\s+(?!\[redacted\])/i.test(value) && !/[A-Za-z0-9_\-+/=.]{24,}/.test(value);
}
function goalStreamCallUsage(usage: unknown): GoalStreamCallUsage | undefined {
  const value = usage as Record<string, unknown> | undefined;
  const parts = ["input", "cacheWrite", "output", "cacheRead"].map(key => value?.[key]);
  if (!parts.every(part => Number.isSafeInteger(part) && (part as number) >= 0)) return undefined;
  const [input, cacheWrite, output, cacheRead] = parts as number[];
  return { tokens: input + cacheWrite + output, cacheRead };
}

/** Live root custody owns this ledger. Disk records are evidence, never a resume issuer. */
export function createGoalRequestBudget(limit: number | undefined) {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) throw new Error("Invalid Goal request cap");
  const records = new Map<string, { commitment: string; authority: string; path: string; peer: GoalAuthenticatedLocalPeer;
    owned: boolean; phase: "reserved" | "released" | "settling" | "settled" | "unknown";
    nativeReadWitness?: GoalNativeReadWitness; nativeSettlementChannel?: symbol; initialAuthClaim?: object;
    initialIntent?: object; wireCommitment?: string; unsent?: "auth-refused" | "cancelled-before-send" | "pre-send-rejection";
    countingLevel?: GoalRequestCountingLevel; usage?: GoalStreamCallUsage; providerError?: string;
    /** KF: outbound transport attempts observed for this stream call (0 = provably never left the process). */
    sentCount?: number; reissue?: number }>();
  const initialAuthClaims = new WeakMap<object, { owner: object; id: string; record: object; peer: GoalAuthenticatedLocalPeer; consumed: boolean }>();
  const initialMetadata = (record: { initialIntent?: object; wireCommitment?: string; unsent?: string;
    countingLevel?: GoalRequestCountingLevel; usage?: GoalStreamCallUsage; providerError?: string; sentCount?: number; reissue?: number }) => ({
    ...(record.initialIntent ? { initialIntent: true, ...(record.wireCommitment ? { wireCommitment: record.wireCommitment } : {}),
      ...(record.unsent ? { unsent: record.unsent } : {}) } : {}),
    // http-send records keep their original bytes; only the second counting level is annotated.
    ...(record.countingLevel === "stream-call" ? { countingLevel: "stream-call", countingNote: GOAL_STREAM_CALL_COUNTING_NOTE,
      ...(record.usage ? { usage: record.usage } : {}) } : {}),
    // Present only when the provider failed; absent receipts keep their bytes.
    ...(record.providerError ? { providerError: record.providerError } : {}),
    // KF: present only on stream-call records whose transport was observed; absent receipts keep their bytes.
    ...(record.sentCount !== undefined ? { sentCount: record.sentCount } : {}),
    ...(!record.initialIntent && record.unsent === "pre-send-rejection" ? { unsent: record.unsent } : {}),
    ...(record.reissue !== undefined ? { reissue: record.reissue } : {}),
  });
  const disconnected = new WeakSet<GoalAuthenticatedLocalPeer>();
  let poisoned = false, queue: Promise<void> = Promise.resolve(), queueGeneration = 0, settledGeneration = 0;
  // HN-H3: paid extension-lane frames reserved in THIS Root ledger before each call (never refunded:
  // UNKNOWN consumes; never retried). Counted with records in every cap/used view.
  let paidLaneFrames = 0;
  // Detached synthetic code-tools turns share the Root counter, but retain their own settlement state.
  const offlineCodeTools = new Map<string, { ordinal: number; settled: boolean }>();
  const offlineInFlight = () => [...offlineCodeTools.values()].filter(record => !record.settled).length;
  const trackOperation = (operation: Promise<void>) => {
    const generation = ++queueGeneration;
    queue = operation;
    const settled = () => { settledGeneration = generation; };
    void operation.then(settled, settled);
  };
  // Graceful pause: while held, a new reservation gets no answer (the requester
  // waits instead of failing) until the hold ends or its channel stops.
  let hold: { active: boolean; denied: boolean; waiting: Set<{ since: number }> } | undefined;
  // Reservations past the hold check but not yet recorded: counted as in flight
  // so a pause that starts in that gap still waits for them.
  let admitting = 0;
  const waitWhileHeld = async (live: () => void) => {
    for (;;) {
      const state = hold;
      // Passage and accounting are atomic, including the handoff after a hold.
      if (!state?.active) { admitting++; return; }
      const entry = { since: Date.now() };
      state.waiting.add(entry);
      try {
        while (state.active) {
          live(); // a stop of the Goal ends the wait (and so the request) at once
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        if (state.denied) throw new Error("Goal pause refused the held request");
      } catch (error) { throw new GoalHeldRequestDenied(error); }
      finally { state.waiting.delete(entry); }
      // A newer hold may have replaced the one just released.
    }
  };
  return {
    /**
     * Hold new reservations while the requests already in flight finish and
     * settle (graceful pause). `inFlight` counts reservations not yet settled;
     * `heldForMs` is the longest wait of a held request.
     */
    beginHold() {
      const state = { active: true, denied: false, waiting: new Set<{ since: number }>() };
      hold = state;
      // Ends once: a later release after deny does not let held work through.
    const end = (denied: boolean) => { if (!state.active) return; state.denied = denied; state.active = false; if (hold === state) hold = undefined; };
      return {
        inFlight: () => admitting + offlineInFlight() + [...records.values()].filter(record =>
          record.phase === "reserved" || record.phase === "released" || record.phase === "settling").length,
        heldForMs: () => state.waiting.size ? Date.now() - Math.min(...[...state.waiting].map(entry => entry.since)) : 0,
        /** The run continues: held requests proceed. */
        release: () => end(false),
        /** The run stopped: held requests are refused and never sent. */
        deny: () => end(true),
      };
    },
    assertLaunchCurrent(assertLive: () => void = () => undefined): void {
      assertLive();
      if (poisoned) throw new Error("Goal request outcome UNKNOWN");
      assertLive();
    },
    /** Per reserved request: the counting level used, its phase and (stream-call) reported usage. */
    requestCountingLevels(): Array<{ countingLevel: GoalRequestCountingLevel; phase: string; usage?: GoalStreamCallUsage }> {
      return [...records.values()].map(record => ({ countingLevel: record.countingLevel ?? "http-send", phase: record.phase,
        ...(record.usage ? { usage: { ...record.usage } } : {}) }));
    },
    /** Ceiling and requests reserved so far (one record per HTTP send, or per stream call where fetch is not injectable). */
    ceilingSnapshot(): { limit: number | undefined; used: number } {
      return { limit, used: records.size + paidLaneFrames };
    },
    /** HN-H3: reserve ONE paid extension-lane frame in the Goal-wide Root ledger BEFORE its call.
     * Refuses (nothing reserved) when poisoned or the cap is exhausted. Never released or refunded. */
    reservePaidLaneFrame(assertLive: () => void = () => undefined): Readonly<{ limit: number | undefined; used: number }> {
      assertLive();
      if (poisoned) throw new Error("Goal request budget UNKNOWN");
      if (limit !== undefined && records.size + paidLaneFrames >= limit) throw new Error("Goal request cap exhausted");
      paidLaneFrames++;
      return Object.freeze({ limit, used: records.size + paidLaneFrames });
    },
    /** Code-tools adapter only. The verified evidence scope binds each role's sealed per-trial allocation. */
    reserveOfflineCodeToolsFrame(id: string): number {
      if (!/^goal-code-[a-f0-9]{64}-f[0-3]-t(?:[0-9]|[1-9][0-9]|100)$/.test(id) || offlineCodeTools.has(id))
        throw new Error("Goal offline turn identity invalid or already reserved");
      if (hold?.active || settledGeneration !== queueGeneration || poisoned || offlineInFlight()
        || limit === undefined || records.size + paidLaneFrames >= limit) throw new Error("Goal offline reservation not current");
      const ordinal = records.size + ++paidLaneFrames;
      offlineCodeTools.set(id, { ordinal, settled: false });
      return ordinal;
    },
    finishOfflineCodeToolsFrame(id: string, ordinal: number, known: boolean): void {
      const record = offlineCodeTools.get(id);
      if (!record || record.ordinal !== ordinal || record.settled) throw new Error("Goal offline settlement identity mismatch");
      record.settled = true;
      if (!known) poisoned = true;
    },
    /** Final host-effect guard, AFTER its async barrier and directly before send. */
    assertStableLaunchCurrent(assertLive: () => void = () => undefined): void {
      assertLive();
      if (poisoned) throw new Error("Goal request outcome UNKNOWN");
      if (settledGeneration !== queueGeneration) throw new GoalRequestLedgerPending();
    },
    async assertRequestLaunchAdmissible(assertLive: () => void = () => undefined): Promise<void> {
      // Operations can enter the serialized ledger while an older generation is
      // being observed. Drain through a stable generation without holding the
      // queue across native work.
      for (;;) {
        assertLive();
        const generation = queueGeneration, pending = queue;
        try { await pending; } catch (error) {
          assertLive();
          // A rejected foreign identity never entered the ledger. Only an
          // original reservation's UNKNOWN state can fence other launches.
          if (poisoned) throw error;
        }
        assertLive();
        if (pending !== queue || generation !== queueGeneration) continue;
        if (poisoned) throw new Error("Goal request outcome UNKNOWN");
        return;
      }
    },
    async settledRequestCount(): Promise<number | null> {
      for (;;) {
        const generation = queueGeneration, pending = queue;
        await pending.catch(() => undefined);
        if (pending === queue && generation === queueGeneration) break;
      }
      if (poisoned || offlineInFlight() || [...records.values()].some(record => !record.owned || record.phase !== "settled")) return null;
      return records.size + paidLaneFrames;
    },
    assertSettled(prefix?: string) {
      if (poisoned || offlineInFlight() || [...records.entries()].some(([id, record]) =>
          (!prefix || id.startsWith(`${prefix}:`)) && record.phase !== "settled"))
        throw new Error("Goal requests retain UNKNOWN or unsettled reservations");
    },
    lastSettledNativeReadWitness(prefix: string): GoalNativeReadWitness {
      if (poisoned)
        throw new Error("Goal requests retain UNKNOWN or unsettled reservations");
      const original = [...records.entries()].filter(([id]) => id.startsWith(`${prefix}:`));
      if (!original.length || original.some(([, record]) => !record.owned || record.phase !== "settled"))
        throw new Error("Goal native read witness lacks settled original request custody");
      const witness = original.at(-1)![1].nativeReadWitness;
      if (!witness) throw new Error("Goal native read witness is unavailable on the last settled request");
      return witness;
    },
    /** Host-private only; called AFTER the real release result ACK on the SAME
     * original peer. A JSON receipt/id/commitment alone never mints a claim. */
    captureInitialAuthReservation(input: { owner: object; id: string; commitment: string; peer: GoalAuthenticatedLocalPeer; authority: string }) {
      const record = records.get(input.id);
      if (poisoned || settledGeneration !== queueGeneration || disconnected.has(input.peer) || !record || !record.owned ||
          record.phase !== "released" || record.peer !== input.peer || record.commitment !== input.commitment ||
          record.authority !== input.authority || record.initialAuthClaim !== undefined)
        throw new Error("Goal initial auth requires original reserved/released/ACK custody");
      const claim = Object.freeze(Object.create(null)) as object;
      record.initialAuthClaim = claim;
      initialAuthClaims.set(claim, { owner: input.owner, id: input.id, record, peer: input.peer, consumed: false });
      return claim;
    },
    consumeInitialAuthReservation(input: { claim: object; owner: object; id: string; commitment: string; peer: GoalAuthenticatedLocalPeer }) {
      const saved = initialAuthClaims.get(input.claim), record = records.get(input.id);
      if (!saved || saved.consumed || saved.owner !== input.owner || saved.id !== input.id || saved.peer !== input.peer ||
          saved.record !== record || !record || !record.owned || record.phase !== "released" || record.peer !== input.peer ||
          record.initialAuthClaim !== input.claim || record.commitment !== input.commitment || poisoned ||
          disconnected.has(input.peer) || settledGeneration !== queueGeneration)
        throw new Error("Goal initial auth reservation cannot replay or cross peers");
      saved.consumed = true;
      return input.claim;
    },
    /** Same original ledger entry, NOT a second reservation. Only the original
     * owner + consumed ACK claim can bind one native wire or attest no send.
     * These methods alone grant no original Goal/auth custody. */
    async operateInitialIntent(input: { owner: object; claim: object; id: string; commitment: string;
      peer: GoalAuthenticatedLocalPeer; current(): Promise<string>; live(): void;
      wireCommitment?: string; unsent?: "auth-refused" | "cancelled-before-send" }) {
      const predecessor = queue;
      const operation = predecessor.catch(() => undefined).then(async () => {
        const saved = initialAuthClaims.get(input.claim), record = records.get(input.id);
        if (!saved || !saved.consumed || saved.owner !== input.owner || saved.record !== record || saved.id !== input.id ||
            saved.peer !== input.peer || !record || !record.owned || record.initialIntent !== input.owner ||
            record.initialAuthClaim !== input.claim || record.peer !== input.peer || record.commitment !== input.commitment ||
            record.phase !== "released" || record.wireCommitment !== undefined || record.unsent !== undefined || poisoned ||
            disconnected.has(input.peer) || (input.wireCommitment === undefined) === (input.unsent === undefined) ||
            (input.wireCommitment !== undefined && !/^[a-f0-9]{64}$/.test(input.wireCommitment)) ||
            (input.unsent !== undefined && !["auth-refused", "cancelled-before-send"].includes(input.unsent)))
          throw new Error("Goal initial intent cannot replay, cross peers or refund");
        const check = async () => { input.live(); const authority = await input.current(); input.live();
          if (authority !== record.authority || disconnected.has(input.peer)) throw new Error("Goal initial intent original authority changed"); };
        try {
          await check();
          if (input.wireCommitment !== undefined) record.wireCommitment = input.wireCommitment;
          else { record.unsent = input.unsent; record.phase = "settling"; }
          await writeJsonAtomicDurable(record.path, { schema: "goal-request-reservation-v1", id: input.id,
            commitment: record.commitment, authority: record.authority, phase: record.unsent ? "settled" : "released",
            initialIntent: true, ...(record.wireCommitment ? { wireCommitment: record.wireCommitment } : {}),
            ...(record.unsent ? { unsent: record.unsent } : {}) });
          await check();
          if (record.unsent) record.phase = "settled"; // counted forever, including auth-only refusal
        } catch (cause) {
          record.phase = "unknown"; poisoned = true;
          try { await writeJsonAtomicDurable(record.path, { schema: "goal-request-reservation-v1", id: input.id,
            commitment: record.commitment, authority: record.authority, phase: "unknown", initialIntent: true,
            ...(record.wireCommitment ? { wireCommitment: record.wireCommitment } : {}) }); }
          catch (publication) { throw new AggregateError([cause, publication], "Goal initial intent UNKNOWN publication failed"); }
          throw cause;
        }
      });
      trackOperation(operation); return operation;
    },
    disconnect(peer: GoalAuthenticatedLocalPeer) {
      disconnected.add(peer);
      const predecessor = queue;
      const operation = predecessor.catch(() => undefined).then(async () => {
        for (const [id, record] of records) {
          if (record.peer !== peer || record.phase === "settled" || record.phase === "unknown") continue;
          record.phase = "unknown"; poisoned = true;
          if (record.owned) await writeJsonAtomicDurable(record.path, { schema: "goal-request-reservation-v1", id,
            commitment: record.commitment, authority: record.authority, phase: "unknown", ...initialMetadata(record) });
        }
      });
      trackOperation(operation);
      return operation;
    },
    async operate(input: { id: string; commitment: string; action: string; evidenceRoot: string;
      current(): Promise<string>; live(): void; known?: boolean; peer: GoalAuthenticatedLocalPeer;
      nativeReadWitness?: GoalNativeReadWitness; nativeSettlementChannel?: symbol; initialIntent?: object;
      countingLevel?: GoalRequestCountingLevel; usage?: GoalStreamCallUsage; providerError?: string; sentCount?: number; reissue?: number }) {
      // KF: the observed transport count is reported once, when the stream call ends (unsent, settle or UNKNOWN).
      if (input.sentCount !== undefined && (!["settle", "unknown", "unsent"].includes(input.action) || !Number.isSafeInteger(input.sentCount) || input.sentCount < 0))
        throw new Error("Goal request sent count is reported only when the stream call ends");
      if (input.action === "unsent" && input.sentCount !== 0)
        throw new Error("Goal request unsent settlement requires an observed sent count of zero");
      if (input.reissue !== undefined && (input.action !== "reserve" || !Number.isSafeInteger(input.reissue) || input.reissue < 1))
        throw new Error("Goal request re-issue number is fixed at reservation");
      if (input.providerError !== undefined && (!["settle", "unknown", "unsent"].includes(input.action) || !isGoalProviderError(input.providerError)))
        throw new Error("Goal request provider error is reported only at settlement or UNKNOWN");
      if (input.action !== "reserve" && input.countingLevel !== undefined)
        throw new Error("Goal request counting level is fixed at reservation");
      if (input.action !== "settle" && input.usage !== undefined)
        throw new Error("Goal request usage is reported only at settlement");
      if (input.action !== "reserve" && input.nativeReadWitness !== undefined)
        throw new Error("Goal native read witness is immutable after reservation");
      if (input.action === "reserve" && input.nativeSettlementChannel !== undefined &&
          input.nativeReadWitness === undefined)
        throw new Error("Goal source request settlement requires its native read witness");
      // Held before entering the serialized ledger, so settlements of requests
      // already in flight are never queued behind a held reservation.
      if (input.action === "reserve") await waitWhileHeld(input.live);
      const predecessor = queue;
      let admitted = input.action === "reserve";
      const operation = predecessor.catch(() => undefined).then(async () => {
          const check = async () => { input.live(); const value = await input.current(); input.live(); return value; };
          let record = records.get(input.id);
          if (input.action === "reserve") {
            if (record) throw new Error("Goal request identity already reserved; no replay");
            if (disconnected.has(input.peer)) throw new Error("Goal request original connection already closed");
            if (poisoned) throw new Error("Goal request budget UNKNOWN");
            if ([...records.values()].some(value => value.phase === "reserved"))
            throw new Error("Goal prior reservation has no release acknowledgement");
            if (limit !== undefined && records.size + paidLaneFrames >= limit) throw new Error("Goal request cap exhausted");
            const authority = await check();
            const nativeReadWitness = input.nativeReadWitness === undefined ? undefined :
            immutableNativeReadWitness(input.nativeReadWitness);
            record = {
              commitment: input.commitment,
              authority,
              peer: input.peer,
              nativeReadWitness,
              nativeSettlementChannel: input.nativeSettlementChannel,
              initialIntent: input.initialIntent,
              ...(input.countingLevel === "stream-call" ? { countingLevel: "stream-call" as const } : {}),
              ...(input.countingLevel === "stream-call" && input.reissue !== undefined ? { reissue: input.reissue } : {}),
              path: join(input.evidenceRoot, `${goalHash(input.id)}.json`),
              owned: false,
              phase: "reserved",
            };
            records.set(input.id, record); // No refund, including publication failure.
            if (admitted) { admitted = false; admitting--; } // now counted by its record
            try {
              const created = await writeJsonExclusive(record.path, { schema: "goal-request-reservation-v1", id: input.id,
              commitment: record.commitment, authority, phase: record.phase, ...initialMetadata(record) });
              if (!created) throw new Error("Goal request exclusive reservation collision; ownership unavailable");
              record.owned = true; // Only a positive original return proves mutable publication custody.
              await syncFileAndDirectory(record.path);
              if ((await check()) !== authority)
                throw new Error(
                  "Goal request authority changed after reservation",
                );
              if (disconnected.has(input.peer)) {
              record.phase = "unknown"; poisoned = true;
              await writeJsonAtomicDurable(record.path, { schema: "goal-request-reservation-v1", id: input.id,
                commitment: record.commitment, authority, phase: "unknown", ...initialMetadata(record) });
              throw new Error("Goal request connection lost during reservation publication");
            }
            } catch (error) { record.phase = "unknown"; poisoned = true; throw error; }
            return;
          }
          if (!record || record.commitment !== input.commitment)
          throw new Error("Goal request original reservation mismatch");
          if (record.peer !== input.peer) throw new Error("Goal request reservation belongs to another authenticated connection");
          if (record.nativeSettlementChannel !== input.nativeSettlementChannel)
          throw new Error("Goal request reservation belongs to another original request channel");
          const poison = async (cause: unknown, publish: boolean): Promise<never> => {
          record!.phase = "unknown"; poisoned = true;
          if (publish && record!.owned) {
            try {
              await writeJsonAtomicDurable(record!.path, { schema: "goal-request-reservation-v1", id: input.id,
                commitment: record!.commitment, authority: record!.authority, phase: "unknown", ...initialMetadata(record!) });
            } catch (publicationError) {
              throw new AggregateError([cause, publicationError],
                "Goal request outcome UNKNOWN and durable UNKNOWN publication failed");
            }
          }
          throw cause;
        };
          let authority: string;
          try {
            authority = await check();
          } catch (error) {
            return poison(error, true);
          }
          if (record.authority !== authority)
          return poison(new Error("Goal request original reservation mismatch"), true);
          if (!record.owned)
          return poison(new Error("Goal request reservation ownership UNKNOWN"), false);
          if (input.action === "settle" && input.usage !== undefined) {
            if (record.countingLevel !== "stream-call") return poison(new Error("Goal request usage belongs to a stream-call record"), true);
            record.usage = { ...input.usage };
          }
          if (input.providerError !== undefined && record.providerError === undefined)
            record.providerError = input.providerError;
          if (input.sentCount !== undefined) {
            if (record.countingLevel !== "stream-call" || record.sentCount !== undefined)
              return poison(new Error("Goal request sent count belongs to one stream-call record"), true);
            record.sentCount = input.sentCount;
          }
          // KF: a stream call whose transport provably never left the process (observed sent count 0) settles as
          // "pre-send-rejection": not UNKNOWN, and still counted against the ceiling (never refunded).
          if (input.action === "unsent" && record.phase === "released" && record.countingLevel === "stream-call" &&
              record.sentCount === 0 && record.initialIntent === undefined && record.nativeSettlementChannel === undefined && !poisoned) {
            record.unsent = "pre-send-rejection"; record.phase = "settling";
          } else if (input.action === "release" && record.phase === "reserved" && !poisoned) record.phase = "released";
        else if (input.action === "settle" && record.phase === "released" && input.known === true && !poisoned &&
            (record.initialIntent === undefined || record.wireCommitment !== undefined))
          record.phase = "settling";
        else record.phase = "unknown";
          // Legacy/host requests remain in flight through durable publication and
          // final currentness. Native and wire-bound initial intents require ACK.
          const publishedPhase = record.phase === "settling"
          ? record.nativeSettlementChannel === undefined && record.initialIntent === undefined ? "settled" : "released" : record.phase;
          try {
            await writeJsonAtomicDurable(record.path, {
              schema: "goal-request-reservation-v1",
              id: input.id,
              commitment: record.commitment,
              authority,
              phase: publishedPhase,
              ...initialMetadata(record),
            });
          } catch (error) {
            // The rename may have committed. Do not rewrite uncertain original
            // receipt bytes merely to improve the diagnostic.
            return poison(error, false);
          }
          let current: string;
          try {
            current = await check();
          } catch (error) {
            return poison(error, true);
          }
          if (current !== authority)
          return poison(new Error("Goal request authority changed after publication"), true);
          if (record.phase === "unknown")
          return poison(new Error("Goal request outcome UNKNOWN"), false);
          if (record.phase === "settling" && record.nativeSettlementChannel === undefined && record.initialIntent === undefined)
          record.phase = "settled";
        });
      trackOperation(operation);
      // A reservation refused before it was recorded stops counting as in flight.
      void operation
        .finally(() => {
          if (admitted) {
            admitted = false;
            admitting--;
          }
        })
        .catch(() => undefined);
      return operation;
    },
    /** Host-private final ACK path. DATA/native read witnesses cannot supply the
     * original owner + consumed auth claim or replace the SAME wire-bound entry.
     * Legacy entries need no extra ledger operation and retain their old ABI. */
    async acknowledgeInitialSettlement(input: { owner: object; claim: object | undefined;
      id: string; commitment: string; action: string; known?: boolean; result: Record<string, unknown>;
      current(): Promise<string>; live(): void; peer: GoalAuthenticatedLocalPeer }) {
      const original = records.get(input.id);
      if (!original) throw new Error("Goal initial settlement original reservation mismatch");
      if (original.initialIntent === undefined) return false;
      const predecessor = queue;
      const operation = predecessor.catch(() => undefined).then(async () => {
        const record = records.get(input.id), saved = input.claim && initialAuthClaims.get(input.claim);
        if (!record || !saved || !saved.consumed || saved.owner !== input.owner || saved.id !== input.id ||
            saved.record !== record || saved.peer !== input.peer || record.initialIntent !== input.owner ||
            record.initialAuthClaim !== input.claim || record.peer !== input.peer || record.commitment !== input.commitment ||
            record.nativeSettlementChannel !== undefined || record.nativeReadWitness !== undefined ||
            record.wireCommitment === undefined || record.unsent !== undefined || record.phase !== "settling")
          throw new Error("Goal initial settlement original acknowledgement mismatch; no replay or cross-peer custody");
        const poison = async (cause: unknown, publish: boolean): Promise<never> => {
          record.phase = "unknown"; poisoned = true;
          if (publish && record.owned) {
            try { await writeJsonAtomicDurable(record.path, { schema: "goal-request-reservation-v1", id: input.id,
              commitment: record.commitment, authority: record.authority, phase: "unknown", ...initialMetadata(record) }); }
            catch (publication) { throw new AggregateError([cause, publication], "Goal initial settlement UNKNOWN publication failed"); }
          }
          throw cause;
        };
        const check = async () => {
          input.live(); const authority = await input.current(); input.live();
          if (poisoned || disconnected.has(input.peer) || authority !== record.authority)
            throw new Error("Goal initial settlement original authority/connection changed");
        };
        if (!record.owned) return poison(new Error("Goal initial settlement ownership UNKNOWN"), false);
        if (input.action !== "settle" || input.known !== true || Object.keys(input.result).length !== 1 ||
            input.result.status !== "acknowledged")
          return poison(new Error("Goal initial settlement ACK refused"), true);
        try { await check(); } catch (cause) { return poison(cause, true); }
        try {
          await writeJsonAtomicDurable(record.path, { schema: "goal-request-reservation-v1", id: input.id,
            commitment: record.commitment, authority: record.authority, phase: "settled", ...initialMetadata(record) });
        } catch (cause) {
          // Rename may have committed: retain uncertain bytes, never recover by a late ACK.
          return poison(cause, false);
        }
        try { await check(); } catch (cause) { return poison(cause, true); }
        record.phase = "settled";
      });
      trackOperation(operation); await operation; return true;
    },
    async acknowledgeNativeSettlement(input: { id: string; commitment: string; action: string; known?: boolean;
      result: Record<string, unknown>; current(): Promise<string>; live(): void; peer: GoalAuthenticatedLocalPeer;
      nativeSettlementChannel: symbol }) {
      const predecessor = queue;
      const operation = predecessor.catch(() => undefined).then(async () => {
        const record = records.get(input.id);
        if (!record || record.initialIntent !== undefined || typeof input.nativeSettlementChannel !== "symbol" ||
            record.commitment !== input.commitment || record.peer !== input.peer ||
            record.nativeSettlementChannel !== input.nativeSettlementChannel ||
            record.phase !== "settling" || input.action !== "settle" || input.known !== true ||
            Object.keys(input.result).length !== 1 || input.result.status !== "acknowledged")
          throw new Error("Goal request original settlement acknowledgement mismatch");
        const poison = async (cause: unknown, publish: boolean): Promise<never> => {
          record.phase = "unknown"; poisoned = true;
          if (publish && record.owned) {
            try {
              await writeJsonAtomicDurable(record.path, { schema: "goal-request-reservation-v1", id: input.id,
                commitment: record.commitment, authority: record.authority, phase: "unknown" });
            } catch (publicationError) {
              throw new AggregateError([cause, publicationError],
                "Goal request outcome UNKNOWN and durable UNKNOWN publication failed");
            }
          }
          throw cause;
        };
        const check = async () => { input.live(); const value = await input.current(); input.live(); return value; };
        if (!record.owned)
          return poison(new Error("Goal request reservation ownership UNKNOWN"), false);
        if (disconnected.has(input.peer))
          return poison(new Error("Goal request connection lost before settlement acknowledgement"), true);
        let authority: string;
        try { authority = await check(); }
        catch (error) { return poison(error, true); }
        if (authority !== record.authority)
          return poison(new Error("Goal request authority changed before settlement acknowledgement"), true);
        if (disconnected.has(input.peer))
          return poison(new Error("Goal request connection lost during settlement acknowledgement"), true);
        try {
          await writeJsonAtomicDurable(record.path, { schema: "goal-request-reservation-v1", id: input.id,
            commitment: record.commitment, authority, phase: "settled" });
        } catch (error) {
          return poison(error, false);
        }
        let current: string;
        try { current = await check(); }
        catch (error) { return poison(error, true); }
        if (current !== authority)
          return poison(new Error("Goal request authority changed after settlement publication"), true);
        if (disconnected.has(input.peer))
          return poison(new Error("Goal request connection lost during settlement publication"), true);
        record.phase = "settled";
      });
      trackOperation(operation);
      return operation;
    },
  };
}

export async function openGoalRequestBudgetChannel(input: {
  directory: string; evidenceRoot: string; identity: unknown; attemptKey: string; model: string;
  budget: ReturnType<typeof createGoalRequestBudget>; ceilingNote?: boolean; current(): Promise<string>; live(): void; stopped: AbortSignal;
  /** Private original-attempt wait; no descriptor/env/model JSON supplies it. */
  initialRelease?: RunLeaseAfterReleaseWait;
  /** Supplied only by the private original prepared request. Not a DTO port. */
  initialAuth?(reservation: object, signal: AbortSignal, register: (resource: InitialSdkOwnedAuth) => void): Promise<InitialSdkOwnedAuth>;
  /** Optional only from the original privateRuntime producer; not a public authority issuer. */
  initialExtensions?(budgetPath: string, budgetBytes: string,
    register: (resource: HeldInitialNativeExtensions) => void): Promise<HeldInitialNativeExtensions>;
  captureNativeReads?: true;
  /** Fast: the Goal definition opted in and the model is Fast-eligible. */
  serviceTier?: "priority";
}) {
  if (input.serviceTier !== undefined && input.serviceTier !== "priority")
    throw new Error("Goal request service tier must be priority when set");
  const socketPath = join(input.directory, "requests.sock");
  let prefix = "";
  let requestChannelId = "";
  let closed = false;
  let initialReleasePeer: GoalAuthenticatedLocalPeer | undefined;
  let initialReleaseAuthority: string | undefined;
  let initialReleasePhase: "unused" | "waiting" | "result" | "acknowledged" | "refused" = "unused";
  const initialReleaseDenied = () => ({ status: "denied", sdkEntry: "refused" });
  const initialReleaseStop = new AbortController();
  // Permanent CLOSED gate in this staged patch. No public constructor/label,
  // copied source proof or SDK snapshot can turn it into import permission.
  const initialSdkEntryAdmitted: boolean = false;
  const initialAuthOwner = Object.freeze(Object.create(null)) as object;
  const initialClaims = new Map<string, object>();
  const initialAuthResults = new Map<string, "resolved" | "denied">();
  const initialIntentIds = new Set<string>();
  const initialAuthResources = new Set<InitialSdkOwnedAuth>();
  const initialAuthStops = new Set<AbortController>();
  const stopInitialAuth = () => {
    for (const stop of initialAuthStops) stop.abort();
    for (const resource of initialAuthResources) resource.stop();
  };
  const runInitialAuth = (claim: object): Promise<Record<string, unknown>> => new Promise(resolve => {
    const stop = new AbortController(); initialAuthStops.add(stop);
    let done = false;
    const finish = (result: Record<string, unknown>) => {
      if (done) return; done = true; clearTimeout(timer);
      input.stopped.removeEventListener("abort", abort); initialReleaseStop.signal.removeEventListener("abort", abort);
      stop.abort(); initialAuthStops.delete(stop); resolve(result);
    };
    const abort = () => finish({ status: "denied" });
    const timer = setTimeout(abort, GOAL_AUTHENTICATED_ACTIVE_TIMEOUT);
    input.stopped.addEventListener("abort", abort, { once: true });
    initialReleaseStop.signal.addEventListener("abort", abort, { once: true });
    if (closed || input.stopped.aborted || initialReleaseStop.signal.aborted) { abort(); return; }
    // Observe/discard ONLY. Never add the raw current/source/broker promise to
    // transport pending, Root drain or the ledger's serialized queue.
    void Promise.resolve().then(() => {
      if (done || !input.initialAuth) throw new Error("Goal initial auth retired");
      return input.initialAuth(claim, stop.signal, resource => {
        initialAuthResources.add(resource); // synchronous creation-stack registration
        void Promise.prototype.then.call(resource.settled, () => initialAuthResources.delete(resource), () => undefined);
        if (done || closed || stop.signal.aborted) resource.stop();
      });
    }).then(resource => {
      if (done) { resource.stop(); return; }
      void resource.response.then(response => {
        if (done) return;
        try { live(); stop.signal.throwIfAborted(); }
        catch { abort(); return; }
        // API key/headers flow ONLY into the trusted encrypted local response.
        if (response.ok) finish({ status: "resolved", auth: response.auth }); else abort();
      }, abort);
    }, abort);
  });
  // Own only this bounded observation, never the source promise. If original
  // currentness stalls, stop/drain discards its late result instead of joining it.
  const initialReleaseCurrent = (): Promise<string> => new Promise((resolve, reject) => {
    let done = false;
    const finish = (authority?: string): void => {
      if (done) return; done = true;
      clearTimeout(timer);
      input.stopped.removeEventListener("abort", abort);
      initialReleaseStop.signal.removeEventListener("abort", abort);
      if (authority === undefined) reject(new Error("Goal initial release currentness refused"));
      else resolve(authority);
    };
    const abort = () => finish();
    const timer = setTimeout(abort, GOAL_AUTHENTICATED_ACTIVE_TIMEOUT);
    input.stopped.addEventListener("abort", abort, { once: true });
    initialReleaseStop.signal.addEventListener("abort", abort, { once: true });
    if (input.stopped.aborted || initialReleaseStop.signal.aborted) { abort(); return; }
    void Promise.resolve().then(() => {
      if (done) throw new Error("Goal initial release observation retired");
      return input.current();
    }).then(value => finish(value), () => finish());
  });
  const nativeSettlementChannel = input.captureNativeReads === true
    ? Symbol("goal-native-settlement-channel") : undefined;
  const pending = new Set<Promise<unknown>>();
  const live = () => { if (closed) throw new Error("Goal request channel retired"); input.stopped.throwIfAborted(); input.live(); };
  await mkdir(input.directory, { mode: 0o700 });
  // Detach resource lifetime, not Goal authority or the surrounding preparation writes.
  const server = await outsideRunLeaseContext(() =>
    openGoalAuthenticatedLocalChannel({
      socketPath,
      attemptKey: input.attemptKey,
      stopped: input.stopped,
      requestLimit: 4_096,
      async onRequest(data, peer) {
      if (data.action === "initial-auth") {
        if (!initialSdkEntryAdmitted || !input.initialAuth || !initialIntentIds.has(data.id as string) || initialReleasePhase !== "acknowledged" ||
            initialReleasePeer !== peer || Object.keys(data).length !== 3 || typeof data.id !== "string" ||
            !/^[a-f0-9]{64}$/.test(data.commitment as string)) return initialReleaseDenied();
        const claim = initialClaims.get(data.id);
        if (!claim) return initialReleaseDenied();
        live();
        input.budget.consumeInitialAuthReservation({ claim, owner: initialAuthOwner, id: `${prefix}:${data.id}`,
          commitment: data.commitment as string, peer });
        const result = await runInitialAuth(claim);
        initialAuthResults.set(data.id, result.status === "resolved" ? "resolved" : "denied");
        return result;
      }
      if (["initial-reserve", "initial-wire", "initial-unsent"].includes(data.action as string)) {
        // This dormant route is never selected by DATA/SDK views/paid V3. The
        // permanent import gate stays CLOSED; original private auth custody and
        // SAME-peer physical-release ACK are additionally mandatory.
        if (!initialSdkEntryAdmitted || !input.initialAuth || initialReleasePhase !== "acknowledged" ||
            initialReleasePeer !== peer || typeof data.id !== "string" || data.id.length > 128 ||
            !/^[a-f0-9]{64}$/.test(data.commitment as string)) return initialReleaseDenied();
        live();
        if (data.action === "initial-reserve") {
          if (Object.keys(data).length !== 4 || data.model !== input.model || input.captureNativeReads)
            return initialReleaseDenied(); // native-read descendants not qualified
          await input.budget.operate({ id: `${prefix}:${data.id}`, commitment: data.commitment as string,
            action: "reserve", initialIntent: initialAuthOwner, evidenceRoot: input.evidenceRoot,
            current: initialReleaseCurrent, live, peer });
          initialIntentIds.add(data.id);
        } else {
          const claim = initialClaims.get(data.id), auth = initialAuthResults.get(data.id);
          if (!claim || !auth || Object.keys(data).length !== 4 ||
              (data.action === "initial-wire" ? auth !== "resolved" || !/^[a-f0-9]{64}$/.test(data.wireCommitment as string) :
                data.unsent !== (auth === "denied" ? "auth-refused" : auth === "resolved" ? "cancelled-before-send" : undefined)))
            return initialReleaseDenied();
          await input.budget.operateInitialIntent({ claim, owner: initialAuthOwner, id: `${prefix}:${data.id}`,
            commitment: data.commitment as string, peer, current: initialReleaseCurrent, live,
            ...(data.action === "initial-wire" ? { wireCommitment: data.wireCommitment as string } :
              { unsent: data.unsent as "auth-refused" | "cancelled-before-send" }) });
        }
        live(); return { status: "acknowledged" };
      }
      if (data.action === "initial-release") {
        if (Object.keys(data).length !== 1 || !input.initialRelease || initialReleasePhase !== "unused")
          return initialReleaseDenied();
        initialReleasePeer = peer; initialReleasePhase = "waiting";
        try {
          live();
          await input.initialRelease.wait(input.stopped);
          live();
          const authority = await initialReleaseCurrent(); // Original current(true), including exact READY/grant/backend IDs.
          live();
          if (initialReleasePeer !== peer || initialReleasePhase !== "waiting")
            throw new Error("Goal initial release peer retired");
          initialReleaseAuthority = authority; initialReleasePhase = "result";
          // This seam proves ONLY scheduler release. Original SDK/H1/entry
          // qualification is absent: never return SDK import/start authority.
          return { status: "observed", scope: "root-lease-only", sdkEntry: "refused" };
        } catch {
          initialReleasePhase = "refused";
          return initialReleaseDenied();
        }
      }
      if (!["reserve", "release", "settle", "unknown", "unsent"].includes(data.action as string) ||
          typeof data.id !== "string" || data.id.length > 128 || !/^[a-f0-9]{64}$/.test(data.commitment as string) ||
          Object.keys(data).some(key => !["id", "commitment", "action", "known", "nativeReadWitness", "countingLevel", "usage", "providerError", "sentCount", "reissue"].includes(key)) ||
          (data.providerError !== undefined && (!["settle", "unknown", "unsent"].includes(data.action as string) || !isGoalProviderError(data.providerError))) ||
          (data.sentCount !== undefined && (!["settle", "unknown", "unsent"].includes(data.action as string) || !Number.isSafeInteger(data.sentCount) || (data.sentCount as number) < 0)) ||
          (data.reissue !== undefined && (data.action !== "reserve" || !Number.isSafeInteger(data.reissue) || (data.reissue as number) < 1)) ||
          (data.countingLevel !== undefined && (data.action !== "reserve" || !["http-send", "stream-call"].includes(data.countingLevel as string))) ||
          (data.usage !== undefined && (data.action !== "settle" || !isGoalStreamCallUsage(data.usage))) ||
          (input.captureNativeReads === true
            ? data.action === "reserve" ? data.nativeReadWitness === undefined : data.nativeReadWitness !== undefined
            : data.nativeReadWitness !== undefined))
        throw new Error("Goal request channel binding mismatch");
      const nativeReadWitness = data.nativeReadWitness === undefined ? undefined :
        immutableNativeReadWitness(data.nativeReadWitness);
      if (nativeReadWitness && nativeReadWitness.attemptRoot !== nativeReadAttemptRoot(input.attemptKey))
        throw new Error("Goal request native read witness belongs to another attempt");
      const work = (async () => {
        try {
          await input.budget.operate({ id: `${prefix}:${data.id}`, commitment: data.commitment as string, action: data.action as string,
            known: data.known === true, nativeReadWitness,
            ...(data.countingLevel !== undefined ? { countingLevel: data.countingLevel as GoalRequestCountingLevel } : {}),
            ...(data.usage !== undefined ? { usage: { ...(data.usage as GoalStreamCallUsage) } } : {}),
            ...(data.providerError !== undefined ? { providerError: data.providerError as string } : {}),
            ...(data.sentCount !== undefined ? { sentCount: data.sentCount as number } : {}),
            ...(data.reissue !== undefined ? { reissue: data.reissue as number } : {}),
            evidenceRoot: input.evidenceRoot, current: initialIntentIds.has(data.id as string) ? initialReleaseCurrent : input.current,
            live, peer, nativeSettlementChannel });
        } catch (error) {
          // A reservation a pause held and refused was never made: answer it as
          // a denial. (A thrown handler would make the channel's drain fail.)
          if (error instanceof GoalHeldRequestDenied) return { status: "denied", message: error.message };
          throw error;
        }
        live(); return { status: "acknowledged" };
      })();
      pending.add(work); void work.finally(() => pending.delete(work)).catch(() => undefined);
      if (typeof data.id === "string" && typeof data.action === "string")
        publishCandidateReceived({ attemptKey: input.attemptKey, channelId: requestChannelId, toolCallId: data.id,
          tool: `request-budget:${data.action}`,
          fingerprint: goalHash({ id: data.id, commitment: data.commitment, action: data.action }) });
      return await work;
    },
      async onAcknowledged(data, result, peer) {
      if (data.action === "initial-release") {
        if (result.status === "denied") return { status: "acknowledged" };
        if (closed || input.stopped.aborted || initialReleaseStop.signal.aborted)
          return { status: "denied" };
        live();
        if (Object.keys(data).length !== 1 || initialReleasePeer !== peer || initialReleasePhase !== "result" ||
            Object.keys(result).length !== 3 || result.status !== "observed" ||
            result.scope !== "root-lease-only" || result.sdkEntry !== "refused")
          throw new Error("Goal initial release acknowledgement mismatch");
        let authority: string;
        try { authority = await initialReleaseCurrent(); }
        catch (error) {
          initialReleasePhase = "refused";
          if (closed || input.stopped.aborted || initialReleaseStop.signal.aborted)
            return { status: "denied" };
          throw error;
        }
        if (closed || input.stopped.aborted || initialReleaseStop.signal.aborted)
          return { status: "denied" };
        live();
        if (authority !== initialReleaseAuthority || initialReleasePeer !== peer || initialReleasePhase !== "result")
          throw new Error("Goal initial release original authority changed");
        initialReleasePhase = "acknowledged";
        return { status: "acknowledged" };
      }
      if (input.initialAuth && initialReleasePhase === "acknowledged" && initialReleasePeer === peer &&
          data.action === "release" && result.status === "acknowledged") {
        const authority = await initialReleaseCurrent(); live();
        if (authority !== initialReleaseAuthority) throw new Error("Goal initial auth original release authority changed");
        const claim = input.budget.captureInitialAuthReservation({ owner: initialAuthOwner, id: `${prefix}:${data.id}`,
          commitment: data.commitment as string, peer, authority });
        initialClaims.set(data.id as string, claim);
      }
      if (data.action === "initial-auth") return { status: "acknowledged" };
      if (data.action === "settle" && await input.budget.acknowledgeInitialSettlement({
        owner: initialAuthOwner, claim: initialClaims.get(data.id as string),
        id: `${prefix}:${data.id}`, commitment: data.commitment as string, action: data.action,
        known: data.known === true, result, current: initialReleaseCurrent, live, peer,
      })) return { status: "acknowledged" };
      if (nativeSettlementChannel !== undefined && data.action === "settle") {
        await input.budget.acknowledgeNativeSettlement({
          id: `${prefix}:${data.id}`, commitment: data.commitment as string, action: data.action as string,
          known: data.known === true, result, current: input.current, live, peer, nativeSettlementChannel,
        });
      }
      return { status: "acknowledged" };
    },
      onDisconnect(peer) {
        if (initialReleasePeer === peer) {
          initialReleasePhase = "refused"; initialReleaseStop.abort(); stopInitialAuth(); input.initialRelease?.retire();
        }
        return input.budget.disconnect(peer);
      },
      // A request that arrives as the Goal stops, or while this channel drains, is
      // refused by the stop or the retirement. That must not fail a stop cleanup's
      // drain; whether anything stays UNKNOWN is decided by assertSettled below.
      drainTolerates: (error) =>
        isWorkflowStopRequestedError(error) ||
        (error instanceof Error &&
          error.message === "Goal request channel retired"),
    }),
  );
  requestChannelId = server.channelId;
  const channel = Object.freeze({ socketPath: server.socketPath, attemptKey: server.attemptKey, channelId: server.channelId,
    secret: server.secret, hostKeyPin: server.hostKeyPin, tools: [] as const });
  prefix = goalHash({
    identity: input.identity,
    attemptKey: input.attemptKey,
    channelId: channel.channelId,
  });
  let draining: Promise<void> | undefined;
  let drainComplete = false;
  let heldInitialExtensions: HeldInitialNativeExtensions | undefined;
  const initialExtensionResources = new Set<HeldInitialNativeExtensions>();
  const disposedInitialExtensions = new WeakSet<HeldInitialNativeExtensions>();
  const disposeInitialExtensions = (resource: HeldInitialNativeExtensions) => {
    if (disposedInitialExtensions.has(resource)) return;
    disposedInitialExtensions.add(resource); // Never retry a possibly closed/reused fd.
    resource.close();
  };
  const registerInitialExtensions = (resource: HeldInitialNativeExtensions) => {
    if (initialExtensionResources.has(resource)) return;
    initialExtensionResources.add(resource); // Creation-stack ownership, before producer awaits.
    if (closed) {
      const retired = new Error("Goal request channel retired before extension publication");
      try { disposeInitialExtensions(resource); }
      catch (cleanup) { throw new AggregateError([retired, cleanup], "Goal initial SDK late extension cleanup failed"); }
      throw retired;
    }
  };
  const drain = () =>
    (draining ??= (async () => {
      closed = true;
      initialReleasePhase = "refused";
      initialReleaseStop.abort(); stopInitialAuth();
      // Retire BEFORE joining transport work; a wait must not join its own Root
      // scheduler/drain or any SDK/source/driver promise.
      input.initialRelease?.retire();
      const failures: unknown[] = [];
      for (const resource of initialExtensionResources) {
        try { disposeInitialExtensions(resource); } catch (error) { failures.push(error); }
      }
      try {
        // Preserve the existing successful transport/pending-work sequence, but
        // a transport failure must still join every owned SDK FileJob terminal.
        const transport = server.drain().then(async () => { await Promise.allSettled([...pending]); });
        await joinInitialSdkOwnedCleanup(transport, initialAuthResources);
      } catch (error) { failures.push(error); }
      input.stopped.removeEventListener("abort", abort);
      try { input.budget.assertSettled(prefix); } catch (error) { failures.push(error); }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "Goal request channel cleanup failed");
      drainComplete = true;
    })());
  const abort = () => { void drain().catch(() => undefined); };
  input.stopped.addEventListener("abort", abort, { once: true });
  const extensionPath = join(input.directory, "budget.mjs");
  // Trailing arguments appear only when set, so existing extension bytes are unchanged.
  // Ceiling note arguments are emitted only when the caller opts in, so existing
  // extension bytes (and their consent-bound hashes) are unchanged.
  const ceiling = input.ceilingNote === true ? input.budget.ceilingSnapshot() : undefined;
  const trailing = ceiling?.limit !== undefined
    ? `, ${input.captureNativeReads === true}, ${JSON.stringify(input.serviceTier ?? null)}, ${JSON.stringify({ ceiling: ceiling.limit, usedAtLaunch: ceiling.used })}`
    : input.serviceTier !== undefined
    ? `, ${input.captureNativeReads === true}, ${JSON.stringify(input.serviceTier)}`
    : input.captureNativeReads === true ? ", true" : "";
  // OWNER DECISION: a single pinned provider extension, only when the declared model's api needs it.
  // Resolved (and refused on mismatch) before any request reservation.
  const providerExtension = resolveGoalProviderExtension([input.model]);
  const providerTrailing = providerExtension
    ? `, ${input.captureNativeReads === true}, ${JSON.stringify(input.serviceTier ?? null)}, ${JSON.stringify(ceiling?.limit !== undefined ? { ceiling: ceiling.limit, usedAtLaunch: ceiling.used } : null)}, ${JSON.stringify(providerExtension)}`
    : trailing;
  const bytes = `import { registerGoalRequestBudget } from ${JSON.stringify(import.meta.url)};\nexport default pi => registerGoalRequestBudget(pi, ${JSON.stringify(channel)}, ${JSON.stringify(input.model)}${providerTrailing});\n`;
  await writeFile(extensionPath, bytes, { mode: 0o600 });
  // Preparation alone does not select this refusal-only entry for ordinary
  // Goals. Only original private custody can even supply the candidate assets.
  let initialSdkPort: Awaited<ReturnType<typeof prepareInitialSdkBootstrap>> | undefined;
  try {
    const acquired = input.initialAuth ? await input.initialExtensions?.(extensionPath, bytes, registerInitialExtensions) : undefined;
    // Also admit legacy two-argument producers at return, without double-close
    // if the original producer registered this SAME resource before its await.
    if (acquired) registerInitialExtensions(acquired);
    if (closed) throw new Error("Goal request channel retired before extension publication");
    heldInitialExtensions = acquired;
    live();
    initialSdkPort = input.initialAuth ? await prepareInitialSdkBootstrap({ directory: input.directory, channel, live,
      ...(heldInitialExtensions ? { extensions: heldInitialExtensions } : {}) }) : undefined;
  } catch (error) {
    // Drain owns all fixed resources, including held descriptors. A close error
    // must not bypass transport/SDK cleanup or erase the original setup failure.
    try { await drain(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "Goal initial SDK setup cleanup failed"); }
    throw error;
  }
  if (input.stopped.aborted) await drain();
  return {
    extensionPath,
    ...(providerExtension ? { providerExtension } : {}),
    ...(initialSdkPort ? { initialSdkPort } : {}),
    drain,
    assertLaunchCurrent() {
    live(); input.budget.assertLaunchCurrent(live); live();
  },
    async assertExtensionCurrent() {
      live();
      if ((await readFile(extensionPath, "utf8")) !== bytes)
        throw new Error("Goal request extension replaced");
      initialSdkPort?.assertCurrent();
      live();
      await input.budget.assertRequestLaunchAdmissible(live);
      live();
    },
    lastSettledNativeReadWitness(): GoalNativeReadWitness {
    if (input.captureNativeReads !== true)
      throw new Error("Goal native read capture is not enabled for this original request channel");
    if (!drainComplete) throw new Error("Goal native read witness requires successful request channel drain");
    return input.budget.lastSettledNativeReadWitness(prefix);
  },
  };
}

/** Native registration retains the original auth/catalog and stream producers across SDK recomposition.
 * Only the locked OpenAI HTTP adapters are qualified here; no WebSocket/custom fallback. */
export function registerGoalRequestBudget(pi: ExtensionAPI, channel: GoalCandidateToolChannel, selectedModel: string,
  captureNativeReads = false, serviceTier?: "priority" | null, ceilingNote?: { ceiling: number; usedAtLaunch: number } | null,
  providerExtension?: GoalProviderExtensionPin | null, unsentRetry?: { backoffMs: number[] } | null): void {
  if (serviceTier === null) serviceTier = undefined;
  if (providerExtension === null) providerExtension = undefined;
  // KF: waits before re-issuing a provably unsent stream call (1st..4th re-issue); tests may shorten them.
  const unsentRetryBackoffMs: readonly number[] = unsentRetry == null ? GOAL_REQUEST_UNSENT_RETRY_BACKOFF_MS : unsentRetry.backoffMs;
  if (!Array.isArray(unsentRetryBackoffMs) || unsentRetryBackoffMs.length > 8 ||
      !unsentRetryBackoffMs.every(ms => Number.isSafeInteger(ms) && ms >= 0 && ms <= 3_600_000))
    throw new Error("Goal request unsent re-issue backoff is invalid");
  if (ceilingNote === null) ceilingNote = undefined;
  // Worker-start re-verification of the pinned provider extension identity; before any reservation.
  if (providerExtension !== undefined) assertGoalProviderExtensionPin(providerExtension);
  if (ceilingNote !== undefined && (!Number.isSafeInteger(ceilingNote.ceiling) || ceilingNote.ceiling < 0 ||
      !Number.isSafeInteger(ceilingNote.usedAtLaunch) || ceilingNote.usedAtLaunch < 0))
    throw new Error("Goal request ceiling note is invalid");
  // Sends observed by this facade; the parent ledger stays the cap authority.
  let facadeSends = 0;
  if (serviceTier !== undefined && serviceTier !== "priority")
    throw new Error("Goal request service tier must be priority when set");
  let installed = false, retired = false;
  pi.on("session_shutdown", () => {
    retired = true;
    if (requestDiagnostics.hasSubscribers) requestDiagnostics.publish({
      phase: "facade-retired", attemptKey: channel.attemptKey, reason: "session_shutdown",
    });
  });
  pi.on("session_start", (_event, ctx) => {
    if (installed) throw new Error("Goal request native facade cannot be reissued");
    const model = ctx.model;
    if (!model) throw new Error("Goal request original model unavailable");
    const capturedModel = structuredClone(model);
    const fetchInjectable = GOAL_CEILING_PROVIDERS.includes(model.provider) && GOAL_CEILING_FETCH_APIS.includes(model.api) &&
        !ctx.modelRegistry.getRegisteredProviderConfig(model.provider) && !ctx.modelRegistry.getRegisteredNativeProvider(model.provider);
    // Provider-agnostic: built-in adapters whose HTTP send uses the injected fetch
    // are counted per physical send; any other transport (an extension-registered
    // provider override or custom transport) is counted once per SDK stream call.
    // The owner's provider is called as registered, never bypassed or replaced.
    const countingLevel: GoalRequestCountingLevel = fetchInjectable ? "http-send" : "stream-call";
    const supported = `${model.provider}/${model.id}` === selectedModel &&
        // Source-reading capture and Fast need the payload hook, which only the
        // fetch-injecting adapters are proven to call.
        (fetchInjectable || (!captureNativeReads && serviceTier === undefined));
    const original = ctx.modelRegistry.getProvider(model.provider);
    if (!original) throw new Error("Goal request original provider unavailable");
    // SDK composer reference: a model is streamed by a registered native provider, a
    // registered provider config with streamSimple for its api, or the pi-ai api registry.
    // An extension-isolated worker may lack the owner's provider (e.g. a models.json
    // custom api); refuse before any reservation instead of spending an UNKNOWN request.
    const registeredConfig = ctx.modelRegistry.getRegisteredProviderConfig(model.provider);
    if (!ctx.modelRegistry.getRegisteredNativeProvider(model.provider) &&
        !(registeredConfig?.streamSimple && registeredConfig.api === model.api) && !getApiProvider(model.api))
      throw new Error(`Goal request provider api ${model.api} has no registered stream in this worker (owner provider extension not loaded)`);
    const wrap = (method: "stream" | "streamSimple"): Provider["streamSimple"] => (actual, context, options) => {
      const output = createAssistantMessageEventStream();
      // One reservation per physical HTTP send (adapter-internal resends count once each).
      let id = randomBytes(24).toString("hex");
      let responded = false;
      const originalOnPayload = options?.onPayload;
      let commitment: string | undefined, sent = false;
      let releaseAttempted = false, observedUsage: unknown;
      let streamCallUsage: GoalStreamCallUsage | undefined;
      let providerError: string | undefined;
      let nativeReadWitness: GoalNativeReadWitness | undefined;
      let operation = "facade-check";
      let session: Awaited<ReturnType<typeof openGoalAuthenticatedLocalSession>> | undefined;
      const check = () => {
        if (!supported || retired || options?.signal?.aborted || `${actual.provider}/${actual.id}` !== selectedModel ||
            !isDeepStrictEqual(actual, capturedModel) ||
            !isDeepStrictEqual(ctx.modelRegistry.find(capturedModel.provider, capturedModel.id), capturedModel) ||
            (options?.transport !== undefined && options.transport !== "auto" && options.transport !== "sse") ||
            (options as { client?: unknown } | undefined)?.client !== undefined)
          throw new Error("Goal request retired or unsupported transport/model");
      };
      // KF: observed outbound sends of the current stream call (reported when it ends) and its re-issue number.
      let sentCount: number | undefined, sentCountReported = false, reissue = 0;
      let sentCountOf: (() => number) | undefined;
      const ack = async (action: string, known?: boolean) => {
        check();
        if (!commitment || !/^[a-f0-9]{64}$/.test(commitment))
          throw new Error("Goal request commitment unavailable before reservation");
        if (typeof id !== "string" || !id.length || id.length > 256)
          throw new Error("Goal request operation identity invalid");
        session ??= await openGoalAuthenticatedLocalSession(channel, options?.signal);
        const value = await session.exchange({ id, commitment, action, known,
          ...(action === "reserve" && nativeReadWitness ? { nativeReadWitness } : {}),
          ...(countingLevel === "stream-call" && action === "reserve" ? { countingLevel } : {}),
          ...(countingLevel === "stream-call" && action === "settle" && streamCallUsage ? { usage: streamCallUsage } : {}),
          ...((action === "settle" || action === "unsent") && providerError ? { providerError } : {}),
          ...((action === "settle" || action === "unsent") && sentCount !== undefined && (sentCountReported = true) ? { sentCount } : {}),
          ...(action === "reserve" && reissue > 0 ? { reissue } : {}) },
          { operationId: id, fingerprint: commitment }, options?.signal);
        check(); if (value.status !== "acknowledged") throw new Error("Goal request reservation acknowledgement unavailable");
      };
      const captureProtocolCompleteNativeReadWitness = (): GoalNativeReadWitness => {
        const witness = captureGoalNativeReadWitness(context, channel.attemptKey);
        if (witness.coverage === "incomplete")
          throw new Error("Goal native read protocol is incomplete");
        return witness;
      };
      const guardedOnPayload = captureNativeReads
        ? async (payload: unknown, payloadModel: typeof actual): Promise<unknown> => {
          operation = "payload-check";
          check();
          const snapshot = snapshotGoalNativePayload(payload);
          const observed = originalOnPayload === undefined
            ? undefined : await originalOnPayload(snapshot, payloadModel);
          check();
          assertGoalNativePayloadSnapshot(snapshot);
          if (observed !== undefined && observed !== snapshot)
            throw new Error("Goal request payload replacement denied");
          return snapshot;
        }
        : originalOnPayload;
      // Fast: request the priority tier inside the guarded request, the same
      // payload field the workflow Fast hook sets. A source-reading verifier
      // snapshots this tiered payload, so it may not be replaced afterwards.
      const tieredOnPayload = serviceTier === undefined ? guardedOnPayload
        : async (payload: unknown, payloadModel: typeof actual): Promise<unknown> => {
          if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
              (payload as Record<string, unknown>).model !== actual.id)
            throw new Error("Goal request Fast requires the original object provider payload");
          const tiered = { ...(payload as Record<string, unknown>), service_tier: serviceTier };
          const next = guardedOnPayload === undefined ? undefined : await guardedOnPayload(tiered, payloadModel);
          if (captureNativeReads) return next;
          const final = (next ?? tiered) as Record<string, unknown>;
          if (!final || typeof final !== "object" || Array.isArray(final))
            throw new Error("Goal request Fast requires an object provider payload");
          return final.service_tier === serviceTier ? final : { ...final, service_tier: serviceTier };
        };
      const fetch: typeof globalThis.fetch = async (url, init) => {
        operation = "transport-check";
        check();
        if (commitment !== undefined) {
          // An earlier send without an observed HTTP response is ambiguous:
          // consumed/UNKNOWN, and the harness never re-sends on its behalf.
          if (!responded) throw new Error("Goal request transport replay denied");
          // The adapter received a response and chose to send again (e.g.
          // Anthropic strict-tools downgrade): settle the earlier send as
          // consumed with a known outcome, then reserve a fresh slot.
          operation = "settle"; await ack("settle", true);
          await session?.close().catch(() => undefined); session = undefined;
          id = randomBytes(24).toString("hex"); commitment = undefined; responded = false;
          sent = false; releaseAttempted = false;
          operation = "transport-check"; check();
        }
        const body = init?.body;
        // Copy before asynchronous admission. Never hash decoded/guessed JSON or
        // accept streaming bodies; Codex's original HTTP producer supplies zstd bytes.
        const snapshot = typeof body === "string" ? Buffer.from(body, "utf8") :
          ArrayBuffer.isView(body) ? Buffer.from(new Uint8Array(body.buffer, body.byteOffset, body.byteLength)) :
          body instanceof ArrayBuffer ? Buffer.from(new Uint8Array(body)) : undefined;
        if (!snapshot) throw new Error("Goal request unsupported payload transport");
        const observedNativeReadWitness = captureNativeReads
          ? captureProtocolCompleteNativeReadWitness() : undefined;
        if (captureNativeReads && (!nativeReadWitness ||
            !isDeepStrictEqual(observedNativeReadWitness, nativeReadWitness)))
          throw new Error("Goal native read context changed before request reservation");
        commitment = goalHash({ url: String(url), method: init?.method,
          bodyBytes: snapshot.byteLength, bodyHash: createHash("sha256").update(snapshot).digest("hex"),
          ...(nativeReadWitness ? { nativeReadWitness } : {}) });
        const request = { ...init, body: typeof body === "string" ? body : snapshot };
        const physicalFetch = options?.fetch ?? globalThis.fetch;
        operation = "reserve";
        await ack("reserve"); releaseAttempted = true;
        operation = "release";
        await ack("release"); check();
        if (captureNativeReads && !isDeepStrictEqual(
          captureProtocolCompleteNativeReadWitness(), nativeReadWitness))
          throw new Error("Goal native read context changed before physical request");
        sent = true; facadeSends++;
        operation = "send";
        const response = await physicalFetch(url, request);
        responded = true;
        return response;
      };
      void (async () => {
        try {
          check();
          if (captureNativeReads)
            nativeReadWitness = captureProtocolCompleteNativeReadWitness();
          // The real SDK Agent defaults to auto. Constrain it before the original
          // producer runs; auto never authorizes WebSocket or a fallback here.
          operation = "provider-stream";
          // The budget note is a separate trailing harness message; the task
          // context bytes and the caller's context object stay unchanged.
          const sendContext = ceilingNote === undefined ? context : withGoalRequestBudgetNote(context,
            goalRequestBudgetNote({ ceiling: ceilingNote.ceiling, used: ceilingNote.usedAtLaunch + facadeSends }));
          let stream: ReturnType<Provider["streamSimple"]>;
          if (countingLevel === "stream-call") {
            // One reservation per stream call, checked against the ceiling before
            // the provider is invoked. Its transport is opaque: no fetch is injected
            // and nothing is re-sent by the harness.
            operation = "stream-call-commit";
            let serialized: string;
            try { serialized = JSON.stringify(sendContext); } catch { throw new Error("Goal request stream-call context is not serializable"); }
            commitment = goalHash({ countingLevel, model: selectedModel, method,
              contextHash: createHash("sha256").update(serialized, "utf8").digest("hex") });
            // KF: the SAME sealed request (same commitment, same context object) is re-issued after a provably unsent
            // pre-send rejection; each issue is its own reservation (counted, never refunded).
            for (;;) {
              operation = "reserve";
              await ack("reserve"); releaseAttempted = true;
              operation = "release";
              await ack("release"); check();
              sent = true; facadeSends++;
              operation = "send";
              const transport = openGoalRequestTransportScope();
              const head: Array<Parameters<typeof output.push>[0]> = [];
              let opened: AsyncIterator<Parameters<typeof output.push>[0]> | undefined, first: IteratorResult<Parameters<typeof output.push>[0]> | undefined;
              let failure: { error?: unknown; terminal?: any } | undefined;
              try {
                opened = transport.run(() => original[method](actual, sendContext, { ...options, maxRetries: 0 })[Symbol.asyncIterator]());
                // Hold the SDK's local "start" events until the first response event or the terminal is known.
                for (;;) {
                  first = await transport.run(() => opened!.next());
                  if (first.done || first.value.type !== "start") break;
                  head.push(first.value);
                }
                if (!first.done && first.value.type === "error") failure = { terminal: first.value };
              } catch (cause) { failure = { error: cause }; }
              const unsent = failure !== undefined && transport.sentCount() === 0 && !options?.signal?.aborted;
              if (unsent) {
                const message = failure!.terminal?.error;
                providerError ??= sanitizeGoalProviderError(failure!.terminal ? message?.errorMessage
                  : failure!.error instanceof Error ? failure!.error.message : String(failure!.error));
                sentCount = 0;
                const backoff = unsentRetryBackoffMs[reissue];
                if (backoff === undefined) {
                  // Re-issues exhausted: UNKNOWN as before (the receipt keeps sentCount 0 as evidence).
                  if (failure!.terminal) { stream = (async function* () { yield* head; yield failure!.terminal; })() as unknown as typeof stream; break; }
                  throw failure!.error;
                }
                operation = "unsent";
                await ack("unsent");
                if (requestDiagnostics.hasSubscribers) requestDiagnostics.publish({
                  phase: "facade-unsent-reissue", attemptKey: channel.attemptKey, reissue: reissue + 1, backoffMs: backoff });
                // The unsent receipt is durable and settled before the wait; a stop/abort during the wait ends the request
                // with nothing in flight (no UNKNOWN), and a pause holds the re-issue at its reservation.
                await session?.close().catch(() => undefined); session = undefined;
                sent = false; releaseAttempted = false; providerError = undefined; sentCount = undefined; sentCountReported = false;
                operation = "unsent-backoff";
                await waitGoalRequestUnsentBackoff(backoff, check, options?.signal);
                id = randomBytes(24).toString("hex"); reissue++;
                continue;
              }
              sentCountOf = () => transport.sentCount();
              if (failure?.error !== undefined) throw failure.error;
              const rest = opened!, firstValue = first!;
              stream = (async function* () {
                yield* head;
                if (firstValue.done) return;
                yield firstValue.value;
                for (;;) {
                  const next = await transport.run(() => rest.next());
                  if (next.done) return;
                  yield next.value;
                }
              })() as unknown as typeof stream;
              break;
            }
          } else stream = original[method](actual, sendContext, {
            ...options, onPayload: tieredOnPayload, fetch, maxRetries: 0, transport: "sse",
          });
          for await (const event of stream) {
            if (event.type === "done" || event.type === "error") {
              if (countingLevel === "stream-call")
                streamCallUsage = goalStreamCallUsage((event.type === "done" ? event.message : event.error).usage);
              if (sentCountOf) sentCount = sentCountOf();
              if (!sent || !commitment) throw new Error("Goal request completed without bound HTTP send");
              const message = event.type === "done" ? event.message : event.error;
              if (event.type === "error") providerError ??= sanitizeGoalProviderError(event.error?.errorMessage);
              // SDK initializes missing usage to zero. Only positive reported usage
              // is evidence after release; retain it even if settlement ACK is lost.
              if (Number.isSafeInteger(message.usage?.totalTokens) && message.usage.totalTokens > 0)
                observedUsage = message.usage;
              const known = event.type === "done" && Number.isSafeInteger(event.message.usage?.totalTokens) &&
                event.message.usage.totalTokens > 0;
              operation = "settle";
              await ack("settle", known);
            }
            output.push(event);
          }
          output.end();
        } catch (cause) {
          // A non-harness failure is the provider's own; keep it (sanitized).
          if (!(cause instanceof Error && cause.message.startsWith("Goal ")))
            providerError ??= sanitizeGoalProviderError(cause instanceof Error ? cause.message : String(cause));
          if (requestDiagnostics.hasSubscribers) requestDiagnostics.publish({
            phase: "facade-rejected", attemptKey: channel.attemptKey, operation,
            releaseAttempted, sent, commitmentPresent: commitment !== undefined,
            reason: cause instanceof Error && cause.message.startsWith("Goal ") ? cause.message : "provider operation failed",
            ...(providerError ? { providerError } : {}),
          });
          if (sentCount === undefined && sentCountOf) sentCount = sentCountOf();
          if (commitment && session) await session.exchange({ id, commitment, action: "unknown", ...(providerError ? { providerError } : {}),
            ...(sentCount !== undefined && !sentCountReported ? { sentCount } : {}) },
            { operationId: id, fingerprint: commitment }, options?.signal).catch(() => undefined);
          // No release attempt proves no downstream transmission. Otherwise
          // absent usage is UNKNOWN, not the SDK's synthetic zero usage/cost.
          const absent = releaseAttempted ? null : 0;
          const error: any = { role: "assistant", content: [], api: actual.api, provider: actual.provider, model: actual.id,
            usage: observedUsage ?? { input: absent, output: absent, cacheRead: absent, cacheWrite: absent, totalTokens: absent,
              cost: { input: absent, output: absent, cacheRead: absent, cacheWrite: absent, total: absent } },
            stopReason: "error", timestamp: Date.now(), errorMessage: "Goal request denied or UNKNOWN; original reservation retained" +
              (providerError ? `; provider error: ${providerError}` : "") };
          output.push({ type: "error", reason: "error", error }); output.end();
        } finally {
          await session?.close().catch(() => undefined);
        }
      })();
      return output;
    };
    // This is the SDK's documented native Provider registration, not mutation of a composed object.
    pi.registerProvider({ ...original, stream: wrap("stream") as Provider["stream"], streamSimple: wrap("streamSimple"),
      fetchDeferred: undefined, cancelDeferred: undefined });
    installed = true;
  });
}
