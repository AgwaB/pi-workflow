#!/usr/bin/env node
// Read-only launch facts for the 07h code-tools pilot. No model, network or Docker effect; never opens credential files.
// Prints one JSON line. Exit 1 when a hard check fails.
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODE_TOOLS_QUALIFIED_ANTHROPIC, verifyCodeToolsQualificationDocument } from '../../.tmp/unit/goal-execution-code-tools-contract.js';
import { computeGoalProviderExtensionPin } from '../../.tmp/unit/goal-provider-extension.js';
import { INITIAL_SDK_CONFIG_PATH, INITIAL_SDK_NODE, INITIAL_SDK_PACKAGE, initialSdkLaneConfigured } from '../../.tmp/unit/goal-initial-sdk-source.js';

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const workspace = process.argv[2];
const checks = [], launch = {};
const add = (ok, label, detail = '') => checks.push({ ok: !!ok, label, detail: String(detail).slice(0, 300) });
try {
  const doc = readFileSync(join(root, 'docs/qualification/QUALIFICATION-20261202.json'));
  verifyCodeToolsQualificationDocument(doc);
  const copy = workspace ? readFileSync(join(workspace, 'QUALIFICATION-20261202.json')) : doc;
  add(copy.equals(doc), 'qualification 20261202 verified (3 stream calls, 2 tools, cleanup confirmed) and copied into the pilot', CODE_TOOLS_QUALIFIED_ANTHROPIC.sha256.slice(0, 12));
} catch (e) { add(false, 'qualification document', e?.message); }
try {
  // Pure file digest of the installed auth package (same pin identity the paid lane checks). Credentials are not read.
  const pin = computeGoalProviderExtensionPin(CODE_TOOLS_QUALIFIED_ANTHROPIC.api);
  launch.authEntry = pin.entry;
  add(pin.packageName === CODE_TOOLS_QUALIFIED_ANTHROPIC.name && pin.version === CODE_TOOLS_QUALIFIED_ANTHROPIC.version
    && pin.manifestSha256 === CODE_TOOLS_QUALIFIED_ANTHROPIC.identityHash && realpathSync(pin.entry) === pin.entry,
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
try {
  const s = lstatSync(join(process.env.HOME, '.docker/run/docker.sock'));
  add(s.isSocket() && existsSync('/opt/homebrew/bin/docker'), 'local Docker CLI and socket present (pinned image checked by the rehearsal)');
} catch (e) { add(false, 'Docker socket', e?.message); }
const ok = checks.every(c => c.ok);
console.log(JSON.stringify({ ok, checks, launch }));
if (!ok) process.exitCode = 1;
