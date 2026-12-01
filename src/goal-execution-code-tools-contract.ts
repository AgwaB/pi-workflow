// V2-only host descriptor and conservative, offline price envelope. Not a grant.
import { createHash } from 'node:crypto';
import { scienceCodeToolsRoles, type ScienceCodeToolsProtocol, type ScienceStructure } from './goal-execution-science-request-plan.js';

export const codeToolsSha256 = (v: Uint8Array | string): string => createHash('sha256').update(v).digest('hex');
export const CODE_TOOLS_IMAGE_ID = 'sha256:81c0aac584c3e136c75a8da272f5d08e45e1f2ae00701fbce768f490dd22164b' as const;
export const CODE_TOOLS_COMMAND_WRAPPER = 'printf "%s\\n" "$2" >&2\n/bin/sh -c "$1"\ncode=$?\nprintf "%s:%s\\n" "$3" "$code" >&2\nexit "$code"';
export const CODE_TOOLS_HELPER_SHA256 = codeToolsSha256(CODE_TOOLS_COMMAND_WRAPPER);
export const CODE_TOOLS_TOOL = Object.freeze({ name: 'sandbox_exec', description: 'Run a shell command inside your isolated role sandbox.',
  parameters: Object.freeze({ type: 'object', additionalProperties: false, required: Object.freeze(['command']),
    properties: Object.freeze({ command: Object.freeze({ type: 'string' }) }) }) });
export const CODE_TOOLS_TOOL_SHA256 = codeToolsSha256(JSON.stringify(CODE_TOOLS_TOOL));
export const CODE_TOOLS_OFFLINE_BINDING = 'code-tools-offline-fixture-v1' as const;
export const CODE_TOOLS_SLOT_MS = 25_000;
export const CODE_TOOLS_TURN_MS = 75_000;
export const CODE_TOOLS_COMMAND_SECONDS = 20;
export const CODE_TOOLS_CONTROL_MS = 2_000;
const keys = (v: unknown, fields: string[]): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k));
const bounded = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

export interface GoalCodeToolsHostSpec {
  readonly binding: typeof CODE_TOOLS_OFFLINE_BINDING;
  readonly helperSha256: string;
  readonly toolSha256: string;
  readonly manifestPath: string;
  readonly candidateRoot: string;
  readonly retention: { readonly scope: 'run-private'; readonly retainDays: number; readonly maxBytes: number };
  /** Conservative effective rates (already max over input x2, cache and tiers), in nano-USD/token. */
  readonly price: { readonly inputNanoUsd: number; readonly outputNanoUsd: number; readonly goalWorkWorstMicros: number };
}

export function parseGoalCodeToolsHostSpec(v: unknown): GoalCodeToolsHostSpec {
  if (!keys(v, ['binding', 'helperSha256', 'toolSha256', 'manifestPath', 'candidateRoot', 'retention', 'price'])
    || v.binding !== CODE_TOOLS_OFFLINE_BINDING || v.helperSha256 !== CODE_TOOLS_HELPER_SHA256 || v.toolSha256 !== CODE_TOOLS_TOOL_SHA256
    || typeof v.manifestPath !== 'string' || typeof v.candidateRoot !== 'string' || v.manifestPath === v.candidateRoot
    || v.manifestPath.startsWith(`${v.candidateRoot}/`)
    || !keys(v.retention, ['scope', 'retainDays', 'maxBytes']) || v.retention.scope !== 'run-private'
    || !bounded(v.retention.retainDays, 1, 365) || !bounded(v.retention.maxBytes, 1, 128 * 1024 * 1024)
    || !keys(v.price, ['inputNanoUsd', 'outputNanoUsd', 'goalWorkWorstMicros'])
    || !bounded(v.price.inputNanoUsd, 1, 1_000_000) || !bounded(v.price.outputNanoUsd, 1, 1_000_000)
    || !bounded(v.price.goalWorkWorstMicros, 1, 1_000_000_000)) throw new Error('GOAL_CODE_TOOLS_HOST_SPEC');
  return Object.freeze({ ...v, retention: Object.freeze({ ...v.retention }), price: Object.freeze({ ...v.price }) }) as unknown as GoalCodeToolsHostSpec;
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
    `Per model turn: ${CODE_TOOLS_TURN_MS / 1000}s; per tool slot: ${CODE_TOOLS_SLOT_MS / 1000}s plus owned cleanup. Context ≤${l.maxContextBytes} bytes / ${l.maxContextTokens} input tokens (includes framing reserve); output ≤${l.maxOutputTokens} tokens.`,
    `Initial context ${l.maxInitialContextBytes} bytes; handoff ${l.maxHandoffBytesPerEdge} bytes/edge; assistant tool message ${l.maxAssistantToolBytes}, tool result ${l.maxToolResultBytes}, role answer ${l.maxRoleOutputBytes} bytes.`,
    'UNKNOWN retains a conservative reservation and stops; unconfirmed cleanup blocks further execution. No real model or paid dispatch is qualified.'];
  if (!spec) return [...lines, 'No sealed storage or price envelope; this plan cannot run.'];
  const p = codeToolsPrice(plan, plan.structure, spec);
  return [...lines, `${plan.retentionRule}: proposed run-private evidence, ${spec.retention.retainDays} days, ${spec.retention.maxBytes} bytes. Only synthetic data in offline validation. A future provider would receive the public task packet and tool results.`,
    `Offline estimate, not an invoice or payment cap: ${p.inputNanoUsd}/${p.outputNanoUsd} nano-USD per input/output token; at most ${p.turnWorstMicros} µUSD per model turn, ${p.runWorstMicros} µUSD per run including Goal work.`];
}
