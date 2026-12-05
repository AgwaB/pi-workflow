#!/usr/bin/env node
// Read-only launch facts for the 07h code-tools pilot. No model, network or Docker effect; never opens credential files.
// Prints one JSON line. Exit 1 when a hard check fails.
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODE_TOOLS_SIGN_IN } from '../../.tmp/unit/goal-code-tools-qualification-pins.js';
import { readGoalCampaignPlan } from '../../.tmp/unit/goal-campaign.js';
import { B100_CONFIG, B100_RERUN_CONFIG, MAIN_CONFIG, readQualification } from './prepare-goal-codetools.mjs';
import { computeGoalProviderExtensionPin } from '../../.tmp/unit/goal-provider-extension.js';
import { INITIAL_SDK_CONFIG_PATH, INITIAL_SDK_NODE, INITIAL_SDK_PACKAGE, initialSdkLaneConfigured } from '../../.tmp/unit/goal-initial-sdk-source.js';
import { observeGoalWorkspaceOrigin, observeGoalWorkspaceReferences } from '../../.tmp/unit/goal-workspace-host.js';

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const workspace = process.argv[2];
const checks = [], launch = {};
const add = (ok, label, detail = '') => checks.push({ ok: !!ok, label, detail: String(detail).slice(0, 300) });
try {
  const plan = await readGoalCampaignPlan(join(workspace, 'SHARD-PLAN.json'));
  launch.models = plan.models;
  launch.stopLine = plan.tableId === B100_RERUN_CONFIG.tableId ? B100_RERUN_CONFIG.stopLineUsd : plan.tableId === B100_CONFIG.tableId ? B100_CONFIG.stopLineUsd : plan.tableId === MAIN_CONFIG.tableId ? MAIN_CONFIG.stopLineUsd : 30;
  for (const model of plan.models) {
    const doc = readQualification(model), path = join(workspace, doc.path);
    add(realpathSync(path) === path && readFileSync(path).equals(doc.bytes),
      `qualification verified and copied: ${model} (3 fixed turns; cleanup confirmed)`, doc.qualification.sha256.slice(0, 12));
  }
} catch (e) { add(false, 'qualification document', e?.message); }
try {
  // Pure file digest of the installed auth package (same pin identity the paid lane checks). Credentials are not read.
  const pin = computeGoalProviderExtensionPin(CODE_TOOLS_SIGN_IN.api);
  launch.authEntry = pin.entry;
  add(pin.packageName === CODE_TOOLS_SIGN_IN.name && pin.version === CODE_TOOLS_SIGN_IN.version
    && pin.manifestSha256 === CODE_TOOLS_SIGN_IN.identityHash && realpathSync(pin.entry) === pin.entry,
  'installed sign-in extension = qualified pin identity', `${pin.packageName}@${pin.version} ${pin.manifestSha256.slice(0, 12)}`);
} catch (e) { add(false, 'installed sign-in extension pin', e?.message); }
try {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const wf = realpathSync(join(root, pkg.pi.extensions[0]));
  launch.workflowEntry = wf;
  add(wf === join(root, 'src/extension.ts') && pkg.pi.extensions.length === 1, 'workflow extension entry = this checkout src/extension.ts', wf);
} catch (e) { add(false, 'workflow extension entry', e?.message); }
try {
  launch.initialSdkConfig = INITIAL_SDK_CONFIG_PATH;
  const host = join(INITIAL_SDK_PACKAGE, 'dist/cli.js'), cli = join(INITIAL_SDK_PACKAGE, 'dist/bundle/cli.js');
  launch.ctHost = existsSync(host) ? realpathSync(host) : ''; launch.ctCli = existsSync(cli) ? realpathSync(cli) : ''; launch.node = INITIAL_SDK_NODE;
  add(initialSdkLaneConfigured() && launch.ctHost && launch.ctCli && realpathSync(process.execPath) === realpathSync(INITIAL_SDK_NODE),
    'CT Pi host (unbundled dist/cli.js) and child cli (dist/bundle/cli.js) from the initial SDK config; same Node', INITIAL_SDK_PACKAGE);
} catch (e) { add(false, 'CT Pi host', e?.message); }
if (workspace) try {
  // The same read-only pre-consent scope observation the Goal runtime performs for every shard (W bytes + R digests).
  const plan = JSON.parse(readFileSync(join(workspace, 'SHARD-PLAN.json'), 'utf8'));
  const controlRoots = existsSync(join(workspace, '.pi')) ? [join(workspace, '.pi')] : [];
  const repository = existsSync(join(workspace, '.git')) ? 'git' : 'nonGit';
  for (const shard of plan.shards) {
    const authority = JSON.parse(readFileSync(join(workspace, shard.goalDefinition.path), 'utf8')).goal.authority;
    const request = { originRoot: workspace, repository, scope: [...authority.allowedPaths].sort(),
      referencePaths: [...(authority.referencePaths ?? [])].sort(), protectedPaths: [...authority.protectedPaths].sort(), controlRoots };
    await observeGoalWorkspaceOrigin(request);
    await observeGoalWorkspaceReferences(request);
  }
  add(true, 'pre-consent Goal scope observation passes for every shard (W/R as the runtime observes them)', `${plan.shards.length} shards`);
} catch (e) { add(false, 'pre-consent Goal scope observation', e?.message); }
try {
  const s = lstatSync(join(process.env.HOME, '.docker/run/docker.sock'));
  add(s.isSocket() && existsSync('/opt/homebrew/bin/docker'), 'local Docker CLI and socket present (pinned image checked by the rehearsal)');
} catch (e) { add(false, 'Docker socket', e?.message); }
const ok = checks.every(c => c.ok);
console.log(JSON.stringify({ ok, checks, launch }));
if (!ok) process.exitCode = 1;
