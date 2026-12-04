// Host-only opaque bridge: no authority is accepted from a Goal definition, preview or run record.
// Only the campaign's one-use confirm registers a guard, and only its successful consent arms the Root.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

type ApprovalData = { tableId: string; tableSha256: string; shardListSha256: string; structures: readonly string[];
  models: readonly string[]; efforts: readonly string[]; repetitions: number; runs: number; perRunCeiling: number };
export function codeToolsApprovalRecord(plan: ApprovalData, workspace: string, approvedBy: string, legacyAbsolutePath = false) {
  const { tableId, tableSha256, shardListSha256, structures, models, efforts, repetitions, runs, perRunCeiling } = plan;
  // Bind exactly the same absolute physical path without publishing its home-directory spelling.
  const location = legacyAbsolutePath ? { workspace } : { workspaceSha256: createHash('sha256').update(workspace, 'utf8').digest('hex') };
  return { schema: 'code-tools-campaign-approval-v1', tableId, ...location, tableSha256, shardListSha256,
    structures: [...structures], models: [...models], efforts: [...efforts], repetitions, runs, perRunCeiling, approvedBy };
}
function approvalDir() {
  // Resolve from our own trusted checkout/package, never from the workspace or environment.
  let here = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++, here = dirname(here)) {
    const path = join(here, 'docs', 'approvals');
    try { if (lstatSync(path).isDirectory() && realpathSync(path) === path) return path; } catch { /* keep looking up */ }
  }
  throw new Error('GOAL_CODE_TOOLS_APPROVAL_REQUIRED');
}
const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}` : JSON.stringify(value);
export function assertCodeToolsOwnerApproval(plan: ApprovalData, workspace: string): string {
  try {
    if (!/^[a-z0-9][a-z0-9.-]{0,63}$/.test(plan.tableId) || realpathSync(workspace) !== workspace) throw new Error();
    const path = join(approvalDir(), `${plan.tableId}.json`), file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.size > 16_384 || (file.mode & 0o022)) throw new Error();
    const bytes = readFileSync(path);
    const raw = JSON.parse(bytes.toString('utf8'));
    if (typeof raw.approvedBy !== 'string' || !/^owner \d{4}-\d{2}-\d{2} \(.+\)$/u.test(raw.approvedBy)
      || canonical(raw) !== canonical(codeToolsApprovalRecord(plan, workspace, raw.approvedBy, Object.hasOwn(raw, 'workspace')))) throw new Error();
    return createHash('sha256').update(bytes).digest('hex');
  } catch { throw new Error('GOAL_CODE_TOOLS_APPROVAL_REQUIRED'); }
}

export interface CodeToolsInputPin { readonly path: string; readonly sha256: string }
export interface CodeToolsCampaignInputs {
  readonly nativePlan: CodeToolsInputPin;
  readonly oracle: CodeToolsInputPin;
  /** Additional inputs read by the fixed oracle; the candidate tree has its own pinned reference manifest. */
  readonly oracleData: readonly CodeToolsInputPin[];
}
export function assertCodeToolsInputPin(pin: CodeToolsInputPin, path: string, bytes: Uint8Array): void {
  if (pin.path !== path || createHash('sha256').update(bytes).digest('hex') !== pin.sha256)
    throw new Error('GOAL_CODE_TOOLS_APPROVED_INPUT_DRIFT');
}
export interface CampaignGuard {
  readonly definitionHash: string;
  readonly workspace: string;
  readonly inputs: CodeToolsCampaignInputs;
  check(requireConfirmed: boolean): void;
  markCleanupUnconfirmed(): Promise<void>;
}
const guards = new WeakMap<object, CampaignGuard>();
export function registerCodeToolsCampaignConfirm(confirm: object, guard: CampaignGuard): void {
  if (guards.has(confirm)) throw new Error('GOAL_CODE_TOOLS_CAMPAIGN_GUARD_ALREADY_SET');
  guards.set(confirm, guard);
}
export function assertCodeToolsCampaignAuthority(confirm: object, definitionHash: string, workspace: string, rootRunId?: string) {
  const guard = guards.get(confirm);
  if (!guard || guard.workspace !== workspace || guard.definitionHash !== definitionHash) throw new Error('GOAL_CODE_TOOLS_CAMPAIGN_AUTHORITY_REQUIRED');
  guard.check(rootRunId !== undefined);
  if (rootRunId !== undefined) {
    const owner = rootOwners.get(guard);
    if (owner !== undefined && owner !== rootRunId) throw new Error('GOAL_CODE_TOOLS_ROOT_ALREADY_BOUND');
    rootOwners.set(guard, rootRunId);
  }
  return guard;
}
const rootOwners = new WeakMap<CampaignGuard, string>();
