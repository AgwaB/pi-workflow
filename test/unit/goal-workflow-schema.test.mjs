import test from "node:test";
import assert from "node:assert/strict";
import { parseGoalWorkflowSpec } from "../../.tmp/unit/goal-workflow-schema.js";
import {
  workflowDefinitionFingerprint,
  collectWorkflowProfileStageSlots,
} from "../../.tmp/unit/execution-profile.js";
import {
  captureGoalWorkflowProfile,
  captureGoalChildProfile,
  assertGoalChildProfile,
} from "../../.tmp/unit/goal-profile.js";
import { goalWorkerTools } from "../../.tmp/unit/goal-workflow-generated-template.js";
import {
  goalRecoveryBaselineHash,
  assertGoalRecoverySeedCurrent,
} from "../../.tmp/unit/goal-workflow-recovery.js";
import {
  initialGoalCandidate,
  parseGoalWorkspaceBaseline,
} from "../../.tmp/unit/goal-workspace.js";
import { goalHash } from "../../.tmp/unit/goal-json.js";

const definition = (authority = {}) => ({
  schemaVersion: 1,
  name: "references",
  goal: {
    objective: "Explain the admitted source",
    criteria: [
      {
        id: "done",
        verifier: {
          kind: "deterministic",
          producerId: "json-exact-value-v1",
          target: "artifact",
          subject: {
            resultSlot: "result",
            artifact: "control",
            path: "$.result",
          },
          config: {
            comparison: "canonical-json-equality",
            expected: { ok: true },
          },
        },
      },
    ],
    authority: {
      allowedPaths: [],
      protectedPaths: [],
      allowedEffects: ["read", "verify"],
      ...authority,
    },
    nesting: { maxDepth: 3 },
  },
});

test("reference omission preserves authored fingerprints and reference-only roots select read tools", () => {
  const legacy = definition();
  const parsed = parseGoalWorkflowSpec(legacy);
  assert.equal(Object.hasOwn(parsed.goal.authority, "referencePaths"), false);
  assert.equal(
    workflowDefinitionFingerprint(parsed),
    workflowDefinitionFingerprint(legacy),
  );
  const referenced = parseGoalWorkflowSpec(
    definition({ referencePaths: ["ref.txt"] }),
  );
  assert.deepEqual(goalWorkerTools(parsed), []);
  assert.deepEqual(goalWorkerTools(referenced), ["goal_candidate_read"]);
  assert.notEqual(
    workflowDefinitionFingerprint(parsed),
    workflowDefinitionFingerprint(referenced),
  );
  assert.deepEqual(
    parseGoalWorkflowSpec(definition({ referencePaths: [] })).goal.authority
      .referencePaths,
    [],
  );
  assert.throws(
    () =>
      goalWorkerTools(
        definition({
          allowedEffects: ["candidate-write"],
          referencePaths: ["ref.txt"],
        }),
      ),
    /read admission/,
  );
});

test("explicit read and combined exact file boundaries are enforced without making protection readable", () => {
  assert.throws(
    () =>
      parseGoalWorkflowSpec(
        definition({ referencePaths: ["ref.txt"], allowedEffects: ["verify"] }),
      ),
    /read permission/,
  );
  assert.doesNotThrow(() =>
    parseGoalWorkflowSpec(
      definition({ referencePaths: ["ref.txt"], protectedPaths: ["ref.txt"] }),
    ),
  );
  for (const authority of [
    { referencePaths: ["ref.txt"], allowedPaths: ["ref.txt"] },
    { referencePaths: ["ref.txt"], allowedPaths: ["REF.txt"] },
    { referencePaths: ["ref.txt"], protectedPaths: ["REF.txt"] },
    { referencePaths: ["ref.txt"], protectedPaths: ["ref.txt/child"] },
    { referencePaths: ["folder/ref.txt"], allowedPaths: ["folder"] },
    ...[
      ".pi/state",
      ".git/config",
      "é",
      "a b",
      "a\u0000b",
      "../ref",
      "a/ref.",
    ].map((path) => ({ referencePaths: [path] })),
    { referencePaths: ["ref.txt", "ref.txt"] },
  ])
    assert.throws(
      () => parseGoalWorkflowSpec(definition(authority)),
      JSON.stringify(authority),
    );
  assert.deepEqual(
    goalWorkerTools(definition({ protectedPaths: ["ref.txt"] })),
    [],
  );
});

test("generic profile capture binds references without retrofitting legacy authority contracts", () => {
  const spec = parseGoalWorkflowSpec(definition());
  const models = [
    {
      fullId: "fixture/model",
      provider: "fixture",
      id: "model",
      reasoning: true,
    },
  ];
  const selection = {
    executionProfile: {
      name: "Custom",
      definitionFingerprint: workflowDefinitionFingerprint(spec),
      stageOverrides: Object.fromEntries(
        collectWorkflowProfileStageSlots(spec).map((slot) => [
          slot.id,
          { model: "fixture/model", thinking: "medium" },
        ]),
      ),
    },
  };
  const profile = captureGoalWorkflowProfile({
    spec,
    selection,
    availableModels: models,
    currentRuntime: {},
    environmentDigest: "0".repeat(64),
  });
  const childSpec = { ...spec, name: "child-references" };
  const context = {
    profile,
    spec: childSpec,
    bundleDigest: "1".repeat(64),
    availableModels: models,
  };
  const child = captureGoalChildProfile(context);
  assert.doesNotThrow(() => assertGoalChildProfile(context, child));
  const changed = parseGoalWorkflowSpec({
    ...definition({ referencePaths: ["ref.txt"] }),
    name: "child-references",
  });
  assert.throws(
    () => assertGoalChildProfile({ ...context, spec: changed }, child),
    /mismatch/,
  );
  assert.throws(
    () =>
      captureGoalWorkflowProfile({
        spec: changed,
        selection,
        availableModels: models,
        currentRuntime: {},
        environmentDigest: "0".repeat(64),
      }),
    /different definition/,
  );
});

test("recovery reconstitutes v2 identities with exact persisted reference bytes and actual modes; W only seeds", () => {
  const spec = parseGoalWorkflowSpec(
    definition({
      allowedPaths: ["out.txt"],
      referencePaths: ["ref.txt"],
      allowedEffects: ["read", "candidate-write", "verify"],
    }),
  );
  const origin = {
    schemaVersion: 1,
    originId: "fixture",
    repository: "nonGit",
    headDigest: null,
    indexDigest: null,
    files: [{ path: "out.txt", head: null, index: null, worktree: null }],
  };
  const referenceManifest = {
    schemaVersion: 1,
    files: [
      {
        path: "ref.txt",
        sha256: "a".repeat(64),
        bytes: 2,
        lines: 1,
        mode: 0o444,
        links: 1,
      },
    ],
  };
  const baseline = parseGoalWorkspaceBaseline({
    schemaVersion: 2,
    workspaceId: "recovery",
    mode: "mutation",
    scope: ["out.txt"],
    protectedPaths: [],
    inputManifest: ["out.txt"],
    origin,
    referenceManifest,
  });
  const candidate = initialGoalCandidate(baseline);
  assert.equal(
    goalRecoveryBaselineHash(
      spec,
      candidate.workspaceId,
      origin,
      referenceManifest,
    ),
    candidate.baselineHash,
  );
  const seed = {
    generation: 0,
    workspaceId: candidate.workspaceId,
    baselineHash: candidate.baselineHash,
    referenceManifest,
    files: candidate.files,
  };
  assert.deepEqual(
    assertGoalRecoverySeedCurrent(spec, seed, origin, referenceManifest).map(
      (file) => file.path,
    ),
    ["out.txt"],
  );
  assert.throws(
    () => goalRecoveryBaselineHash(spec, candidate.workspaceId, origin),
    /persisted reference manifest/,
  );
  for (const field of ["mode", "sha256"]) {
    const changed = structuredClone(referenceManifest);
    changed.files[0][field] = field === "mode" ? 0o644 : "b".repeat(64);
    assert.notEqual(
      goalRecoveryBaselineHash(spec, candidate.workspaceId, origin, changed),
      candidate.baselineHash,
    );
    assert.throws(
      () => assertGoalRecoverySeedCurrent(spec, seed, origin, changed),
      /references changed/,
    );
  }
  assert.equal(
    goalHash(candidate.files.map((file) => file.path)),
    goalHash(spec.goal.authority.allowedPaths),
  );
});
