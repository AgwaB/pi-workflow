// IO: deterministic whole-table shard plan + complete-table-only aggregation (DATA only; no model, network or
// credential). The paid runner admits ONE binding (profile) per Goal run, and the owner's per-run request ceiling
// is fixed, so the scientific table is split into runs of exactly one profile x one global repetition. Every cell's
// repetitions therefore land in different runs; shard order is shuffled per repetition block with a sealed seed.
// Aggregation refuses any scientific claim unless every shard and every planned trial has a terminal scored or
// pre-registered format-failure disposition. Nothing is clamped, sampled, re-run or substituted.
import { createHash } from 'node:crypto';
import { SCIENCE_MINIMUM_ALLOCATION, SCIENCE_STRUCTURES, type ScienceRoleAllocation, type ScienceShardBinding,
  type ScienceStructure, compileScienceCodeToolsPlanV2, isScienceCodeToolsApproval, isScienceCodeToolsProfile,
  isScienceCodeToolsProtocol, isScienceCodeToolsStructure, isScienceCodeToolsTask, scienceCodeToolsRequestCeiling,
  scienceCodeToolsSlots, SCIENCE_CODE_TOOLS_DOCKER_CONTRACT, scienceCodeToolsContextFits, scienceCodeToolsRoles,
  type ScienceBudget, type ScienceCodeToolsPlan, type ScienceCodeToolsProtocol, type ScienceCodeToolsTask,
  type ScienceFrozenSource, type ScienceRefusal } from './goal-execution-science-request-plan.js';

export interface ScienceShardTableInput {
  readonly tableId: string;
  readonly profiles: readonly { readonly id: string; readonly provider: string; readonly model: string; readonly effort: string }[];
  readonly taskIds: readonly string[];
  readonly structures: readonly ScienceStructure[];
  readonly repetitions: number;
  readonly seed: number;
  /** Owner per-run whole-Goal request ceiling (paid frames + orchestration). */
  readonly perRunRequestCeiling: number;
  /** Requests reserved per run for Goal orchestration (planner/coder/verifier/replans) and pre-seal use. */
  readonly orchestrationReserve: number;
  readonly allocation?: Partial<Record<ScienceStructure, ScienceRoleAllocation>>;
  /** IS: per-profile output-token cap (sdk maxTokens, thinking included) sealed into the table digest. */
  readonly outputTokensByProfile?: Readonly<Record<string, number>>;
  /** IS: pre-registered disposition of a known frame that stops at maxTokens / returns no text. */
  readonly formatOutcomeRule?: typeof SCIENCE_FORMAT_OUTCOME_RULE;
  /** JX: pre-registered disposition of a known provider refusal (requires formatOutcomeRule). */
  readonly refusalOutcomeRule?: typeof SCIENCE_REFUSAL_OUTCOME_RULE;
  /** JX: sealed handoff label framing (absent = 'verbatim-v1'). */
  readonly handoffFraming?: 'neutral-v2';
  /** A9: sealed answer-text retention (absent = no model text on disk). */
  readonly answerTextRetention?: typeof SCIENCE_ANSWER_TEXT_RETENTION;
  /** IT: run granularity (default 'profile-repetition'). Sealed into the digest only when 'trial'. */
  readonly runUnit?: ScienceShardRunUnit;
}
/** IT: 'profile-repetition' (IO default): one run = one profile x one repetition x every task x structure.
 * 'trial': one run = exactly one trial (profile x task x structure x repetition). A Goal run admits ONE paid operation
 * under ONE job deadline and a trial's handoffs cannot cross runs, so 'trial' is the smallest per-run frame loop. */
export type ScienceShardRunUnit = 'profile-repetition' | 'trial';
export const SCIENCE_SHARD_RUN_UNITS: readonly ScienceShardRunUnit[] = ['profile-repetition', 'trial'];
/** IS: a known frame with stopReason "length" or no text seals its trial as 'format-failure' (remaining frames of that
 * trial unsent); the shard continues. Only UNKNOWN / infrastructure / drift stop a shard. */
export const SCIENCE_FORMAT_OUTCOME_RULE = 'trial-format-failure-v1' as const;
/** JX: a known frame that the provider ended with stop_reason "refusal" seals its trial as 'provider-refusal' (a definite,
 * costed provider outcome; remaining frames of that trial unsent; the shard and the table go on). Not UNKNOWN. */
export const SCIENCE_REFUSAL_OUTCOME_RULE = 'trial-provider-refusal-v1' as const;
/** A9: sealed opt-in to keep the raw text of every known paid frame on disk (goal-paid-text) for post-hoc scoring. */
export const SCIENCE_ANSWER_TEXT_RETENTION = 'goal-paid-text-v1' as const;
export const SCIENCE_MAX_OUTPUT_TOKENS = 131_072;

export interface ScienceShard {
  readonly index: number; readonly repetition: number; readonly profileId: string; readonly seed: number;
  readonly approvalId: string; readonly plannedPaidRequests: number; readonly cells: readonly string[]; readonly trials: readonly string[];
  /** IT: present only for runUnit 'trial'. */
  readonly taskId?: string; readonly structure?: ScienceStructure;
}

export interface ScienceShardTable {
  readonly ok: true; readonly schema: 'science-shard-table-v1'; readonly tableId: string;
  readonly profiles: ScienceShardTableInput['profiles']; readonly taskIds: readonly string[]; readonly structures: readonly ScienceStructure[];
  readonly repetitions: number; readonly seed: number; readonly perRunRequestCeiling: number; readonly orchestrationReserve: number;
  readonly requestsPerTrial: Readonly<Record<string, number>>;
  readonly outputTokensByProfile?: Readonly<Record<string, number>>;
  readonly formatOutcomeRule?: typeof SCIENCE_FORMAT_OUTCOME_RULE;
  readonly refusalOutcomeRule?: typeof SCIENCE_REFUSAL_OUTCOME_RULE;
  readonly handoffFraming?: 'neutral-v2';
  readonly answerTextRetention?: typeof SCIENCE_ANSWER_TEXT_RETENTION;
  readonly runUnit?: 'trial';
  readonly totals: { readonly cells: number; readonly trials: number; readonly shards: number; readonly paidRequests: number; readonly maxRunRequests: number };
  readonly shards: readonly ScienceShard[];
  readonly tableSha256: string;
}

export interface ScienceShardRefusal { readonly ok: false; readonly code: string; readonly detail: string }

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const refuse = (code: string, detail: string): ScienceShardRefusal => ({ ok: false, code, detail });
const isCount = (value: unknown, min = 0): value is number => Number.isSafeInteger(value) && (value as number) >= min;
const SAFE = /^[a-z0-9][a-z0-9.-]{0,63}$/;

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).filter(key => object[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
}

function rng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state; };
}

export function compileScienceShardTableV1(input: ScienceShardTableInput): ScienceShardTable | ScienceShardRefusal {
  if (!SAFE.test(input.tableId)) return refuse('table', 'tableId invalid');
  if (!isCount(input.repetitions, 1) || !isCount(input.seed) || !isCount(input.perRunRequestCeiling, 1) || !isCount(input.orchestrationReserve))
    return refuse('table', 'invalid repetitions/seed/ceiling/reserve');
  const ids = (list: readonly string[]) => list.length > 0 && new Set(list).size === list.length && list.every(id => SAFE.test(id));
  if (!ids(input.profiles.map(p => p.id)) || !ids([...input.taskIds])) return refuse('table', 'profiles/tasks must be non-empty unique safe ids');
  if (input.structures.length === 0 || new Set(input.structures).size !== input.structures.length
    || input.structures.some(s => !SCIENCE_STRUCTURES.includes(s))) return refuse('table', 'invalid structures');
  if (input.refusalOutcomeRule !== undefined && (input.refusalOutcomeRule !== SCIENCE_REFUSAL_OUTCOME_RULE || input.formatOutcomeRule === undefined))
    return refuse('refusal-rule', `refusalOutcomeRule must be ${SCIENCE_REFUSAL_OUTCOME_RULE} with a formatOutcomeRule`);
  if (input.handoffFraming !== undefined && input.handoffFraming !== 'neutral-v2') return refuse('framing', 'handoffFraming must be neutral-v2 when given');
  if (input.answerTextRetention !== undefined && input.answerTextRetention !== SCIENCE_ANSWER_TEXT_RETENTION)
    return refuse('answer-retention', `answerTextRetention must be ${SCIENCE_ANSWER_TEXT_RETENTION} when given`);
  if (input.outputTokensByProfile !== undefined || input.formatOutcomeRule !== undefined) {
    if (input.formatOutcomeRule !== SCIENCE_FORMAT_OUTCOME_RULE) return refuse('format-rule', `formatOutcomeRule must be ${SCIENCE_FORMAT_OUTCOME_RULE}`);
    const tokens = input.outputTokensByProfile ?? {};
    const keys = Object.keys(tokens).sort(), want = input.profiles.map(p => p.id).sort();
    if (keys.length !== want.length || keys.some((k, i) => k !== want[i]) || keys.some(k => !isCount(tokens[k], 1) || tokens[k]! > SCIENCE_MAX_OUTPUT_TOKENS))
      return refuse('output-tokens', `outputTokensByProfile must give every profile exactly one integer in [1, ${SCIENCE_MAX_OUTPUT_TOKENS}]`);
  }
  if (input.runUnit !== undefined && !SCIENCE_SHARD_RUN_UNITS.includes(input.runUnit))
    return refuse('run-unit', `runUnit must be one of ${SCIENCE_SHARD_RUN_UNITS.join(', ')}`);
  const trialUnit = input.runUnit === 'trial';
  const requestsPerTrial: Record<string, number> = {};
  for (const structure of input.structures) {
    const roles = input.allocation?.[structure] ?? SCIENCE_MINIMUM_ALLOCATION[structure];
    if (roles.length !== SCIENCE_MINIMUM_ALLOCATION[structure].length || roles.some(r => !isCount(r.requests, 1)))
      return refuse('allocation', `${structure}: allocation differs from structure definition`);
    requestsPerTrial[structure] = roles.reduce((sum, r) => sum + r.requests, 0);
  }
  const perShard = trialUnit ? Math.max(...input.structures.map(s => requestsPerTrial[s]!))
    : input.taskIds.length * input.structures.reduce((sum, s) => sum + requestsPerTrial[s]!, 0);
  const maxRunRequests = perShard + input.orchestrationReserve;
  if (maxRunRequests > input.perRunRequestCeiling)
    return refuse('run-ceiling', `one shard needs ${perShard} paid + ${input.orchestrationReserve} reserve = ${maxRunRequests} > ceiling ${input.perRunRequestCeiling}; no clamp`);
  const next = rng(input.seed);
  const shards: ScienceShard[] = [];
  const unitsPerBlock = input.profiles.length * (trialUnit ? input.taskIds.length * input.structures.length : 1);
  const width = String(input.repetitions * unitsPerBlock).length;
  for (let repetition = 1; repetition <= input.repetitions; repetition++) {
    if (trialUnit) {
      // IT: every (profile, task, structure) once per repetition block, block order shuffled by the sealed seed.
      const deck = input.profiles.flatMap(p => input.taskIds.flatMap(task => input.structures.map(structure => ({ profileId: p.id, task, structure }))));
      for (let i = deck.length - 1; i > 0; i--) { const j = next() % (i + 1); [deck[i], deck[j]] = [deck[j]!, deck[i]!]; }
      for (const unit of deck) {
        const index = shards.length + 1, cell = `${unit.profileId}/${unit.task}/${unit.structure}`;
        shards.push({ index, repetition, profileId: unit.profileId, seed: next() & 0xffffff,
          approvalId: `${input.tableId}:shard-${String(index).padStart(width, '0')}`, plannedPaidRequests: requestsPerTrial[unit.structure]!,
          cells: [cell], trials: [`${cell}#r${repetition}`], taskId: unit.task, structure: unit.structure });
      }
      continue;
    }
    const deck = input.profiles.map(p => p.id);
    for (let i = deck.length - 1; i > 0; i--) { const j = next() % (i + 1); [deck[i], deck[j]] = [deck[j]!, deck[i]!]; }
    for (const profileId of deck) {
      const index = shards.length + 1;
      const cells = input.taskIds.flatMap(task => input.structures.map(structure => `${profileId}/${task}/${structure}`));
      // 24-bit: the Goal request-plan declaration admits integers <= 16777216.
      shards.push({ index, repetition, profileId, seed: next() & 0xffffff, approvalId: `${input.tableId}:shard-${String(index).padStart(width, '0')}`,
        plannedPaidRequests: perShard, cells, trials: cells.map(cell => `${cell}#r${repetition}`) });
    }
  }
  // Fairness invariants: every cell exactly once per repetition, each repetition in a different shard.
  const seen = new Map<string, Set<number>>();
  for (const shard of shards) for (const cell of shard.cells) {
    const reps = seen.get(cell) ?? new Set<number>(); if (reps.has(shard.repetition)) return refuse('internal', `duplicate ${cell}`);
    reps.add(shard.repetition); seen.set(cell, reps);
  }
  if ([...seen.values()].some(reps => reps.size !== input.repetitions)) return refuse('internal', 'cell repetition coverage drift');
  const body = { ok: true as const, schema: 'science-shard-table-v1' as const, tableId: input.tableId, profiles: input.profiles,
    taskIds: input.taskIds, structures: input.structures, repetitions: input.repetitions, seed: input.seed,
    perRunRequestCeiling: input.perRunRequestCeiling, orchestrationReserve: input.orchestrationReserve, requestsPerTrial,
    ...(input.formatOutcomeRule === undefined ? {} : { outputTokensByProfile: { ...input.outputTokensByProfile }, formatOutcomeRule: input.formatOutcomeRule }),
    ...(input.refusalOutcomeRule === undefined ? {} : { refusalOutcomeRule: input.refusalOutcomeRule }),
    ...(input.handoffFraming === undefined ? {} : { handoffFraming: input.handoffFraming }),
    ...(input.answerTextRetention === undefined ? {} : { answerTextRetention: input.answerTextRetention }),
    ...(trialUnit ? { runUnit: 'trial' as const } : {}),
    totals: { cells: seen.size, trials: seen.size * input.repetitions, shards: shards.length,
      paidRequests: shards.reduce((sum, shard) => sum + shard.plannedPaidRequests, 0), maxRunRequests },
    shards };
  return { ...body, tableSha256: sha(canonical(body)) };
}

/** Recomputes the table digest (tamper check for a stored SHARD-PLAN). */
export function verifyScienceShardTable(table: ScienceShardTable): boolean {
  if (table.schema !== 'science-shard-table-v1') return false;
  const { tableSha256, ...body } = table;
  return sha(canonical(body)) === tableSha256;
}

export function scienceShardBinding(table: ScienceShardTable, index: number): ScienceShardBinding {
  const shard = table.shards.find(s => s.index === index);
  if (!shard) throw new Error(`no shard ${index}`);
  return { tableId: table.tableId, tableSha256: table.tableSha256, index, count: table.shards.length, repetition: shard.repetition };
}

export interface ScienceCodeToolsShardTableInput extends ScienceCodeToolsProtocol {
  readonly tableId: string;
  readonly approvalId: string;
  readonly profiles: ScienceShardTableInput['profiles'];
  readonly tasks: readonly ScienceCodeToolsTask[];
  readonly structures: readonly ScienceStructure[];
  readonly repetitions: number;
  readonly seed: number;
  readonly perRunRequestCeiling: number;
  readonly orchestrationReserve: number;
}
interface CodeToolsCounts { readonly roleFrames: number; readonly toolSlots: number; readonly maxModelTurns: number }
export interface ScienceCodeToolsShard extends Required<ScienceShard>, CodeToolsCounts {}
export interface ScienceCodeToolsShardTable extends ScienceCodeToolsShardTableInput {
  readonly ok: true; readonly schema: 'science-shard-table-v2'; readonly runUnit: 'trial';
  readonly dockerContract: typeof SCIENCE_CODE_TOOLS_DOCKER_CONTRACT;
  readonly countsPerTrial: Readonly<Partial<Record<ScienceStructure, CodeToolsCounts>>>;
  readonly requestsPerTrial: Readonly<Partial<Record<ScienceStructure, number>>>;
  readonly totals: ScienceShardTable['totals'] & CodeToolsCounts;
  readonly shards: readonly ScienceCodeToolsShard[];
  readonly tableSha256: string;
}

// This is a materialized table (not a lazy sequence); reject the whole table before allocating an unbounded deck.
const MAX_CODE_TOOLS_SHARDS = 100_000;
const CODE_TABLE_FIELDS = ['kind', 'limits', 'resultRule', 'retentionRule', 'tableId', 'approvalId', 'profiles', 'tasks', 'structures',
  'repetitions', 'seed', 'perRunRequestCeiling', 'orchestrationReserve'] as const;

/** One profile × task × structure × repetition per shard; counts are maxima, not model dispatches. */
export function compileScienceCodeToolsShardTableV2(input: ScienceCodeToolsShardTableInput): ScienceCodeToolsShardTable | ScienceShardRefusal {
  if (!isScienceCodeToolsProtocol(input) || Object.keys(input).length !== CODE_TABLE_FIELDS.length
    || !CODE_TABLE_FIELDS.every(k => Object.hasOwn(input, k))) return refuse('protocol', 'explicit code-tools-v1 fields required; no allocation or legacy options');
  const { kind, resultRule, retentionRule, tableId, approvalId, repetitions, seed, perRunRequestCeiling, orchestrationReserve } = input;
  if (typeof tableId !== 'string' || !SAFE.test(tableId) || !isScienceCodeToolsApproval(approvalId) || approvalId.length > 180
    || !isCount(repetitions, 1) || !isCount(seed) || seed > 0xffffffff
    || !isCount(perRunRequestCeiling, 1) || !isCount(orchestrationReserve)) return refuse('table', 'invalid table id, approval, repetition, seed or budget');
  const unique = (xs: readonly unknown[]) => xs.length > 0 && new Set(xs).size === xs.length;
  if (!Array.isArray(input.profiles) || !Array.isArray(input.tasks) || !Array.isArray(input.structures)
    || ![...input.profiles].every(isScienceCodeToolsProfile) || !unique(input.profiles.map(p => p.id))
    || ![...input.tasks].every(isScienceCodeToolsTask) || !unique(input.tasks.map(t => t.id))
    || ![...input.structures].every(isScienceCodeToolsStructure) || !unique(input.structures)) return refuse('table', 'invalid or duplicate task, profile or structure');
  const limits = { ...input.limits }, profiles = input.profiles.map(p => ({ ...p })), tasks = input.tasks.map(t => ({ ...t }));
  const structures: ScienceStructure[] = [...input.structures];
  const countsPerTrial: Partial<Record<ScienceStructure, CodeToolsCounts>> = {};
  const requestsPerTrial: Partial<Record<ScienceStructure, number>> = {};
  let perCellGroupTurns = 0, perCellGroupRoles = 0, maxRunRequests = 0;
  for (const s of structures) {
    const roles = scienceCodeToolsRoles(s, limits);
    if (roles.some(role => !scienceCodeToolsContextFits(limits, role.toolSlots))) return refuse('context-too-large', 'one role exceeds the sealed context allowance');
    const toolSlots = roles.reduce((sum, role) => sum + role.toolSlots, 0), maxModelTurns = toolSlots + roles.length;
    if (toolSlots !== scienceCodeToolsSlots(limits)) return refuse('allocation', 'invalid code-tools role allocation');
    const required = maxModelTurns + orchestrationReserve;
    if (!isCount(required)) return refuse('overflow', 'per-run request arithmetic overflow');
    if (required > Math.min(perRunRequestCeiling, scienceCodeToolsRequestCeiling(limits)))
      return refuse('run-ceiling', 'a shard exceeds the request ceiling including orchestration reserve; no clamp');
    maxRunRequests = Math.max(maxRunRequests, required);
    countsPerTrial[s] = { roleFrames: roles.length, toolSlots, maxModelTurns };
    requestsPerTrial[s] = maxModelTurns;
    perCellGroupTurns += maxModelTurns; perCellGroupRoles += roles.length;
  }
  const groups = profiles.length * tasks.length, cells = groups * structures.length, trials = cells * repetitions;
  const paidRequests = groups * perCellGroupTurns * repetitions, roleFrames = groups * perCellGroupRoles * repetitions;
  const toolSlots = trials * scienceCodeToolsSlots(limits);
  if (![groups, cells, trials, paidRequests, roleFrames, toolSlots].every(n => isCount(n, 1))) return refuse('overflow', 'whole-table count arithmetic overflow');
  if (trials > MAX_CODE_TOOLS_SHARDS) return refuse('table-too-large', 'too many materialized shards; no partial table');
  const shards: ScienceCodeToolsShard[] = [], next = rng(seed), width = String(trials).length;
  const units = profiles.flatMap(p => tasks.flatMap(task => structures.map(structure => ({ profileId: p.id, taskId: task.id, structure }))));
  for (let repetition = 1; repetition <= repetitions; repetition++) {
    const deck = [...units];
    for (let i = deck.length - 1; i > 0; i--) { const j = next() % (i + 1); [deck[i], deck[j]] = [deck[j]!, deck[i]!]; }
    for (const unit of deck) {
      const index = shards.length + 1, cell = `${unit.profileId}/${unit.taskId}/${unit.structure}`, counts = countsPerTrial[unit.structure]!;
      shards.push({ ...unit, ...counts, index, repetition, seed: next() & 0xffffff,
        approvalId: `${approvalId}:shard-${String(index).padStart(width, '0')}`, plannedPaidRequests: counts.maxModelTurns,
        cells: [cell], trials: [`${cell}#r${repetition}`] });
    }
  }
  const body = { ok: true as const, schema: 'science-shard-table-v2' as const, kind, runUnit: 'trial' as const,
    dockerContract: SCIENCE_CODE_TOOLS_DOCKER_CONTRACT, tableId, approvalId, profiles, tasks, structures, repetitions, seed,
    perRunRequestCeiling, orchestrationReserve, limits, resultRule, retentionRule, countsPerTrial, requestsPerTrial, shards,
    totals: { cells, trials, shards: shards.length, paidRequests, roleFrames, toolSlots, maxModelTurns: paidRequests, maxRunRequests } };
  return { ...body, tableSha256: sha(canonical(body)) };
}

/** Verify content AND independently re-derive schedule, coverage and maxima (a fresh digest alone is insufficient). */
export function verifyScienceCodeToolsShardTableV2(value: unknown): value is ScienceCodeToolsShardTable {
  const table = value as ScienceCodeToolsShardTable | null;
  if (table?.schema !== 'science-shard-table-v2' || !Array.isArray(table.shards) || table.shards.length > MAX_CODE_TOOLS_SHARDS) return false;
  try {
    const input = Object.fromEntries(CODE_TABLE_FIELDS.map(k => [k, table[k]])) as unknown as ScienceCodeToolsShardTableInput;
    const expected = compileScienceCodeToolsShardTableV2(input);
    return expected.ok && expected.tableSha256 === table.tableSha256 && canonical(expected) === canonical(table);
  } catch { return false; }
}

/** Compile one table-derived trial over fresh pinned bytes and the actual settled per-run budget. */
export function compileScienceCodeToolsShardPlanV2(table: ScienceCodeToolsShardTable, index: number,
  sources: readonly ScienceFrozenSource[], budget: ScienceBudget): ScienceCodeToolsPlan | ScienceRefusal {
  if (!verifyScienceCodeToolsShardTableV2(table) || !isCount(index, 1) || index > table.shards.length) return refuse('shard', 'invalid table or shard index');
  if (!isCount(budget?.requestLimit, 1) || !isCount(budget.goalHeadroomRequests) || budget.goalHeadroomRequests < table.orchestrationReserve)
    return refuse('budget', 'root request limit and at least the sealed orchestration reserve required');
  const s = table.shards[index - 1]!;
  return compileScienceCodeToolsPlanV2({ kind: table.kind, limits: table.limits, resultRule: table.resultRule, retentionRule: table.retentionRule,
    approvalId: s.approvalId, structure: s.structure, profile: table.profiles.find(p => p.id === s.profileId)!,
    task: table.tasks.find(t => t.id === s.taskId)!, sources,
    budget: { ...budget, requestLimit: Math.min(table.perRunRequestCeiling, budget.requestLimit) },
    shard: { tableId: table.tableId, tableSha256: table.tableSha256, count: table.shards.length, index, repetition: s.repetition } });
}

export type ScienceTrialDisposition = 'scored' | 'format-failure' | 'provider-refusal' | 'infrastructure-failure' | 'unknown' | 'not-run';
export interface ScienceShardResult {
  readonly shard: ScienceShardBinding; readonly profileId: string; readonly planSha256: string;
  readonly trials: readonly { readonly trialId: string; readonly disposition: ScienceTrialDisposition }[];
}
export interface ScienceTableAggregation {
  readonly complete: boolean; readonly scientificClaimAllowed: boolean; readonly tableSha256: string;
  readonly counts: Readonly<Record<ScienceTrialDisposition, number>>;
  readonly missingShards: readonly number[]; readonly problems: readonly string[];
}

/** Whole-table aggregation gate: any missing shard/trial, foreign table, UNKNOWN, infrastructure failure or
 * not-run trial blocks every scientific claim (partial tables are reported as inventory only). */
export function aggregateScienceShardTableV1(table: ScienceShardTable, results: readonly ScienceShardResult[]): ScienceTableAggregation {
  const problems: string[] = [];
  const counts: Record<ScienceTrialDisposition, number> = { 'scored': 0, 'format-failure': 0, 'provider-refusal': 0, 'infrastructure-failure': 0, 'unknown': 0, 'not-run': 0 };
  if (!verifyScienceShardTable(table)) problems.push('table digest mismatch');
  const byIndex = new Map<number, ScienceShardResult>();
  for (const result of results) {
    const s = result.shard;
    if (s.tableId !== table.tableId || s.tableSha256 !== table.tableSha256 || s.count !== table.shards.length) { problems.push(`foreign shard result ${s.index}`); continue; }
    if (byIndex.has(s.index)) { problems.push(`duplicate shard ${s.index}`); continue; }
    byIndex.set(s.index, result);
  }
  const missingShards: number[] = [];
  for (const shard of table.shards) {
    const result = byIndex.get(shard.index);
    if (!result) { missingShards.push(shard.index); counts['not-run'] += shard.trials.length; continue; }
    if (result.profileId !== shard.profileId || result.shard.repetition !== shard.repetition) problems.push(`shard ${shard.index} profile/repetition drift`);
    const got = new Map<string, ScienceTrialDisposition>();
    for (const trial of result.trials) {
      if (got.has(trial.trialId)) problems.push(`shard ${shard.index} duplicate trial ${trial.trialId}`);
      got.set(trial.trialId, trial.disposition);
    }
    for (const trialId of shard.trials) {
      let disposition = got.get(trialId) ?? 'not-run';
      // JX: 'provider-refusal' is a disposition only under the sealed rule; otherwise it is not a known outcome.
      if (disposition === 'provider-refusal' && table.refusalOutcomeRule !== SCIENCE_REFUSAL_OUTCOME_RULE) {
        problems.push(`shard ${shard.index} trial ${trialId} provider-refusal without the sealed rule`); disposition = 'unknown'; }
      counts[disposition in counts ? disposition : 'unknown']++;
    }
    for (const trialId of got.keys()) if (!shard.trials.includes(trialId)) problems.push(`shard ${shard.index} undeclared trial ${trialId}`);
  }
  const complete = missingShards.length === 0 && problems.length === 0 && counts['not-run'] === 0;
  const scientificClaimAllowed = complete && counts.unknown === 0 && counts['infrastructure-failure'] === 0;
  return { complete, scientificClaimAllowed, tableSha256: table.tableSha256, counts, missingShards, problems };
}
