// V2-only host descriptor and conservative, offline price envelope. Not a grant.
import { createHash } from 'node:crypto';
import { SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES, scienceCodeToolsRoles, type ScienceCodeToolsProtocol, type ScienceStructure } from './goal-execution-science-request-plan.js';

export const codeToolsSha256 = (v: Uint8Array | string): string => createHash('sha256').update(v).digest('hex');
export const CODE_TOOLS_IMAGE_ID = 'sha256:81c0aac584c3e136c75a8da272f5d08e45e1f2ae00701fbce768f490dd22164b' as const;
export const CODE_TOOLS_COMMAND_WRAPPER = 'printf "%s\\n" "$2" >&2\n/bin/sh -c "$1"\ncode=$?\nprintf "%s:%s\\n" "$3" "$code" >&2\nexit "$code"';
export const CODE_TOOLS_HELPER_SHA256 = codeToolsSha256(CODE_TOOLS_COMMAND_WRAPPER);
export const CODE_TOOLS_TOOL = Object.freeze({ name: 'sandbox_exec', description: 'Run a shell command inside your isolated role sandbox.',
  parameters: Object.freeze({ type: 'object', additionalProperties: false, required: Object.freeze(['command']),
    properties: Object.freeze({ command: Object.freeze({ type: 'string' }) }) }) });
export const CODE_TOOLS_TOOL_SHA256 = codeToolsSha256(JSON.stringify(CODE_TOOLS_TOOL));
export const CODE_TOOLS_OFFLINE_BINDING = 'code-tools-offline-fixture-v1' as const;
export const CODE_TOOLS_SLOT_MS = 115_000; // 90 command + 5 CLI grace + 20 setup/verification
export const CODE_TOOLS_TURN_MS = 75_000;
export const CODE_TOOLS_COMMAND_SECONDS = 90;
export const CODE_TOOLS_COMMAND_BYTES = 65_536;
export const codeToolsInline = (limits: { maxToolResultBytes: number }) => limits.maxToolResultBytes === SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES;
export const codeToolsSlotMs = (limits: { maxToolResultBytes: number }) => codeToolsInline(limits) ? CODE_TOOLS_SLOT_MS : 25_000;
export const codeToolsCommandSeconds = (limits: { maxToolResultBytes: number }) => codeToolsInline(limits) ? CODE_TOOLS_COMMAND_SECONDS : 20;
export const CODE_TOOLS_CONTROL_MS = 2_000;
const keys = (v: unknown, fields: string[]): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k));
const bounded = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

/** The ONE live binding admitted for paid v2 execution: the parent-run fixed qualification
 * (docs/qualification/QUALIFICATION-20261202.json, sha256 below). Any other pin, identity, model or
 * qualification document is refused everywhere a host spec is parsed. Effort/maxTokens are NOT part of the
 * qualification; they are sealed per table and re-checked against the live DTO. */
export const CODE_TOOLS_ANTHROPIC_BINDING = 'code-tools-anthropic-extension-v1' as const;
export const CODE_TOOLS_QUALIFIED_ANTHROPIC = Object.freeze({
  sha256: '7f7fefc4f189270ae5e99d37adef458db706a33cf55e5808e0e7860907e90e79',
  name: '@cortexkit/pi-anthropic-auth', version: '2.6.0',
  identityHash: '89e3b46dea3effc0869555221bcb8029f24a6137aa468aa7ff9d9a5a63165ed1',
  providerId: 'anthropic', api: 'cortexkit-anthropic-messages', model: 'claude-sonnet-5-5' });
export const CODE_TOOLS_QUALIFICATION_DOCUMENT = 'docs/qualification/QUALIFICATION-20261202.json' as const;
export type GoalCodeToolsQualification = typeof CODE_TOOLS_QUALIFIED_ANTHROPIC;
/** Live model turn wall cap (high effort final answers stream for minutes); the fixture keeps 75 s. */
export const CODE_TOOLS_LIVE_TURN_MS = 600_000;
export const codeToolsTurnMs = (spec: { readonly binding: string }) => spec.binding === CODE_TOOLS_ANTHROPIC_BINDING ? CODE_TOOLS_LIVE_TURN_MS : CODE_TOOLS_TURN_MS;
const QUALIFICATION_KEYS = ['sha256', 'name', 'version', 'identityHash', 'providerId', 'api', 'model'];
export function isCodeToolsLiveSpec(spec: unknown): boolean {
  return !!spec && typeof spec === 'object' && (spec as { binding?: unknown }).binding === CODE_TOOLS_ANTHROPIC_BINDING
    && keys((spec as { qualification?: unknown }).qualification, QUALIFICATION_KEYS)
    && QUALIFICATION_KEYS.every(k => (spec as { qualification: Record<string, unknown> }).qualification[k] === (CODE_TOOLS_QUALIFIED_ANTHROPIC as Record<string, unknown>)[k]);
}
/** Throws unless the spec is the one qualified live binding (exact qualification identity). */
export function assertCodeToolsLiveSpec(spec: unknown): asserts spec is GoalCodeToolsHostSpec {
  if (!isCodeToolsLiveSpec(spec)) throw new Error('GOAL_CODE_TOOLS_LIVE_BINDING_NOT_QUALIFIED');
}
/** Live provenance (describe-only observation) must equal the qualified pin/identity/model exactly. */
export function codeToolsProvenanceQualified(provenance: unknown, modelId: unknown): boolean {
  const p = provenance as Record<string, unknown> | null, q = CODE_TOOLS_QUALIFIED_ANTHROPIC;
  return !!p && typeof p === 'object' && p.name === q.name && p.version === q.version && p.identityHash === q.identityHash
    && p.providerId === q.providerId && p.api === q.api && modelId === q.model;
}

export interface GoalCodeToolsHostSpec {
  readonly binding: typeof CODE_TOOLS_OFFLINE_BINDING | typeof CODE_TOOLS_ANTHROPIC_BINDING;
  /** Present exactly for the live binding: the qualified identity (never for the fixture). */
  readonly qualification?: GoalCodeToolsQualification;
  readonly helperSha256: string;
  readonly toolSha256: string;
  readonly manifestPath: string;
  readonly candidateRoot: string;
  readonly retention: { readonly scope: 'run-private'; readonly retainDays: number; readonly maxBytes: number };
  /** Conservative effective rates (already max over input x2, cache and tiers), in nano-USD/token. */
  readonly price: { readonly inputNanoUsd: number; readonly outputNanoUsd: number; readonly goalWorkWorstMicros: number };
}

export function parseGoalCodeToolsHostSpec(v: unknown): GoalCodeToolsHostSpec {
  const live = !!v && typeof v === 'object' && (v as { binding?: unknown }).binding === CODE_TOOLS_ANTHROPIC_BINDING;
  if (!keys(v, ['binding', 'helperSha256', 'toolSha256', 'manifestPath', 'candidateRoot', 'retention', 'price', ...(live ? ['qualification'] : [])])
    || (live ? !isCodeToolsLiveSpec(v) : v.binding !== CODE_TOOLS_OFFLINE_BINDING) || v.helperSha256 !== CODE_TOOLS_HELPER_SHA256 || v.toolSha256 !== CODE_TOOLS_TOOL_SHA256
    || typeof v.manifestPath !== 'string' || typeof v.candidateRoot !== 'string' || v.manifestPath === v.candidateRoot
    || v.manifestPath.startsWith(`${v.candidateRoot}/`)
    || !keys(v.retention, ['scope', 'retainDays', 'maxBytes']) || v.retention.scope !== 'run-private'
    || !bounded(v.retention.retainDays, 1, 365) || !bounded(v.retention.maxBytes, 1, 256 * 1024 * 1024)
    || !keys(v.price, ['inputNanoUsd', 'outputNanoUsd', 'goalWorkWorstMicros'])
    || !bounded(v.price.inputNanoUsd, 1, 1_000_000) || !bounded(v.price.outputNanoUsd, 1, 1_000_000)
    || !bounded(v.price.goalWorkWorstMicros, 1, 1_000_000_000)) throw new Error('GOAL_CODE_TOOLS_HOST_SPEC');
  return Object.freeze({ ...v, retention: Object.freeze({ ...v.retention }), price: Object.freeze({ ...v.price }),
    ...(live ? { qualification: Object.freeze({ ...(v.qualification as object) }) } : {}) }) as unknown as GoalCodeToolsHostSpec;
}

export function codeToolsPrice(protocol: ScienceCodeToolsProtocol, structure: ScienceStructure, spec: GoalCodeToolsHostSpec) {
  const { maxContextTokens, maxOutputTokens } = protocol.limits;
  const { inputNanoUsd, outputNanoUsd, goalWorkWorstMicros } = spec.price;
  const turnWorstMicros = Math.ceil((maxContextTokens * inputNanoUsd + maxOutputTokens * outputNanoUsd) / 1000);
  const trialWorstMicros = scienceCodeToolsRoles(structure).reduce((n, role) => n + role.maxModelTurns, 0) * turnWorstMicros;
  return Object.freeze({ ...spec.price, turnWorstMicros, trialWorstMicros, runWorstMicros: trialWorstMicros + goalWorkWorstMicros });
}

export function codeToolsConsentLines(plan: ScienceCodeToolsProtocol & { structure: ScienceStructure }, spec?: GoalCodeToolsHostSpec): string[] {
  const roles = scienceCodeToolsRoles(plan.structure), l = plan.limits;
  const lines = [`B30: 30 tool slots per trial, at most ${roles.reduce((n, r) => n + r.maxModelTurns, 0)} model turns. No retry or slot transfer.`,
    `Roles (tool slots / model turns): ${roles.map(r => `${r.role} ${r.toolSlots}/${r.maxModelTurns}`).join(', ')}.`,
    `Only sandbox_exec(command), one call per turn; each role has a separate local Docker container. No network, /src read-only, /tmp 64 MiB, 1 CPU, 512 MiB, 128 PIDs, UID 65534.`,
    `Per model turn: ${(spec ? codeToolsTurnMs(spec) : CODE_TOOLS_TURN_MS) / 1000}s; per tool slot: ${codeToolsSlotMs(l) / 1000}s plus owned cleanup (${codeToolsCommandSeconds(l)}s command). Context ≤${l.maxContextBytes} bytes / ${l.maxContextTokens} input tokens (includes framing reserve); output ≤${l.maxOutputTokens} tokens.`,
    `Initial context ${l.maxInitialContextBytes} bytes; handoff ${l.maxHandoffBytesPerEdge} bytes/edge; assistant tool message ${l.maxAssistantToolBytes}, tool result ${l.maxToolResultBytes}, role answer ${l.maxRoleOutputBytes} bytes.`,
    spec && isCodeToolsLiveSpec(spec)
      ? `UNKNOWN retains a conservative reservation and stops; unconfirmed cleanup blocks further execution. Paid binding: ${spec.qualification!.name}@${spec.qualification!.version} (identity ${spec.qualification!.identityHash.slice(0, 12)}) ${spec.qualification!.model}, qualified by ${spec.qualification!.sha256.slice(0, 12)}; counted once per SDK stream call (provider-internal retries are not visible).`
      : 'UNKNOWN retains a conservative reservation and stops; unconfirmed cleanup blocks further execution. No real model or paid dispatch is qualified.'];
  if (!spec) return [...lines, 'No sealed storage or price envelope; this plan cannot run.'];
  const p = codeToolsPrice(plan, plan.structure, spec);
  if (isCodeToolsLiveSpec(spec)) return [...lines, `${plan.retentionRule}: run-private evidence, ${spec.retention.retainDays} days, ${spec.retention.maxBytes} bytes (hidden thinking blocks are replayed but stored only as digests). The provider receives the public task packet, the commands and the tool results.`,
    `Estimate, not an invoice or payment cap: ${p.inputNanoUsd}/${p.outputNanoUsd} nano-USD per input/output token; at most ${p.turnWorstMicros} µUSD per model turn, ${p.runWorstMicros} µUSD per run including Goal work.`];
  return [...lines, `${plan.retentionRule}: proposed run-private evidence, ${spec.retention.retainDays} days, ${spec.retention.maxBytes} bytes. Only synthetic data in offline validation. A future provider would receive the public task packet and tool results.`,
    `Offline estimate, not an invoice or payment cap: ${p.inputNanoUsd}/${p.outputNanoUsd} nano-USD per input/output token; at most ${p.turnWorstMicros} µUSD per model turn, ${p.runWorstMicros} µUSD per run including Goal work.`];
}

/** Reads the parent-run qualification document (bytes only; no credentials) and confirms it is the allowlisted,
 * successful 3-turn tool round trip for exactly the qualified pin/identity/model. Used by the launcher check and
 * tests; the runtime gate compares the sealed spec and the live provenance with the same allowlist. */
export function verifyCodeToolsQualificationDocument(bytes: Uint8Array): GoalCodeToolsQualification {
  const fail = (): never => { throw new Error('GOAL_CODE_TOOLS_QUALIFICATION_DOCUMENT'); };
  if (codeToolsSha256(bytes) !== CODE_TOOLS_QUALIFIED_ANTHROPIC.sha256) fail();
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Record<string, unknown>;
  const turns = doc.turns as Record<string, unknown>[] | undefined;
  if (doc.schema !== 'code-tools-binding-qualification-v1' || doc.status !== 'qualified' || doc.qualified !== true || doc.stage !== 'complete'
    || doc.streamCalls !== 3 || doc.cleanup !== 'confirmed' || doc.model !== CODE_TOOLS_QUALIFIED_ANTHROPIC.model
    || !Array.isArray(turns) || turns.length !== 3) fail();
  for (const turn of turns!) {
    const wire = turn.wire as { provenance?: unknown; status?: unknown } | undefined;
    if (turn.disposition !== 'known' || wire?.status !== 'completed' || !codeToolsProvenanceQualified(wire.provenance, doc.model)) fail();
  }
  return CODE_TOOLS_QUALIFIED_ANTHROPIC;
}
