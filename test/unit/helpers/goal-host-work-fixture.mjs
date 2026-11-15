// NONAUTHORITY offline owner fixture; no genuine human/Goal execution evidence.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { compileWorkflow } from '../../../.tmp/unit/compiler.js';
import { installGoalHostSessionIssuer } from '../../../.tmp/unit/goal-host-session.js';
import { createWorkflowGoalEngineRuntime } from '../../../.tmp/unit/goal-workflow-engine-runtime.js';
import { prepareWorkflowGoalPolicy, publishWorkflowGoalProfileConfiguration,
  captureWorkflowGoalHostLifetime, revokeWorkflowGoalHostLifetime } from '../../../.tmp/unit/goal-workflow-runtime.js';
export async function goalHostWorkFixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'goal-host-work-'));
  await mkdir(join(cwd, '.pi', 'agents'), { recursive: true });
  await writeFile(join(cwd, '.pi', 'agents', 'researcher.md'), '---\ntools: read\nreadOnly: true\n---\nFixture only.\n');
  const handlers = new Map(), issuer = installGoalHostSessionIssuer({ on(name, callback) { handlers.set(name, callback); } });
  const manager = { getSessionId: () => 'original', getSessionFile: () => join(cwd, 'session.jsonl'), getCwd: () => cwd };
  const ctx = { cwd, sessionManager: manager };
  await handlers.get('session_start')({}, ctx);
  const runtime = createWorkflowGoalEngineRuntime(issuer);
  const definition = { schemaVersion: 1, name: 'host-work-fixture', goal: {
    objective: 'Read-only native host continuation fixture', criteria: [{ id: 'exact', verifier: {
      kind: 'deterministic', producerId: 'json-exact-value-v1', target: 'artifact',
      subject: { resultSlot: 'result', artifact: 'control', path: '$.accepted' },
      config: { comparison: 'canonical-json-equality', expected: true } } }],
    authority: { allowedPaths: [], protectedPaths: [], allowedEffects: ['read', 'verify', 'workflow-create'] }, nesting: { maxDepth: 3 },
  } };
  const compiled = await compileWorkflow(definition, { cwd, specPath: join(cwd, 'goal.json') });
  let sourceHook = async () => {};
  const input = { cwd, host: { executionFoundation: 'workflow-engine', runtime,
    currentRuntime: { model: 'fixture/model', thinking: 'high' },
    availableModels: [{ provider: 'fixture', id: 'model', fullId: 'fixture/model', reasoning: true }], confirm: async () => true },
    policy: compiled.tasks.find(task => task.kind === 'goal'), request: 'Read-only ownership fixture',
    ancestryRootRunId: 'root', parentRunId: 'root', assertCurrent: () => sourceHook() };
  const prepared = await prepareWorkflowGoalPolicy(input); publishWorkflowGoalProfileConfiguration(prepared);
  const lifetime = captureWorkflowGoalHostLifetime(input, prepared);
  t.after(async () => { await revokeWorkflowGoalHostLifetime(lifetime).catch(() => {}); await rm(cwd, { recursive: true, force: true }); });
  return { cwd, lifetime, setSourceHook(hook) { sourceHook = hook; }, handlers, ctx };
}
