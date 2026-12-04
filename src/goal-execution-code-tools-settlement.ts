// Host-private offline Root adapter. No route to an SDK/provider or v1 publication.
import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { goalJson } from './goal-json.js';
import { syncFileAndDirectory } from './store.js';
import { goalPaidToolBlob, goalPaidToolMaxTurns, goalPaidToolRequestId, goalPaidToolSha256, type GoalPaidToolBlob, type GoalPaidToolEvent,
  type GoalPaidToolPosition, type GoalPaidToolScope, type GoalPaidToolUsage } from './goal-paid-tool-evidence.js';
import type { GoalCodeToolsEvidencePointer, GoalCodeToolsLedgerReceipt } from './goal-code-tools-scoring.js';
import type { createGoalRequestBudget } from './workflow-goal-workspace-tools.js';

export type CodeToolsRoot = ReturnType<typeof createGoalRequestBudget>;
export interface CodeToolsTurn extends GoalPaidToolPosition {
  readonly contextSha256: string; readonly boundMicros: number;
}
export type CodeToolsHold = Readonly<CodeToolsTurn & { ordinal: number }>;
export class CodeToolsReservationRefused extends Error {
  constructor() { super('GOAL_CODE_TOOLS_ROOT_RESERVATION_REFUSED'); }
}
export interface CodeToolsResponse {
  readonly response: GoalPaidToolBlob | null; readonly stopReason: 'stop' | 'toolUse' | 'length' | 'refusal' | 'other';
  readonly callId: string | null;
}
type Cleanup = Extract<GoalPaidToolEvent, { kind: 'role-cleanup' }>;
type Terminal = Readonly<CodeToolsHold & CodeToolsResponse & { schema: 'goal-code-tools-offline-root-receipt-v1';
  usage: GoalPaidToolUsage | null; micros: number | null; disposition: 'known' | 'not-dispatched' | 'unknown' }>;
type Final = GoalCodeToolsEvidencePointer['final'];

function privateRoot(path: string) {
  const s = lstatSync(path);
  if (realpathSync(path) !== path || !s.isDirectory() || s.uid !== process.getuid?.() || (s.mode & 0o7777) !== 0o700)
    throw new Error('GOAL_CODE_TOOLS_SETTLEMENT_CUSTODY');
}
const fingerprint = (scope: GoalPaidToolScope) => goalPaidToolSha256(goalJson(scope));
const bytes = (v: unknown) => Buffer.from(goalJson(v));
async function publish(dir: string, name: string, value: unknown) {
  privateRoot(dir);
  const path = join(dir, name), pending = join(dir, '.pending'), expected = bytes(value);
  // No reuse or retry. Exclusive publication; a leftover partial attempt is operator evidence only.
  writeFileSync(pending, expected, { flag: 'wx', mode: 0o600 });
  chmodSync(pending, 0o600);
  await syncFileAndDirectory(pending);
  linkSync(pending, path);
  unlinkSync(pending);
  await syncFileAndDirectory(path);
  if (!readFileSync(path).equals(expected)) throw new Error('GOAL_CODE_TOOLS_SETTLEMENT_MISMATCH');
}

export async function createOfflineCodeToolsSettlement(attemptPath: string, scope: GoalPaidToolScope, root: CodeToolsRoot) {
  privateRoot(dirname(attemptPath));
  mkdirSync(attemptPath, { mode: 0o700 });
  privateRoot(attemptPath);
  const dir = join(attemptPath, 'root');
  mkdirSync(dir, { mode: 0o700 });
  await publish(dir, 'scope.json', { scopeSha256: fingerprint(scope) });
  await syncFileAndDirectory(dir); // root directory entry in attempt
  await syncFileAndDirectory(attemptPath); // attempt directory entry in custody parent
  let active: CodeToolsHold | undefined, count = 0, completed = false, broken = false;
  const store = async (name: string, value: unknown) => {
    if (broken) throw new Error('GOAL_CODE_TOOLS_SETTLEMENT_UNCERTAIN');
    try { await publish(dir, name, value); }
    catch (error) { broken = true; throw error; }
  };
  const terminal = async (hold: CodeToolsHold, disposition: Terminal['disposition'], response: CodeToolsResponse,
    usage: GoalPaidToolUsage | null, micros: number | null) => {
    if (active !== hold || completed) throw new Error('GOAL_CODE_TOOLS_SETTLEMENT_IDENTITY');
    const receipt: Terminal = Object.freeze({ ...hold, ...response, schema: 'goal-code-tools-offline-root-receipt-v1', usage, micros, disposition });
    await store(`receipt-${count}.json`, receipt);
    root.finishOfflineCodeToolsFrame(hold.requestId, hold.ordinal, disposition !== 'unknown');
    active = undefined;
    return goalPaidToolBlob(bytes(receipt));
  };
  const noResponse: CodeToolsResponse = { response: null, stopReason: 'other', callId: null };
  return {
    snapshot() {
      const { used, limit } = root.ceilingSnapshot();
      if (limit === undefined) throw new Error('GOAL_CODE_TOOLS_ROOT_UNBOUNDED');
      return { used, limit };
    },
    assertStable: () => root.assertStableLaunchCurrent(),
    async reserve(turn: CodeToolsTurn): Promise<CodeToolsHold> {
      if (broken || active || completed || turn.requestId !== goalPaidToolRequestId(scope, turn.frame, turn.turn))
        throw new Error('GOAL_CODE_TOOLS_RESERVATION_IDENTITY');
      let ordinal: number;
      try { ordinal = root.reserveOfflineCodeToolsFrame(turn.requestId); }
      catch { throw new CodeToolsReservationRefused(); }
      const hold = active = Object.freeze({ ...turn, ordinal });
      await store(`hold-${++count}.json`, hold);
      return hold;
    },
    settle: (hold: CodeToolsHold, usage: GoalPaidToolUsage, micros: number | null, response: CodeToolsResponse) =>
      terminal(hold, 'known', response, usage, micros),
    notDispatched: (hold: CodeToolsHold) => terminal(hold, 'not-dispatched', noResponse, null, null),
    unknown: () => active && !broken ? terminal(active, 'unknown', noResponse, null, null) : undefined,
    async finish(sealSha256: string | null, final: Final, cleanup: readonly Cleanup[]) {
      if (completed) throw new Error('GOAL_CODE_TOOLS_NO_REPLAY');
      completed = true;
      await store('attempt.json', { schema: 'goal-code-tools-offline-settlement-v1', scopeSha256: fingerprint(scope),
        sealSha256, final, cleanup, receipts: count });
    },
  };
}
export type CodeToolsSettlement = Awaited<ReturnType<typeof createOfflineCodeToolsSettlement>>;

// The expected scope is independently supplied, and all receipt hashes derive from the Root side,
// never from the evidence journal. This reader is internal to trusted custody (including its parents).
export function readOfflineCodeToolsPointer(attemptPath: string, scope: GoalPaidToolScope): GoalCodeToolsEvidencePointer | null {
  try {
    privateRoot(attemptPath);
    const dir = join(attemptPath, 'root');
    privateRoot(dir);
    const read = <T>(name: string): T => {
      const p = join(dir, name), s = lstatSync(p);
      if (!s.isFile() || s.uid !== process.getuid?.() || (s.mode & 0o7777) !== 0o600 || s.nlink !== 1 || s.size > 32_768)
        throw new Error('GOAL_CODE_TOOLS_SETTLEMENT_CUSTODY');
      const original = readFileSync(p), value = JSON.parse(original.toString()) as T;
      if (!bytes(value).equals(original)) throw new Error('GOAL_CODE_TOOLS_SETTLEMENT_MISMATCH');
      return value;
    };
    const a = read<{ schema: string; scopeSha256: string; sealSha256: string | null; final: Final; cleanup: Cleanup[]; receipts: number }>('attempt.json');
    if (a.schema !== 'goal-code-tools-offline-settlement-v1' || a.scopeSha256 !== fingerprint(scope)
      || read<{ scopeSha256: string }>('scope.json').scopeSha256 !== a.scopeSha256 || !a.sealSha256
      || !/^[a-f0-9]{64}$/.test(a.sealSha256) || !Number.isInteger(a.receipts) || a.receipts < 0 || a.receipts > goalPaidToolMaxTurns(scope)) return null;
    const receipts: GoalCodeToolsLedgerReceipt[] = [];
    // Non-complete outcomes are never scored; unresolved Root holds are retained for reconciliation.
    if (a.final) for (let i = 1; i <= a.receipts; i++) {
      const { requestId, role, frame, turn, contextSha256, ordinal, boundMicros } = read<CodeToolsHold>(`hold-${i}.json`);
      const r = read<Terminal>(`receipt-${i}.json`);
      if (r.schema !== 'goal-code-tools-offline-root-receipt-v1' || r.disposition !== 'known' || !r.usage || !r.response
        || (r.stopReason !== 'stop' && r.stopReason !== 'toolUse') || r.requestId !== requestId || r.role !== role || r.frame !== frame
        || r.turn !== turn || r.contextSha256 !== contextSha256 || r.ordinal !== ordinal || r.boundMicros !== boundMicros
        || requestId !== goalPaidToolRequestId(scope, frame, turn)) return null;
      receipts.push({ requestId, role, frame, turn, contextSha256, usage: r.usage, response: r.response, stopReason: r.stopReason,
        callId: r.callId, receipt: goalPaidToolBlob(bytes(r)).ref });
    }
    return { path: join(attemptPath, 'evidence'), scope, sealSha256: a.sealSha256, final: a.final, receipts, cleanup: a.cleanup };
  } catch { return null; }
}
