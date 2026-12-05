// Deterministic scientific request-plan compiler (DATA only). It maps (task, profile, structure, repetition) cells to
// ordered request frames whose prompts are derived byte-exactly from frozen task-definition bytes. It never calls a
// model, the network or credentials, and never clamps, samples or drops cells: the whole table compiles or the whole
// table is refused. A separately approved "smoke" plan (1 cell, 2 requests) is labelled non-scientific and is
// excluded from the result table.
import { createHash } from 'node:crypto';

export type ScienceStructure = 'S0' | 'M0' | 'FR' | 'CP';
export const SCIENCE_STRUCTURES: readonly ScienceStructure[] = ['S0', 'M0', 'FR', 'CP'];

/** Frozen bytes supplied by the caller; the compiler verifies every sha256 before use. */
export interface ScienceFrozenSource { readonly path: string; readonly sha256: string; readonly bytes: Uint8Array }

export type ScienceTaskDefinition =
  /** 07h convention (runtime/run.py candidate()): prompt = header + packet file bytes without its single final LF. */
  | { readonly id: string; readonly kind: 'code-packet'; readonly packetPath: string }
  /** revision-d public files, embedded verbatim as canonical JSON {path:text} (sorted keys); framing is declared here. */
  | { readonly id: string; readonly kind: 'file-bundle'; readonly paths: readonly string[] };

export interface ScienceProfile { readonly id: string; readonly provider: string; readonly model: string; readonly effort: string }

/** Requests per role, in dispatch order. Same allocation for every cell of a structure (fairness). */
export type ScienceRoleAllocation = readonly { readonly role: string; readonly requests: number; readonly handoffsFrom: readonly string[] }[];

export interface ScienceBudget {
  readonly requestLimit: number; readonly generationLimit: number;
  readonly requestsUsed: number | 'UNKNOWN'; readonly generationsUsed: number | 'UNKNOWN';
  readonly goalHeadroomRequests: number; readonly plannedGenerations: number;
}

export interface ScienceRefusal { readonly ok: false; readonly code: string; readonly detail: string; readonly required?: number; readonly available?: number }

export interface SciencePromptFrame {
  readonly kind: 'initial' | 'handoff-template' | 'continuation';
  readonly text?: string; readonly sha256?: string; readonly bytes?: number;
  readonly placeholders?: readonly string[];
  readonly sources: readonly { readonly path: string; readonly sha256: string }[];
  readonly framingId: string;
}

export interface ScienceRequestFrame {
  readonly index: number; readonly trialId: string; readonly cellId: string; readonly repetition: number;
  readonly role: string; readonly roleRequest: number; readonly profileId: string; readonly provider: string;
  readonly model: string; readonly effort: string; readonly taskId: string; readonly structure: ScienceStructure;
  readonly prompt: SciencePromptFrame;
}

export interface ScienceRequestPlan {
  readonly ok: true; readonly schema: 'science-request-plan-v1';
  readonly label: 'scientific' | 'smoke-non-scientific';
  readonly scientific: boolean; readonly includedInResultTable: boolean; readonly approvalId: string;
  readonly cells: readonly string[]; readonly trialOrder: readonly string[];
  readonly totals: { readonly cells: number; readonly trials: number; readonly requests: number; readonly generations: number };
  /** EM-F2: no volatile used count (it would break the approval snapshot); paid frame 0 rechecks used+planned+headroom<=limit. */
  readonly budgetCheck: { readonly planned: number; readonly headroom: number; readonly limit: number };
  readonly limits: { readonly maxPromptBytes: number; readonly maxHandoffBytesPerEdge?: number };
  readonly frames: readonly ScienceRequestFrame[];
  /** IO: present only on a scientific shard of a larger sealed table (see goal-execution-science-shard-table). */
  readonly shard?: ScienceShardBinding;
  /** JX: present only when sealed (scientific plans); absent = a refusal stays UNKNOWN. */
  readonly refusalOutcomeRule?: typeof SCIENCE_REFUSAL_OUTCOME_RULE;
  /** A9: present only when sealed (scientific plans); absent = no model text on disk. */
  readonly answerTextRetention?: typeof SCIENCE_ANSWER_TEXT_RETENTION;
  readonly planSha256: string;
}

/** IO: binds one per-run shard plan to a whole sealed table. The shard runs ONE global repetition
 * (trial ids end with #r<repetition>), so a cell's repetitions are spread over different runs. */
export interface ScienceShardBinding {
  readonly tableId: string; readonly tableSha256: string;
  readonly index: number; readonly count: number; readonly repetition: number;
}

export const SCIENCE_FRAMING_ID = 'pwf-actor-task-packet-v1';
/** JX (a5 design change): neutral handoff label. v1 labels each prior answer "Handoff from <role> (verbatim):"; v2 labels it
 * "Answer from <role>:" (no "verbatim"/"handoff" wording). The inserted text is the prior frame's final answer text only. */
export const SCIENCE_FRAMING_ID_V2 = 'pwf-actor-task-packet-v2';
export type ScienceHandoffFraming = 'verbatim-v1' | 'neutral-v2';
/** JX: sealed provider-refusal trial outcome rule (a known refusal ends its trial as 'provider-refusal'; the shard goes on). */
export const SCIENCE_REFUSAL_OUTCOME_RULE = 'trial-provider-refusal-v1' as const;
/** A9: sealed opt-in: keep the raw text of every known paid frame (goal-paid-text) for post-hoc scoring. */
export const SCIENCE_ANSWER_TEXT_RETENTION = 'goal-paid-text-v1' as const;
const SMOKE_PREFIX = 'smoke:';

const sha = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const refuse = (code: string, detail: string, required?: number, available?: number): ScienceRefusal =>
  ({ ok: false, code, detail, ...(required === undefined ? {} : { required }), ...(available === undefined ? {} : { available }) });

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('non-finite');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).filter(key => object[key] !== undefined).sort()
    .map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
}

/** Built-in role allocations: the first-request lower bound of FAIRNESS.md (S0=1, M0=3, FR=4, CP=2). */
export const SCIENCE_MINIMUM_ALLOCATION: Readonly<Record<ScienceStructure, ScienceRoleAllocation>> = {
  S0: [{ role: 'solver', requests: 1, handoffsFrom: [] }],
  M0: [{ role: 'solver-a', requests: 1, handoffsFrom: [] }, { role: 'solver-b', requests: 1, handoffsFrom: [] },
    { role: 'merger', requests: 1, handoffsFrom: ['solver-a', 'solver-b'] }],
  FR: [{ role: 'planner', requests: 1, handoffsFrom: [] }, { role: 'worker-a', requests: 1, handoffsFrom: ['planner'] },
    { role: 'worker-b', requests: 1, handoffsFrom: ['planner'] }, { role: 'merger', requests: 1, handoffsFrom: ['worker-a', 'worker-b'] }],
  CP: [{ role: 'producer', requests: 1, handoffsFrom: [] }, { role: 'challenger', requests: 1, handoffsFrom: ['producer'] }],
};

const decoder = new TextDecoder('utf-8', { fatal: true });

interface Packet { readonly text: string; readonly sources: readonly { path: string; sha256: string }[] }

function buildPacket(task: ScienceTaskDefinition, sources: ReadonlyMap<string, ScienceFrozenSource>): Packet | ScienceRefusal {
  const need = task.kind === 'code-packet' ? [task.packetPath] : [...task.paths];
  if (need.length === 0 || new Set(need).size !== need.length) return refuse('task-definition', `task ${task.id}: empty or duplicate paths`);
  const used: { path: string; sha256: string }[] = [];
  const texts: Record<string, string> = {};
  for (const path of need) {
    const source = sources.get(path);
    if (!source) return refuse('source-missing', `task ${task.id}: ${path}`);
    if (sha(source.bytes) !== source.sha256) return refuse('source-hash-mismatch', `task ${task.id}: ${path}`);
    try { texts[path] = decoder.decode(source.bytes); } catch { return refuse('source-not-utf8', `task ${task.id}: ${path}`); }
    used.push({ path, sha256: source.sha256 });
  }
  if (task.kind === 'code-packet') {
    const text = texts[task.packetPath]!;
    if (!text.endsWith('\n') || text.endsWith('\n\n')) return refuse('task-definition', `task ${task.id}: packet must end with exactly one LF`);
    return { text: text.slice(0, -1), sources: used };
  }
  return { text: canonical({ files: texts }), sources: used };
}

function header(role: string): string { return `PWF-ACTOR: ${role}\n\nTask packet (JSON):\n`; }

function promptFor(role: string, handoffs: readonly string[], packet: Packet, framing: ScienceHandoffFraming = 'verbatim-v1'): SciencePromptFrame {
  const base = header(role) + packet.text;
  const framingId = framing === 'neutral-v2' ? SCIENCE_FRAMING_ID_V2 : SCIENCE_FRAMING_ID;
  if (handoffs.length === 0) {
    const bytes = new TextEncoder().encode(base);
    return { kind: 'initial', text: base, sha256: sha(bytes), bytes: bytes.length, sources: packet.sources, framingId };
  }
  const placeholders = handoffs.map(from => `{{HANDOFF:${from}}}`);
  const label = (from: string) => framing === 'neutral-v2' ? `Answer from ${from}:` : `Handoff from ${from} (verbatim):`;
  const text = base + handoffs.map((from, i) => `\n\n${label(from)}\n${placeholders[i]}`).join('');
  const bytes = new TextEncoder().encode(text);
  return { kind: 'handoff-template', text, sha256: sha(bytes), bytes: bytes.length, placeholders, sources: packet.sources, framingId };
}

/** xorshift32 + Fisher-Yates, one shuffle per repetition over the canonical cell order. */
function order(cells: readonly string[], repetitions: number, seed: number): string[] {
  let state = (seed >>> 0) || 1;
  const next = (): number => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state; };
  const out: string[] = [];
  for (let repetition = 1; repetition <= repetitions; repetition++) {
    const deck = [...cells];
    for (let i = deck.length - 1; i > 0; i--) { const j = next() % (i + 1); [deck[i], deck[j]] = [deck[j]!, deck[i]!]; }
    out.push(...deck.map(cell => `${cell}#r${repetition}`));
  }
  return out;
}

const isCount = (value: unknown, min = 0): value is number => Number.isSafeInteger(value) && (value as number) >= min;

export interface ScienceCompileInput {
  readonly approvalId: string;
  readonly mode: 'scientific' | 'smoke';
  readonly profiles: readonly ScienceProfile[];
  readonly tasks: readonly ScienceTaskDefinition[];
  readonly structures: readonly ScienceStructure[];
  readonly repetitions: number;
  readonly allocation?: Partial<Record<ScienceStructure, ScienceRoleAllocation>>;
  readonly sources: readonly ScienceFrozenSource[];
  readonly budget: ScienceBudget;
  readonly seed: number;
  readonly maxPromptBytes: number;
  /** Optional worst-case handoff bytes per edge; filled templates must also fit maxPromptBytes. */
  readonly maxHandoffBytesPerEdge?: number;
  /** IO: optional scientific shard binding; requires repetitions=1 and mode=scientific. */
  readonly shard?: ScienceShardBinding;
  /** JX: handoff label framing (absent = 'verbatim-v1', unchanged prompts). */
  readonly handoffFraming?: ScienceHandoffFraming;
  /** JX: seal the provider-refusal trial outcome rule (scientific only). */
  readonly refusalOutcomeRule?: typeof SCIENCE_REFUSAL_OUTCOME_RULE;
  /** A9: seal answer-text retention (scientific only). */
  readonly answerTextRetention?: typeof SCIENCE_ANSWER_TEXT_RETENTION;
}

/** IO: shape check shared with the paid runner gate. */
export function isScienceShardBinding(value: unknown): value is ScienceShardBinding {
  const v = value as Partial<ScienceShardBinding> | null;
  return !!v && typeof v === 'object' && typeof v.tableId === 'string' && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(v.tableId)
    && typeof v.tableSha256 === 'string' && /^[a-f0-9]{64}$/.test(v.tableSha256)
    && isCount(v.count, 1) && isCount(v.index, 1) && v.index <= v.count && isCount(v.repetition, 1);
}

export function compileScienceRequestPlanV1(input: ScienceCompileInput): ScienceRequestPlan | ScienceRefusal {
  const smoke = input.mode === 'smoke';
  if (input.mode !== 'scientific' && !smoke) return refuse('mode', 'unknown mode');
  if (typeof input.approvalId !== 'string' || input.approvalId.length === 0) return refuse('approval', 'approvalId required');
  if (smoke !== input.approvalId.startsWith(SMOKE_PREFIX)) return refuse('approval', 'smoke plans need a separate smoke: approval id and scientific plans may not use one');
  const framing: ScienceHandoffFraming = input.handoffFraming ?? 'verbatim-v1';
  if (framing !== 'verbatim-v1' && framing !== 'neutral-v2') return refuse('framing', 'unknown handoffFraming');
  if (input.refusalOutcomeRule !== undefined && (smoke || input.refusalOutcomeRule !== SCIENCE_REFUSAL_OUTCOME_RULE))
    return refuse('refusal-rule', `refusalOutcomeRule must be ${SCIENCE_REFUSAL_OUTCOME_RULE} on a scientific plan`);
  if (input.answerTextRetention !== undefined && (smoke || input.answerTextRetention !== SCIENCE_ANSWER_TEXT_RETENTION))
    return refuse('answer-retention', `answerTextRetention must be ${SCIENCE_ANSWER_TEXT_RETENTION} on a scientific plan`);
  if (input.shard !== undefined && (smoke || !isScienceShardBinding(input.shard) || input.repetitions !== 1))
    return refuse('shard', 'shard binding needs a scientific plan, repetitions=1 and a valid table/index/repetition');
  if (!isCount(input.repetitions, 1) || !isCount(input.seed) || !isCount(input.maxPromptBytes, 1)
    || (input.maxHandoffBytesPerEdge !== undefined && !isCount(input.maxHandoffBytesPerEdge))) return refuse('table', 'invalid repetitions/seed/maxPromptBytes');
  const ids = (list: readonly { id: string }[]): boolean => list.length > 0 && new Set(list.map(item => item.id)).size === list.length
    && list.every(item => /^[a-z0-9][a-z0-9.-]*$/.test(item.id));
  if (!ids(input.profiles) || !ids(input.tasks)) return refuse('table', 'profiles/tasks must be non-empty with unique safe ids');
  if (input.structures.length === 0 || new Set(input.structures).size !== input.structures.length
    || input.structures.some(structure => !SCIENCE_STRUCTURES.includes(structure))) return refuse('table', 'invalid structures');
  const allocation: Partial<Record<ScienceStructure, ScienceRoleAllocation>> = {};
  for (const structure of input.structures) {
    const roles = input.allocation?.[structure] ?? SCIENCE_MINIMUM_ALLOCATION[structure];
    const seen = new Set<string>();
    for (const role of roles) {
      if (!/^[a-z][a-z-]*$/.test(role.role) || seen.has(role.role) || !isCount(role.requests, 1)
        || role.handoffsFrom.some(from => !seen.has(from))) return refuse('allocation', `${structure}: invalid role ${role.role}`);
      seen.add(role.role);
    }
    if (roles.length !== SCIENCE_MINIMUM_ALLOCATION[structure].length) return refuse('allocation', `${structure}: agent count differs from structure definition`);
    allocation[structure] = roles;
  }
  const sources = new Map<string, ScienceFrozenSource>();
  for (const source of input.sources) {
    if (sources.has(source.path)) return refuse('source-duplicate', source.path);
    sources.set(source.path, source);
  }
  const packets = new Map<string, Packet>();
  for (const task of input.tasks) {
    const packet = buildPacket(task, sources);
    if ('ok' in packet) return packet;
    packets.set(task.id, packet);
  }
  // Whole factorial in canonical order; nothing is selected, clamped or sampled.
  const cells: { id: string; profile: ScienceProfile; task: string; structure: ScienceStructure }[] = [];
  for (const profile of input.profiles) for (const task of input.tasks) for (const structure of input.structures)
    cells.push({ id: `${profile.id}/${task.id}/${structure}`, profile, task: task.id, structure });
  const perTrial = (structure: ScienceStructure): number => allocation[structure]!.reduce((sum, role) => sum + role.requests, 0);
  const planned = cells.reduce((sum, cell) => sum + perTrial(cell.structure), 0) * input.repetitions;
  if (smoke && (cells.length !== 1 || input.repetitions !== 1 || planned !== 2)) return refuse('smoke-shape', 'smoke plan must be exactly 1 cell, 1 repetition, 2 requests', 2, planned);
  const budget = input.budget;
  if (budget.requestsUsed === 'UNKNOWN' || budget.generationsUsed === 'UNKNOWN') return refuse('budget-unknown', 'settled used requests/generations are UNKNOWN; refuse whole table');
  if (!isCount(budget.requestLimit) || !isCount(budget.generationLimit) || !isCount(budget.requestsUsed) || !isCount(budget.generationsUsed)
    || !isCount(budget.goalHeadroomRequests) || !isCount(budget.plannedGenerations, 1)) return refuse('budget', 'invalid budget numbers');
  const required = budget.requestsUsed + planned + budget.goalHeadroomRequests;
  if (required > budget.requestLimit) return refuse('requests-exceed', `whole table needs ${planned} requests (+used ${budget.requestsUsed}, headroom ${budget.goalHeadroomRequests}); no clamp or selection`, required, budget.requestLimit);
  const generations = budget.generationsUsed + budget.plannedGenerations;
  if (generations > budget.generationLimit) return refuse('generations-exceed', 'generation limit exceeded', generations, budget.generationLimit);
  const byId = new Map(cells.map(cell => [cell.id, cell]));
  const trialOrder = order(cells.map(cell => cell.id), input.repetitions, input.seed)
    .map(trial => input.shard === undefined ? trial : trial.replace(/#r1$/, `#r${input.shard.repetition}`));
  const frames: ScienceRequestFrame[] = [];
  for (const trialId of trialOrder) {
    const [cellId, rep] = trialId.split('#r') as [string, string];
    const cell = byId.get(cellId)!;
    const packet = packets.get(cell.task)!;
    for (const role of allocation[cell.structure]!) {
      for (let request = 1; request <= role.requests; request++) {
        let prompt: SciencePromptFrame;
        if (request === 1) {
          prompt = promptFor(role.role, role.handoffsFrom, packet, framing);
          const placeholderBytes = (prompt.placeholders ?? []).reduce((sum, p) => sum + p.length, 0);
          const worst = prompt.bytes! - placeholderBytes + (prompt.placeholders?.length ?? 0) * (input.maxHandoffBytesPerEdge ?? 0);
          if (worst > input.maxPromptBytes) return refuse('prompt-too-large', `${cell.task}/${role.role}: worst-case ${worst} bytes incl. handoffs; no truncation`, worst, input.maxPromptBytes);
          if (prompt.bytes! > input.maxPromptBytes) return refuse('prompt-too-large', `${cell.task}/${role.role}: ${prompt.bytes} bytes; no truncation`, prompt.bytes, input.maxPromptBytes);
        } else prompt = { kind: 'continuation', sources: packet.sources, framingId: framing === 'neutral-v2' ? SCIENCE_FRAMING_ID_V2 : SCIENCE_FRAMING_ID };
        frames.push({ index: frames.length, trialId, cellId, repetition: Number(rep), role: role.role, roleRequest: request,
          profileId: cell.profile.id, provider: cell.profile.provider, model: cell.profile.model, effort: cell.profile.effort,
          taskId: cell.task, structure: cell.structure, prompt });
      }
    }
  }
  if (frames.length !== planned) return refuse('internal', 'frame count drift');
  const body = {
    ok: true as const, schema: 'science-request-plan-v1' as const,
    label: smoke ? 'smoke-non-scientific' as const : 'scientific' as const,
    scientific: !smoke, includedInResultTable: !smoke, approvalId: input.approvalId,
    cells: cells.map(cell => cell.id), trialOrder,
    totals: { cells: cells.length, trials: trialOrder.length, requests: planned, generations: budget.plannedGenerations },
    budgetCheck: { planned, headroom: budget.goalHeadroomRequests, limit: budget.requestLimit },
    // EN-F5: prompt/handoff byte limits are sealed so the driver re-checks filled prompts.
    limits: { maxPromptBytes: input.maxPromptBytes, ...(input.maxHandoffBytesPerEdge === undefined ? {} : { maxHandoffBytesPerEdge: input.maxHandoffBytesPerEdge }) },
    frames,
    ...(input.shard === undefined ? {} : { shard: { tableId: input.shard.tableId, tableSha256: input.shard.tableSha256,
      index: input.shard.index, count: input.shard.count, repetition: input.shard.repetition } }),
    ...(input.refusalOutcomeRule === undefined ? {} : { refusalOutcomeRule: input.refusalOutcomeRule }),
    ...(input.answerTextRetention === undefined ? {} : { answerTextRetention: input.answerTextRetention }),
  };
  return { ...body, planSha256: sha(canonical(body)) };
}

// Opt-in DATA protocol. No v2 declaration, role, prompt or budget is passed through the v1 compiler.
export const SCIENCE_CODE_TOOLS_KIND = 'code-tools-v1' as const;
export const SCIENCE_CODE_TOOLS_REQUEST_CEILING = 80;
export const SCIENCE_CODE_TOOLS_SLOTS = 30;
export const SCIENCE_CODE_TOOLS_B100_SLOTS = 100;
export const SCIENCE_CODE_TOOLS_B100_REQUEST_CEILING = 150;
export const SCIENCE_CODE_TOOLS_B100_JOB_MS = 4 * 60 * 60 * 1000;
export const SCIENCE_CODE_TOOLS_WATCHDOG_GRACE_MS = 15 * 60 * 1000;
export const SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES = 16 * 1024 * 1024;
export const SCIENCE_CODE_TOOLS_B100_STOP_LINE_USD = 120;
/** Owner-approved stop line for the three-trial B100 rerun (code-main-07h-b100-02). */
export const SCIENCE_CODE_TOOLS_B100_RERUN_STOP_LINE_USD = 40;
export const SCIENCE_CODE_TOOLS_RESULT_RULE = 'code-tools-trial-terminal-v1' as const;
export const SCIENCE_CODE_TOOLS_RETENTION_RULE = 'goal-paid-tools-v1' as const;
export const SCIENCE_CODE_TOOLS_DOCKER_CONTRACT = '07h-claude-v1-docker-v1' as const;

/** Opt-in pre-dispatch context guard for B100 plans: the previous request's provider-reported tokens plus new bytes. */
export const SCIENCE_CODE_TOOLS_USAGE_DELTA = 'usage-delta-v1' as const;
/** Retired for new runs (its lane hook trusted the frame's SDK-wire figure instead of bounding the provider body); still parsed
 * so the consumed b100-02 kit keeps its plan hash. v2 bounds every provider body in the lane hook and is allowed on inline plans. */
export const SCIENCE_CODE_TOOLS_USAGE_DELTA_V2 = 'usage-delta-v2' as const;
/** Fixed token margin added to the usage-delta figure (tokenization variance, framing changes between two requests). */
export const SCIENCE_CODE_TOOLS_USAGE_DELTA_RESERVE_TOKENS = 32_768;

export interface ScienceCodeToolsLimits {
  /** Absent on historical B30 plans, preserving their canonical hashes. */
  readonly toolBudget?: 100;
  /** Absent on plans before the B100 rerun (whole wire counted 1 byte = 1 token plus framingReserveBytes), preserving their hashes. */
  readonly contextEstimate?: typeof SCIENCE_CODE_TOOLS_USAGE_DELTA | typeof SCIENCE_CODE_TOOLS_USAGE_DELTA_V2;
  readonly maxInitialContextBytes: number; readonly maxContextBytes: number; readonly maxContextTokens: number;
  readonly maxHandoffBytesPerEdge: number; readonly maxAssistantToolBytes: number; readonly maxToolResultBytes: number;
  readonly framingReserveBytes: number; readonly maxOutputTokens: number; readonly maxRoleOutputBytes: number;
}
export interface ScienceCodeToolsProtocol {
  readonly kind: typeof SCIENCE_CODE_TOOLS_KIND;
  readonly limits: ScienceCodeToolsLimits;
  /** Terminal roles only hand off text; final text alone is extracted. Format/refusal/invalid/unknown are distinct. */
  readonly resultRule: typeof SCIENCE_CODE_TOOLS_RESULT_RULE;
  /** Per-turn intent, receipt/context and exact/prefix blobs; no automatic replay. */
  readonly retentionRule: typeof SCIENCE_CODE_TOOLS_RETENTION_RULE;
}
export interface ScienceCodeToolsTask {
  readonly id: string; readonly kind: 'code-packet';
  readonly packetPath: string; readonly packetSha256: string;
  readonly answerSchemaPath: string; readonly answerSchemaSha256: string;
  readonly candidateManifestSha256: string;
}
export interface ScienceCodeToolsRole {
  readonly role: string; readonly handoffsFrom: readonly string[]; readonly toolSlots: number; readonly maxModelTurns: number;
}
export interface ScienceCodeToolsCompileInput extends ScienceCodeToolsProtocol {
  readonly approvalId: string; readonly structure: ScienceStructure; readonly profile: ScienceProfile;
  readonly task: ScienceCodeToolsTask; readonly sources: readonly ScienceFrozenSource[]; readonly budget: ScienceBudget;
  readonly shard?: ScienceShardBinding;
}
export interface ScienceCodeToolsPlan extends ScienceCodeToolsProtocol {
  readonly ok: true; readonly schema: 'science-request-plan-v2'; readonly approvalId: string;
  readonly trialId: string; readonly cellId: string; readonly structure: ScienceStructure;
  readonly task: ScienceCodeToolsTask; readonly profile: ScienceProfile;
  readonly finalRole: string; readonly tool: 'sandbox_exec'; readonly dockerContract: typeof SCIENCE_CODE_TOOLS_DOCKER_CONTRACT;
  readonly frames: readonly (ScienceCodeToolsRole & { readonly index: number; readonly limits: ScienceCodeToolsLimits; readonly prompt: SciencePromptFrame })[];
  readonly totals: { readonly cells: 1; readonly trials: 1; readonly roleFrames: number; readonly toolSlots: number;
    readonly maxModelTurns: number; readonly requests: number; readonly generations: number };
  readonly budgetCheck: ScienceRequestPlan['budgetCheck']; readonly shard?: ScienceShardBinding; readonly planSha256: string;
}

const CODE_ROLES: Readonly<Record<ScienceStructure, readonly (readonly [string, number, readonly string[]])[]>> = {
  S0: [['solver', 30, []]],
  M0: [['solver-a', 10, []], ['solver-b', 10, []], ['merger', 10, ['solver-a', 'solver-b']]],
  FR: [['planner', 6, []], ['worker-a', 8, ['planner']], ['worker-b', 8, ['planner']], ['merger', 8, ['worker-a', 'worker-b']]],
  CP: [['producer', 15, []], ['challenger', 15, ['producer']]],
};
export function isScienceCodeToolsStructure(value: unknown): value is ScienceStructure {
  return typeof value === 'string' && Object.hasOwn(CODE_ROLES, value);
}
export function scienceCodeToolsSlots(limits: Pick<ScienceCodeToolsLimits, 'toolBudget'>): number {
  return limits.toolBudget ?? SCIENCE_CODE_TOOLS_SLOTS;
}
export function scienceCodeToolsRequestCeiling(limits: Pick<ScienceCodeToolsLimits, 'toolBudget'>): number {
  return limits.toolBudget === 100 ? SCIENCE_CODE_TOOLS_B100_REQUEST_CEILING : SCIENCE_CODE_TOOLS_REQUEST_CEILING;
}
export function scienceCodeToolsRoles(structure: ScienceStructure, limits: Pick<ScienceCodeToolsLimits, 'toolBudget'> = {}): readonly ScienceCodeToolsRole[] {
  const budget = scienceCodeToolsSlots(limits);
  const roles = CODE_ROLES[structure];
  // Largest-remainder apportionment of the existing role weights; ties go to earlier frames.
  const weights = roles.map(([, weight]) => weight * budget);
  const slots = weights.map(w => Math.floor(w / SCIENCE_CODE_TOOLS_SLOTS));
  const byRemainder = slots.map((_, i) => i).sort((a, b) => weights[b]! % SCIENCE_CODE_TOOLS_SLOTS - weights[a]! % SCIENCE_CODE_TOOLS_SLOTS || a - b);
  const extra = budget - slots.reduce((a, b) => a + b, 0);
  for (const i of byRemainder.slice(0, extra)) slots[i] = slots[i]! + 1;
  return roles.map(([role, , edges], i) => ({ role, toolSlots: slots[i]!, maxModelTurns: slots[i]! + 1, handoffsFrom: [...edges] }));
}

const codeId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(v);
const codeLabel = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9:._/-]{1,200}$/.test(v);
const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const relativeFile = (v: unknown): v is string => typeof v === 'string' && !/[\\\u0000-\u001f\u007f]/.test(v)
  && v.split('/').every(p => p !== '' && p !== '.' && p !== '..');
const exactKeys = (v: unknown, keys: readonly string[]): boolean => !!v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
export const isScienceCodeToolsApproval = (v: unknown): v is string => codeLabel(v) && !v.startsWith(SMOKE_PREFIX);
export function isScienceCodeToolsProfile(v: unknown): v is ScienceProfile {
  const p = v as ScienceProfile;
  return exactKeys(v, ['id', 'provider', 'model', 'effort']) && codeId(p.id) && codeLabel(p.provider) && codeLabel(p.model) && codeLabel(p.effort);
}
export function isScienceCodeToolsTask(v: unknown): v is ScienceCodeToolsTask {
  const t = v as ScienceCodeToolsTask;
  return exactKeys(v, ['id', 'kind', 'packetPath', 'packetSha256', 'answerSchemaPath', 'answerSchemaSha256', 'candidateManifestSha256'])
    && codeId(t.id) && t.kind === 'code-packet' && relativeFile(t.packetPath) && relativeFile(t.answerSchemaPath)
    && t.packetPath !== t.answerSchemaPath && hex(t.packetSha256) && hex(t.answerSchemaSha256) && hex(t.candidateManifestSha256);
}

// Inline stream text as in 07h, kept separate from the legacy JSON result codec.
export const SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES = 145 * 1024;
export const SCIENCE_CODE_TOOLS_CONTEXT_BYTES = 6 * 1024 * 1024;
export const SCIENCE_CODE_TOOLS_SONNET_WINDOW = 1_000_000;
const CODE_LIMIT_CAPS: Readonly<Record<Exclude<keyof ScienceCodeToolsLimits, 'toolBudget' | 'contextEstimate'>, number>> = {
  maxInitialContextBytes: 512 * 1024, maxContextBytes: SCIENCE_CODE_TOOLS_CONTEXT_BYTES, maxContextTokens: SCIENCE_CODE_TOOLS_SONNET_WINDOW,
  maxHandoffBytesPerEdge: 512 * 1024, maxAssistantToolBytes: 512 * 1024, maxToolResultBytes: SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES,
  framingReserveBytes: 512 * 1024, maxOutputTokens: 131_072, maxRoleOutputBytes: 512 * 1024,
};
export function isScienceCodeToolsProtocol(v: unknown): v is ScienceCodeToolsProtocol {
  const p = v as ScienceCodeToolsProtocol | undefined;
  return p?.kind === SCIENCE_CODE_TOOLS_KIND && p.resultRule === SCIENCE_CODE_TOOLS_RESULT_RULE
    && p.retentionRule === SCIENCE_CODE_TOOLS_RETENTION_RULE
    && exactKeys(p.limits, [...Object.keys(CODE_LIMIT_CAPS), ...(p.limits?.toolBudget === 100 ? ['toolBudget'] : []),
      ...((p.limits?.toolBudget === 100 && p.limits.contextEstimate === SCIENCE_CODE_TOOLS_USAGE_DELTA)
        || (p.limits?.maxToolResultBytes === SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES && p.limits.contextEstimate === SCIENCE_CODE_TOOLS_USAGE_DELTA_V2)
        ? ['contextEstimate'] : [])])
    && (Object.keys(CODE_LIMIT_CAPS) as (keyof typeof CODE_LIMIT_CAPS)[]).every(k => isCount(p.limits[k], 1)
      && p.limits[k] <= (k === 'maxContextBytes' && p.limits.toolBudget === 100 ? SCIENCE_CODE_TOOLS_B100_CONTEXT_BYTES : CODE_LIMIT_CAPS[k]))
    && (p.limits.toolBudget !== 100 || (p.limits.maxToolResultBytes === SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES
      && p.limits.maxContextTokens + p.limits.maxOutputTokens <= SCIENCE_CODE_TOOLS_SONNET_WINDOW))
    && (p.limits.maxToolResultBytes === SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES
      || (p.limits.maxToolResultBytes <= 100_000 && p.limits.maxContextBytes <= 512 * 1024 && p.limits.maxContextTokens <= 512 * 1024));
}
export function scienceCodeToolsContextFits(limits: ScienceCodeToolsLimits, toolSlots: number): boolean {
  // Legacy plans reserve every maximum simultaneously. Inline plans reserve every result plus one maximum-size
  // assistant call; longer aggregate command/thinking histories are checked independently on every dispatch.
  return limits.maxInitialContextBytes + limits.framingReserveBytes + (limits.maxToolResultBytes === SCIENCE_CODE_TOOLS_INLINE_RESULT_BYTES
    ? limits.maxAssistantToolBytes + toolSlots * limits.maxToolResultBytes
    : toolSlots * (limits.maxAssistantToolBytes + limits.maxToolResultBytes)) <= limits.maxContextBytes;
}

/** DATA only; a Goal run is exactly one trial. Request totals are maxima, not the number of role frames. */
export function compileScienceCodeToolsPlanV2(input: ScienceCodeToolsCompileInput): ScienceCodeToolsPlan | ScienceRefusal {
  if (!isScienceCodeToolsProtocol(input) || !exactKeys(input, ['kind', 'limits', 'resultRule', 'retentionRule', 'approvalId', 'structure',
    'profile', 'task', 'sources', 'budget', ...(Object.hasOwn(input, 'shard') ? ['shard'] : [])]))
    return refuse('protocol', 'explicit code-tools-v1 limits and rules required; no allocation or legacy options');
  if (!isScienceCodeToolsApproval(input.approvalId)) return refuse('approval', 'scientific code-tool approvalId required');
  if (!isScienceCodeToolsTask(input.task) || !isScienceCodeToolsProfile(input.profile) || !isScienceCodeToolsStructure(input.structure))
    return refuse('trial', 'one code task, profile and known structure required');
  if (input.shard !== undefined && !isScienceShardBinding(input.shard)) return refuse('shard', 'invalid shard binding');
  const roles = scienceCodeToolsRoles(input.structure, input.limits);
  const toolSlots = roles.reduce((sum, role) => sum + role.toolSlots, 0);
  const turns = roles.reduce((sum, role) => sum + role.maxModelTurns, 0);
  if (toolSlots !== scienceCodeToolsSlots(input.limits) || turns !== toolSlots + roles.length) return refuse('allocation', 'invalid code-tools allocation');
  const b = input.budget;
  if (b?.requestsUsed === 'UNKNOWN' || b?.generationsUsed === 'UNKNOWN') return refuse('budget-unknown', 'settled accounting required');
  if (!b || !isCount(b.requestLimit, 1) || !isCount(b.requestsUsed) || !isCount(b.goalHeadroomRequests)
    || !isCount(b.generationLimit, 1) || !isCount(b.generationsUsed) || !isCount(b.plannedGenerations, 1)) return refuse('budget', 'invalid budget numbers');
  const required = b.requestsUsed + turns + b.goalHeadroomRequests, generations = b.generationsUsed + b.plannedGenerations;
  if (!isCount(required) || !isCount(generations)) return refuse('overflow', 'budget arithmetic overflow');
  const limit = Math.min(b.requestLimit, scienceCodeToolsRequestCeiling(input.limits));
  if (required > limit) return refuse('requests-exceed', 'used + maximum model turns + orchestration headroom exceeds limit', required, limit);
  if (generations > b.generationLimit) return refuse('generations-exceed', 'generation limit exceeded', generations, b.generationLimit);
  const task = { ...input.task }, limits = { ...input.limits };
  if (!Array.isArray(input.sources) || input.sources.length !== 2
    || [...input.sources].some(s => !s || typeof s.path !== 'string' || !(s.bytes instanceof Uint8Array)))
    return refuse('sources', 'exact packet and answer schema sources required');
  const sources = new Map(input.sources.map(s => [s.path, s]));
  if (sources.size !== 2) return refuse('sources', 'duplicate packet/schema source');
  for (const [path, expected] of [[task.packetPath, task.packetSha256], [task.answerSchemaPath, task.answerSchemaSha256]] as const) {
    const source = sources.get(path);
    if (!source) return refuse('source-missing', path);
    if (source.bytes.byteLength > 512 * 1024) return refuse('source-too-large', 'packet or answer schema exceeds byte cap');
    if (source.sha256 !== expected || sha(source.bytes) !== expected) return refuse('source-hash-mismatch', path);
  }
  try {
    const schema: unknown = JSON.parse(decoder.decode(sources.get(task.answerSchemaPath)!.bytes));
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return refuse('answer-schema', 'schema must be a JSON object');
  } catch { return refuse('answer-schema', 'schema must be UTF-8 JSON'); }
  const packet = buildPacket(task, sources);
  if ('ok' in packet) return packet;
  const frames: ScienceCodeToolsPlan['frames'][number][] = [];
  for (const role of roles) {
    if (!scienceCodeToolsContextFits(limits, role.toolSlots)) return refuse('context-too-large', 'worst-case serialized history exceeds its role context allowance');
    const prompt = promptFor(role.role, role.handoffsFrom, packet, 'neutral-v2');
    const placeholderBytes = (prompt.placeholders ?? []).reduce((sum, p) => sum + p.length, 0);
    const worst = Math.max(prompt.bytes!, prompt.bytes! - placeholderBytes + role.handoffsFrom.length * limits.maxHandoffBytesPerEdge);
    if (worst > limits.maxInitialContextBytes) return refuse('prompt-too-large', 'sealed prompt plus bounded handoffs exceeds initial context', worst, limits.maxInitialContextBytes);
    frames.push({ ...role, index: frames.length, limits, prompt });
  }
  const profile = { ...input.profile }, cellId = `${profile.id}/${task.id}/${input.structure}`;
  const body = { ok: true as const, schema: 'science-request-plan-v2' as const, kind: SCIENCE_CODE_TOOLS_KIND, approvalId: input.approvalId,
    task, profile, structure: input.structure, cellId, trialId: `${cellId}#r${input.shard?.repetition ?? 1}`,
    finalRole: roles.at(-1)!.role, tool: 'sandbox_exec' as const, dockerContract: SCIENCE_CODE_TOOLS_DOCKER_CONTRACT,
    resultRule: input.resultRule, retentionRule: input.retentionRule, limits, frames,
    totals: { cells: 1 as const, trials: 1 as const, roleFrames: frames.length, toolSlots, maxModelTurns: turns, requests: turns, generations: b.plannedGenerations },
    budgetCheck: { planned: turns, headroom: b.goalHeadroomRequests, limit },
    ...(input.shard === undefined ? {} : { shard: { tableId: input.shard.tableId, tableSha256: input.shard.tableSha256,
      index: input.shard.index, count: input.shard.count, repetition: input.shard.repetition } }) };
  return { ...body, planSha256: sha(canonical(body)) };
}

/** Result-table rows only ever come from scientific plans; smoke plans are rejected here. */
export function scienceResultTableCells(plan: ScienceRequestPlan): readonly string[] {
  if (!plan.scientific || !plan.includedInResultTable || plan.label !== 'scientific') throw new Error('non-scientific plan excluded from result table');
  return plan.cells;
}
