import { createHash, randomUUID } from "node:crypto";
import { types } from "node:util";
const frozen = <T>(v: T): T => Object.freeze(v);
const goalHash = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex");
import {
  captureGoalSdkExtensionProvenance,
  formatGoalSdkProvenanceLine,
  type GoalSdkHostExtensionAuthSource,
} from "./goal-execution-sdk-host.js";
import { goalExtensionRegisteredDefinition, validateGoalExtensionModelDto, type GoalExtensionModelDto } from "./goal-execution-extension-dto.js";
import { openGoalExtensionPaidWire, type GoalExtensionPaidWire, type GoalExtensionWireRecord } from "./goal-execution-extension-wire.js";

/** GZ: paid lane router. Frames whose binding provenance kind is 'pinned-extension' go through
 * openGoalExtensionPaidWire (provider's own streamSimple, re-verified per frame); stock bindings keep
 * their stock (V3) transport `execute` unchanged. One exact approval over one view hash covers the lane.
 * Observation for extension providers is DESCRIBE-ONLY: registered provider definition + pinned identity
 * + DTO; it never calls the stream, reads credentials or touches the network. */
function refuse(reason: string): never { throw new Error(`GOAL_PAID_LANE_${reason}`); }
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

export interface GoalExtensionObservation {
  readonly schema: "goal-extension-observation/v1";
  readonly kind: "pinned-extension";
  readonly mode: "describe-only";
  readonly credentialRead: false;
  readonly network: false;
  readonly provenance: Readonly<GoalSdkHostExtensionAuthSource>;
  readonly definition: Readonly<Record<string, unknown>>;
  readonly dto: GoalExtensionModelDto;
  /** HM-H2: process-local identity tokens of the registered provider object and its streamSimple. */
  readonly identity: Readonly<{ provider: string; streamSimple: string }>;
  readonly observationHash: string;
}
const identityTokens = new WeakMap<object, string>();
/** HM-H2: stable per-object token (never derived from content): a re-registered object differs. */
export function goalExtensionIdentityToken(value: unknown): string {
  if (!value || (typeof value !== "object" && typeof value !== "function")) refuse("PROVIDER_IDENTITY_REQUIRED");
  let token = identityTokens.get(value as object);
  if (!token) { token = randomUUID(); identityTokens.set(value as object, token); }
  return token;
}
function providerIdentity(provider: object): Readonly<{ provider: string; streamSimple: string }> {
  const d = Object.getOwnPropertyDescriptor(provider, "streamSimple");
  if (!d || !("value" in d) || typeof d.value !== "function") refuse("STREAM_FUNCTION_REQUIRED");
  return frozen({ provider: goalExtensionIdentityToken(provider), streamSimple: goalExtensionIdentityToken(d.value) });
}
/** Live registry seam (sdk-host registry/raw). Refuses unpinned providers (GX capture throws). */
export function observeGoalExtensionProvider(input: Readonly<{ registry: unknown; raw: object; selection: unknown }>): GoalExtensionObservation {
  const { registry, raw, selection } = input;
  const providerId = (raw as { provider?: unknown }).provider, modelId = (raw as { id?: unknown }).id;
  if (typeof providerId !== "string" || typeof modelId !== "string") refuse("MODEL_IDENTITY_REQUIRED");
  const captured = captureGoalSdkExtensionProvenance(registry, raw, providerId, modelId);
  const definition = goalExtensionRegisteredDefinition(captured.provider, modelId);
  const dto = validateGoalExtensionModelDto(raw, selection, captured.provider, registry);
  const body = { schema: "goal-extension-observation/v1" as const, kind: "pinned-extension" as const, mode: "describe-only" as const,
    credentialRead: false as const, network: false as const, provenance: captured.record, definition, dto,
    identity: providerIdentity(captured.provider) };
  return frozen({ ...body, observationHash: goalHash({ ...body, dto: dto.dtoHash }) }) as GoalExtensionObservation;
}

type Captured = Parameters<typeof openGoalExtensionPaidWire>[0]["captured"];
export type GoalPaidLaneBinding =
  | Readonly<{ id: string; kind: "pinned-extension"; observation: GoalExtensionObservation;
      wire: Readonly<{ registry: unknown; raw: object; captured: Captured; assertHostCurrent?: () => unknown }> }>
  | Readonly<{ id: string; kind: "stock"; execute: (frame: Readonly<{ id: string; bindingId: string; context: unknown }>) => Promise<unknown> }>;

export function goalPaidLaneApprovalView(input: Readonly<{ bindings: readonly GoalPaidLaneBinding[]; ceiling: number }>):
  Readonly<{ text: string; viewHash: string }> {
  const { bindings, ceiling } = input;
  if (!Number.isSafeInteger(ceiling) || ceiling < 1) refuse("CEILING_REQUIRED");
  const lines = [`Paid lane: at most ${ceiling} model request(s) (counted per stream call)`];
  for (const b of bindings) {
    if (b.kind === "pinned-extension")
      lines.push(`${b.id}: ${formatGoalSdkProvenanceLine(b.observation.provenance)}; maxTokens ${b.observation.dto.options.maxTokens}; ` +
        `observation describe-only ${b.observation.observationHash.slice(0, 12)}`);
    else if (b.kind === "stock") lines.push(`${b.id}: stock provider transport`);
    else refuse("BINDING_KIND_UNKNOWN");
  }
  const text = lines.join("\n");
  return frozen({ text, viewHash: sha(text) });
}

export interface GoalPaidLanePublication {
  readonly schema: "goal-paid-lane-publication/v1";
  readonly approvalViewHash: string;
  readonly ledger: Readonly<{ used: number; ceiling: number; records: readonly GoalExtensionWireRecord[] }>;
  readonly evidence: readonly Readonly<{ id: string; bindingId: string; frame: number; text: string; sha256: string }>[];
  readonly sources: readonly Readonly<{ id: string; bindingId: string; sha256: string }>[];
}
function messageText(message: unknown): string {
  const content = (message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return "";
  return content.filter((c) => c && typeof c === "object" && (c as { type?: unknown }).type === "text")
    .map((c) => String((c as { text?: unknown }).text ?? "")).join("");
}

function assertObservedIdentity(binding: Extract<GoalPaidLaneBinding, { kind: "pinned-extension" }>): void {
  let now: Readonly<{ provider: string; streamSimple: string }>;
  try { now = providerIdentity(binding.wire.captured.provider); } catch { refuse("PROVIDER_IDENTITY_CHANGED"); }
  const seen = binding.observation.identity;
  if (!seen || now.provider !== seen.provider || now.streamSimple !== seen.streamSimple) refuse("PROVIDER_IDENTITY_CHANGED");
}
export function openGoalPaidLane(input: Readonly<{ bindings: readonly GoalPaidLaneBinding[]; ceiling: number;
  view: Readonly<{ text: string; viewHash: string }>; approval: Readonly<{ viewHash: string }> }>) {
  const { bindings, ceiling, view, approval } = input;
  const recomputed = goalPaidLaneApprovalView({ bindings, ceiling });
  if (recomputed.viewHash !== view.viewHash || recomputed.text !== view.text) refuse("APPROVAL_VIEW_CHANGED");
  if (!approval || types.isProxy(approval) || approval.viewHash !== view.viewHash) refuse("EXACT_APPROVAL_REQUIRED");
  const byId = new Map<string, GoalPaidLaneBinding>();
  for (const b of bindings) { if (byId.has(b.id)) refuse("BINDING_DUPLICATE"); byId.set(b.id, b); }
  const wires = new Map<string, GoalExtensionPaidWire>();
  const evidence: GoalPaidLanePublication["evidence"][number][] = [];
  const seen = new Set<string>();
  let used = 0, published = false;
  return Object.freeze({
    async frame(frame: Readonly<{ id: string; bindingId: string; context: unknown; signal?: AbortSignal;
      /** Code-tools v2 only: the qualified body check/refinement hook, passed to the ONE stream call. */
      onPayload?: (body: unknown) => unknown }>) {
      if (published) refuse("PUBLISHED_NO_REPLAY");
      const binding = byId.get(frame.bindingId);
      if (!binding) refuse("BINDING_UNKNOWN");
      if (typeof frame.id !== "string" || seen.has(frame.id)) refuse("FRAME_ID_REUSED");
      if (used >= ceiling) refuse("REQUEST_CEILING_REACHED");
      seen.add(frame.id);
      if (binding.kind === "stock") { used++; return frozen({ status: "stock" as const, result: await binding.execute({ id: frame.id, bindingId: binding.id, context: frame.context }) }); }
      let wire = wires.get(binding.id);
      if (!wire) {
        // Opened lazily; same observation DTO and provenance that the approval view displayed.
        const { registry, raw, captured, assertHostCurrent } = binding.wire;
        if (goalHash(captured.record) !== goalHash(binding.observation.provenance)) refuse("PROVENANCE_CHANGED_SINCE_OBSERVATION");
        assertObservedIdentity(binding);
        wire = openGoalExtensionPaidWire({ registry, raw, captured, dto: binding.observation.dto, ceiling, ...(assertHostCurrent ? { assertHostCurrent } : {}) });
        wires.set(binding.id, wire);
      }
      assertObservedIdentity(binding); // HM-H2: same provider object/streamSimple as phase A, before EVERY frame.
      used++; // reserved BEFORE the stream call (wire also reserves); refusals before call are not counted by the wire.
      let result;
      try { result = await wire.frame(frame.context, frame.signal, frame.onPayload); } catch (e) {
        if (!/IDENTITY_DRIFT|WIRE_POISONED|WIRE_BUSY|CEILING/.test(String((e as Error)?.message))) throw e;
        used--; throw e; // refused before any stream call: not consumed
      }
      if (result.status === "completed") {
        const text = messageText(result.message);
        evidence.push(frozen({ id: frame.id, bindingId: binding.id, frame: result.record.frame, text, sha256: sha(text) }));
      }
      return frozen({ status: result.status, record: result.record, ...(result.status === "completed" ? { message: result.message } : {}) });
    },
    publish(): GoalPaidLanePublication {
      published = true;
      const records = [...wires.values()].flatMap((w) => w.ledger().records);
      return frozen({ schema: "goal-paid-lane-publication/v1" as const, approvalViewHash: view.viewHash,
        ledger: { used, ceiling, records }, evidence: [...evidence],
        sources: evidence.map((e) => ({ id: e.id, bindingId: e.bindingId, sha256: e.sha256 })) }) as GoalPaidLanePublication;
    },
  });
}

/** HA: lane kind from the SEALED binding's auth source (sdk-host description). Stock unless the
 * record is the pinned-extension provenance; any other extension record kind refuses. */
export function goalPaidLaneBindingKind(authSource: unknown): "pinned-extension" | "stock" {
  if (!authSource || typeof authSource !== "object" || types.isProxy(authSource)) refuse("AUTH_SOURCE_REQUIRED");
  const s = authSource as { schema?: unknown; kind?: unknown };
  if (s.schema !== "goal-extension-provenance/v1") return "stock";
  if (s.kind !== "pinned-extension") refuse("BINDING_KIND_UNKNOWN");
  return "pinned-extension";
}
type PaidLane = ReturnType<typeof openGoalPaidLane>;
/** HA: adapts one opened lane to the paid factory frame-loop execute contract
 * ({ result: { disposition, sdk }, receipt }). completed -> "known" (sdk.message = final
 * AssistantMessage), UNKNOWN -> "unknown" (consumed, wire poisoned, never retried).
 * The frame deadline becomes the stream AbortSignal. Receipt = the lane ledger record. */
export function goalPaidLaneFrameExecutor(lane: PaidLane, bindingId: string) {
  return async (request: Readonly<{ id: string; bindingId: string; context: unknown; deadline: number; signal?: AbortSignal }>) => {
    if (request.bindingId !== bindingId) refuse("BINDING_MISMATCH");
    const remaining = Math.floor(request.deadline - performance.now());
    if (!Number.isFinite(remaining) || remaining < 1) refuse("DEADLINE_PASSED");
    request.signal?.throwIfAborted();
    // HM-M1: stop/abort (driver + lifetime) aborts the in-flight stream; the wire settles it UNKNOWN.
    const signal = request.signal ? AbortSignal.any([AbortSignal.timeout(remaining), request.signal]) : AbortSignal.timeout(remaining);
    const out = await lane.frame({ id: request.id, bindingId, context: request.context, signal });
    if (out.status === "stock") refuse("BINDING_KIND_MISMATCH");
    const r = out as { status: "completed" | "UNKNOWN"; record: GoalExtensionWireRecord; message?: unknown };
    return frozen({ result: frozen({ disposition: r.status === "completed" ? "known" : "unknown",
      sdk: r.status === "completed" ? frozen({ message: r.message }) : null }), receipt: r.record });
  };
}

/** Oracle side: reads ONLY the published DATA, verifies digests/source coverage; no lane objects. */
export function readGoalPaidLanePublication(value: unknown) {
  const p = value as GoalPaidLanePublication;
  if (!p || p.schema !== "goal-paid-lane-publication/v1") refuse("PUBLICATION_SCHEMA");
  if (!Array.isArray(p.evidence) || !Array.isArray(p.sources) || p.evidence.length !== p.sources.length) refuse("PUBLICATION_SHAPE");
  return frozen({ approvalViewHash: p.approvalViewHash, frames: p.evidence.map((e, i) => {
    const s = p.sources[i];
    if (sha(e.text) !== e.sha256 || s.sha256 !== e.sha256 || s.id !== e.id) refuse("EVIDENCE_DIGEST");
    const record = p.ledger.records.find((r) => r.frame === e.frame && r.status === "completed");
    if (!record?.usage) refuse("LEDGER_RECORD_MISSING");
    return { id: e.id, bindingId: e.bindingId, text: e.text, tokens: record.usage.tokens };
  }) });
}

/** HB: phase-A lane profile for pinned-extension provenance. It REPLACES the stock profile-V3
 * (synthetic-regime) preparation for that binding: DATA only, built from the SAME describe-only
 * observation the lane view describes. Its hash commits laneViewHash, so the paid release
 * (snapshot -> profileHash) commits exactly that lane view; phase B must recompute and match it. */
export const GOAL_PAID_EXTENSION_LANE_PROFILE = "goal-paid-extension-lane-profile-v1";
export interface GoalPaidExtensionLaneProfile {
  readonly schema: typeof GOAL_PAID_EXTENSION_LANE_PROFILE;
  readonly baseProfileHash: string; readonly scheduleHash: string; readonly maximumRequests: number;
  readonly bindings: readonly Readonly<{ id: string; kind: "pinned-extension"; model: Readonly<Record<string, unknown>>;
    options: Readonly<Record<string, unknown>>; authSourceHash: string; observationHash: string }>[];
  readonly lane: Readonly<{ text: string; viewHash: string }>;
}
export function goalPaidExtensionLaneProfile(input: Readonly<{ baseProfileHash: string; scheduleHash: string; maximumRequests: number;
  bindings: readonly Readonly<{ id: string; model: Readonly<Record<string, unknown>>; options: Readonly<Record<string, unknown>>;
    authSourceHash: string; observation: GoalExtensionObservation }>[]; view: Readonly<{ text: string; viewHash: string }> }>):
  Readonly<{ profile: GoalPaidExtensionLaneProfile; profileHash: string }> {
  if (input.bindings.length !== 1) refuse("SINGLE_EXTENSION_BINDING_REQUIRED");
  if (sha(input.view.text) !== input.view.viewHash) refuse("APPROVAL_VIEW_CHANGED");
  const profile = JSON.parse(JSON.stringify({ schema: GOAL_PAID_EXTENSION_LANE_PROFILE, baseProfileHash: input.baseProfileHash,
    scheduleHash: input.scheduleHash, maximumRequests: input.maximumRequests,
    bindings: input.bindings.map(b => ({ id: b.id, kind: "pinned-extension", model: b.model, options: b.options,
      authSourceHash: b.authSourceHash, observationHash: b.observation.observationHash })),
    lane: { text: input.view.text, viewHash: input.view.viewHash } })) as GoalPaidExtensionLaneProfile;
  deepFreeze(profile);
  return frozen({ profile, profileHash: goalPaidExtensionLaneProfileHash(profile) });
}
function deepFreeze(v: unknown) { if (v && typeof v === "object") { Object.values(v).forEach(deepFreeze); Object.freeze(v); } }
export function isGoalPaidExtensionLaneProfile(value: unknown): value is GoalPaidExtensionLaneProfile {
  return !!value && typeof value === "object" && !types.isProxy(value) && (value as { schema?: unknown }).schema === GOAL_PAID_EXTENSION_LANE_PROFILE;
}
export function goalPaidExtensionLaneProfileHash(value: unknown): string {
  if (!isGoalPaidExtensionLaneProfile(value)) refuse("LANE_PROFILE_REQUIRED");
  const p = value;
  if (!Array.isArray(p.bindings) || p.bindings.length !== 1 || !p.lane || sha(p.lane.text) !== p.lane.viewHash) refuse("LANE_PROFILE_INVALID");
  return goalHash({ schema: p.schema, baseProfileHash: p.baseProfileHash, scheduleHash: p.scheduleHash, maximumRequests: p.maximumRequests,
    bindings: p.bindings, lane: p.lane });
}

/** HN: Root-ledger frame guard lives with the paid lane (factory export surface unchanged). Codes match the factory's. */
function rootFail(code: string): never { throw new Error(`GOAL_NATIVE_FACTORY_${code}`); }
/** HM/HN-H3: pure live-remaining check for extension frames. `used` is the live Root ledger (which already
 * includes this lane's reserved frames); any other spend since the view refuses; remaining must be >= 1. */
export function goalPaidLaneRootRemaining(input: Readonly<{ limit: number | undefined; campaign: number; used: number;
  viewedUsed: number | undefined; laneFrames: number; maximumRequests: number }>): number {
  if (input.viewedUsed === undefined || input.used !== input.viewedUsed + input.laneFrames) rootFail("PAID_GOAL_REQUESTS_CONSUMED_AFTER_VIEW");
  const cap = Math.min(input.limit ?? input.campaign, input.campaign);
  const remaining = Math.min(cap - input.used, input.maximumRequests - input.laneFrames);
  if (!Number.isSafeInteger(remaining) || remaining < 1) rootFail("PAID_ROOT_LEDGER_REMAINING_EXHAUSTED");
  return remaining;
}
/** HN-H3: one extension frame = re-check live remaining, then reserve in the Goal-wide Root ledger
 * BEFORE the call (UNKNOWN consumes; no retry). Refusal before reservation sends nothing. */
export function goalPaidLaneRootFrameGuard(input: Readonly<{ budget: Readonly<{ ceilingSnapshot(): { limit: number | undefined; used: number };
  reservePaidLaneFrame(assertLive?: () => void): Readonly<{ limit: number | undefined; used: number }> }>;
  campaign: number; viewedUsed: number | undefined; maximumRequests: number; assertLive?: () => void }>) {
  let laneFrames = 0;
  return () => {
    const snap = input.budget.ceilingSnapshot();
    goalPaidLaneRootRemaining({ limit: snap.limit, campaign: input.campaign, used: snap.used, viewedUsed: input.viewedUsed,
      laneFrames, maximumRequests: input.maximumRequests });
    const after = input.budget.reservePaidLaneFrame(input.assertLive);
    laneFrames++;
    if (input.viewedUsed === undefined || after.used !== input.viewedUsed + laneFrames) rootFail("PAID_GOAL_REQUESTS_CONSUMED_AFTER_VIEW");
    return laneFrames;
  };
}
