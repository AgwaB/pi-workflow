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

/** Result-table rows only ever come from scientific plans; smoke plans are rejected here. */
export function scienceResultTableCells(plan: ScienceRequestPlan): readonly string[] {
  if (!plan.scientific || !plan.includedInResultTable || plan.label !== 'scientific') throw new Error('non-scientific plan excluded from result table');
  return plan.cells;
}
