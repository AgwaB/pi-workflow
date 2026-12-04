// Inert DATA/native-Context and source-boundary regressions ONLY. These do not
// construct an original Goal, lifetime, grant, receipt, verifier or positive
// authority fixture. No provider, SDK run, authenticated server or disk replay.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import {
  GOAL_CANDIDATE_TOOLS,
  captureGoalNativeReadWitness,
  registerGoalCandidateTools,
  callGoalCandidateTool,
} from "../../.tmp/unit/workflow-goal-workspace-tools.js";
import { goalHash } from "../../.tmp/unit/goal-json.js";
import { pageGoalNativeEvidenceData } from "../../.tmp/unit/goal-native-evidence-page.js";

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const attempt = "inert-data-context";
const snapshotHash = sha("inert snapshot DATA, not authority");
const selector = (offset = 0, recordId = "data.record:1") => ({
  kind: "execution-evidence",
  recordId,
  offset,
});
const result = (
  text = '{"fraction":0.125,"negativeZero":-0}',
  offset = 0,
  recordId = "data.record:1",
) => ({
  schema: "goal-native-execution-evidence-read-v1",
  status: "ok",
  snapshotHash,
  recordId,
  page: pageGoalNativeEvidenceData(text, offset),
});
const call = (id, arguments_) => ({
  role: "assistant",
  content: [
    {
      type: "toolCall",
      id,
      name: "goal_candidate_read",
      arguments: arguments_,
    },
  ],
});
const output = (id, value, text = JSON.stringify(value)) => ({
  role: "toolResult",
  toolCallId: id,
  toolName: "goal_candidate_read",
  isError: false,
  content: [{ type: "text", text }],
});
const turn = (id, params, value) => [call(id, params), output(id, value)];
const witness = (messages) =>
  captureGoalNativeReadWitness({ messages }, attempt);
const registrations = (hint = {}) => {
  const registered = new Map();
  // Registration/schema inspection only: deliberately no transport descriptor.
  registerGoalCandidateTools(
    {
      registerTool(tool) {
        registered.set(tool.name, tool);
      },
      on() {},
      setActiveTools() {},
    },
    { tools: [...GOAL_CANDIDATE_TOOLS], ...hint },
  );
  return registered;
};

const text = await readFile(
  new URL("../../src/workflow-goal-workspace-tools.ts", import.meta.url),
  "utf8",
);
const source = ts.createSourceFile(
  "workflow-goal-workspace-tools.ts",
  text,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TS,
);
function nodes(root, predicate) {
  const found = [];
  function visit(node) {
    if (predicate(node)) found.push(node);
    ts.forEachChild(node, visit);
  }
  visit(root);
  return found;
}
const functionNode = (name) =>
  nodes(
    source,
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  )[0];
const variable = (name) =>
  nodes(
    source,
    (node) =>
      ts.isVariableDeclaration(node) && node.name.getText(source) === name,
  );
const calls = (root, name) =>
  nodes(
    root,
    (node) =>
      ts.isCallExpression(node) && node.expression.getText(source) === name,
  );
const nativeCoverage = variable("assertNativeReadCoverage")[0].initializer;
const originalChannel = functionNode("openGoalCandidateToolChannel");
const dataBranch = nodes(
  originalChannel,
  (node) =>
    ts.isIfStatement(node) &&
    node.expression.getText(source).replace(/\s+/g, " ") ===
      'data.tool === GOAL_CANDIDATE_TOOLS[0] && params.kind === "execution-evidence"',
)[0];

test("absent-binding registration retains the exact two tools and file-only schema", () => {
  assert.deepEqual(GOAL_CANDIDATE_TOOLS, [
    "goal_candidate_read",
    "goal_candidate_write",
  ]);
  const tools = registrations();
  const read = tools.get("goal_candidate_read");
  assert.deepEqual([...tools.keys()], [...GOAL_CANDIDATE_TOOLS]);
  assert.deepEqual(Object.keys(read.parameters), [
    "type",
    "additionalProperties",
    "properties",
    "required",
  ]);
  assert.equal(read.parameters.type, "object");
  assert.equal(read.parameters.additionalProperties, false);
  assert.deepEqual(read.parameters.required, ["path"]);
  assert.deepEqual(Object.keys(read.parameters.properties), [
    "path",
    "cursor",
    "maxPages",
  ]);
  assert.deepEqual(read.parameters.properties.maxPages, {
    type: "integer",
    minimum: 1,
    maximum: 32,
  });
  assert.equal(
    read.description.startsWith("Read admitted editable candidate pages"),
    true,
  );
  assert.equal(read.description.includes("execution-evidence"), false);
  for (const hint of [false, undefined, "true", {}]) {
    assert.deepEqual(
      registrations({ executionEvidence: hint }).get("goal_candidate_read")
        .parameters,
      read.parameters,
    );
  }
});

test("a true UI hint adds an exclusive DATA schema but cannot add a tool or binding", () => {
  const plain = registrations().get("goal_candidate_read");
  const hinted = registrations({ executionEvidence: true }).get(
    "goal_candidate_read",
  );
  const [file, data] = hinted.parameters.oneOf;
  assert.deepEqual(file, plain.parameters);
  assert.equal(data.additionalProperties, false);
  assert.deepEqual(Object.keys(data.properties), [
    "kind",
    "recordId",
    "offset",
  ]);
  assert.deepEqual(data.required, ["kind", "recordId", "offset"]);
  assert.equal(data.properties.kind.const, "execution-evidence");
  assert.equal(data.properties.recordId.maxLength, 128);
  assert.equal(data.properties.offset.maximum, Number.MAX_SAFE_INTEGER);
  assert.equal(hinted.description.endsWith(plain.description), true);
  assert.match(hinted.description, /never permission or source-file coverage/);
  assert.match(hinted.description, /page\.nextOffset/);
  assert.match(hinted.description, /verbatim strings in page\.text/);
});

test("legacy empty native witness has the unchanged field set and exact roots", () => {
  assert.deepEqual(witness([]), {
    schema: "goal-native-read-context-v1",
    attemptRoot: goalHash({
      domain: "goal-native-read-attempt-v1",
      attemptKey: attempt,
    }),
    contextRoot: sha("goal-native-read-context-root-v1\0" + "0:0"),
    readRoot: sha("goal-native-read-root-v1\0" + "0"),
    coverage: "none",
    readOperations: 0,
    readToolResults: 0,
    sourceChars: 0,
    retainedToolResultChars: 0,
  });
});

test("DATA text is observed in its own frozen native branch, never file coverage", () => {
  const data = result();
  const observed = witness(turn("data-only", selector(), data));
  assert.equal(
    observed.coverage,
    "complete",
    "Context linkage only, NOT original ACK/permission proof",
  );
  assert.equal(observed.readRoot, witness([]).readRoot);
  assert.equal(observed.readOperations, 0);
  assert.equal(observed.readToolResults, 0);
  assert.equal(observed.sourceChars, 0);
  assert.deepEqual(Object.keys(observed.executionEvidence), [
    "root",
    "operations",
    "toolResults",
    "chars",
  ]);
  assert.equal(observed.executionEvidence.operations, 1);
  assert.equal(observed.executionEvidence.toolResults, 1);
  assert.equal(observed.executionEvidence.chars, data.page.text.length);
  assert.equal(observed.retainedToolResultChars, JSON.stringify(data).length);
  assert.equal(Object.isFrozen(observed), true);
  assert.equal(Object.isFrozen(observed.executionEvidence), true);
  assert.equal(data.page.text, '{"fraction":0.125,"negativeZero":-0}');
});

test("mixed file/DATA Context retains the separate file root/count/census", () => {
  const file = {
    status: "ok",
    path: "missing.txt",
    artifact: null,
    expectedDigest: goalHash(null),
    page: {
      encoding: "utf8",
      content: "",
      returnedBytes: 0,
      returnedLines: 0,
      nextCursor: null,
      eof: true,
    },
  };
  const fileTurn = turn("file", { path: "missing.txt", cursor: "" }, file);
  const old = witness(fileTurn);
  const mixed = witness([...fileTurn, ...turn("data", selector(), result())]);
  for (const key of [
    "readRoot",
    "readOperations",
    "readToolResults",
    "sourceChars",
  ])
    assert.equal(mixed[key], old[key]);
  assert.equal(Object.hasOwn(old, "executionEvidence"), false);
  assert.equal(mixed.readOperations, 1);
  assert.equal(mixed.executionEvidence.operations, 1);
  assert.throws(() => witness(turn("file-is-not-data", selector(), file)));
  assert.throws(() =>
    witness(turn("data-is-not-file", { path: "missing.txt" }, result())),
  );
});

test("UTF-8 DATA pages retain scalar boundaries, full census and literal fractional/-0 strings", () => {
  const raw = "a".repeat(2047) + '🙂漢{"x":0.25,"z":-0}';
  const first = result(raw),
    second = result(raw, first.page.nextOffset);
  assert.equal(first.page.bytes, 2047);
  assert.equal(second.page.offset, 2047);
  assert.equal(first.page.text + second.page.text, raw);
  assert.equal(second.page.eof, true);
  assert.equal(first.page.sha256, sha(raw));
  const observed = witness([
    ...turn("utf8-0", selector(), first),
    ...turn("utf8-1", selector(2047), second),
  ]);
  assert.equal(observed.executionEvidence.operations, 2);
  assert.equal(observed.executionEvidence.chars, raw.length);
  assert.equal(observed.sourceChars, 0);
  for (const offset of [2048, 2049, 2050])
    assert.throws(() => pageGoalNativeEvidenceData(raw, offset), /splits/);
});

test("selectors reject unknown/missing/mixed fields before dispatch, without inventing paths", async () => {
  const read = registrations({ executionEvidence: true }).get(
    "goal_candidate_read",
  );
  const bad = [
    { ...selector(), kind: "other" },
    { recordId: "data", offset: 0 },
    { kind: "execution-evidence", offset: 0 },
    { kind: "execution-evidence", recordId: "data" },
    ...["path", "cursor", "maxPages", "operation", "content", "write"].map(
      (key) => ({ ...selector(), [key]: key === "maxPages" ? 2 : "forbidden" }),
    ),
  ];
  for (const params of bad) {
    assert.throws(() => witness([call("invalid", params)]));
    await assert.rejects(
      read.execute("invalid", params),
      /exclusive|unsupported|record ID|offset/,
    );
    await assert.rejects(
      callGoalCandidateTool(
        { tools: [] },
        "invalid",
        "goal_candidate_read",
        params,
      ),
      /exclusive|unsupported|record ID|offset/,
    );
  }
});

test("DATA record IDs are canonical bounded public selectors, not path/coercion authority", () => {
  for (const recordId of [
    "",
    "a".repeat(129),
    "../data",
    "/data",
    ".data",
    "_data",
    "a b",
    "a\n",
    "é",
    1,
  ]) {
    assert.throws(
      () => witness([call("bad-id", selector(0, recordId))]),
      /record ID/,
    );
  }
  const recordId = "A" + "a_:.9-".repeat(21) + "z";
  assert.equal(recordId.length, 128);
  assert.equal(
    witness(
      turn("bounded-id", selector(0, recordId), result("DATA", 0, recordId)),
    ).executionEvidence.operations,
    1,
  );
});

test("DATA offsets reject -0, fractions, overflow and coercion before JSON can normalize them", async () => {
  const read = registrations({ executionEvidence: true }).get(
    "goal_candidate_read",
  );
  for (const offset of [
    -0,
    -1,
    0.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    "0",
    null,
    new Number(0),
  ]) {
    assert.throws(() => witness([call("bad-offset", selector(offset))]));
    await assert.rejects(read.execute("bad-offset", selector(offset)));
    await assert.rejects(
      callGoalCandidateTool(
        { tools: [] },
        "bad-offset",
        "goal_candidate_read",
        selector(offset),
      ),
    );
  }
  assert.equal(
    witness([call("safe-upper-bound", selector(Number.MAX_SAFE_INTEGER))])
      .coverage,
    "incomplete",
  );
});

test("proxy/getter/toJSON/coercion side effects stay zero in Context and client validation", async () => {
  let effects = 0;
  const proxy = new Proxy(selector(), {
    ownKeys() {
      effects++;
      throw new Error("proxy trap");
    },
    get() {
      effects++;
      throw new Error("proxy get");
    },
    getPrototypeOf() {
      effects++;
      throw new Error("proxy prototype");
    },
  });
  const accessor = Object.defineProperty(
    { kind: "execution-evidence", recordId: "data" },
    "offset",
    {
      enumerable: true,
      get() {
        effects++;
        return 0;
      },
    },
  );
  const coercion = {
    toString() {
      effects++;
      return "data";
    },
  };
  const json = {
    ...selector(),
    toJSON() {
      effects++;
      return selector();
    },
  };
  const read = registrations({ executionEvidence: true }).get(
    "goal_candidate_read",
  );
  for (const params of [proxy, accessor, selector(0, coercion), json]) {
    assert.throws(() => witness([call("hostile", params)]));
    await assert.rejects(read.execute("hostile", params));
    await assert.rejects(
      callGoalCandidateTool(
        { tools: [] },
        "hostile",
        "goal_candidate_read",
        params,
      ),
    );
  }
  assert.equal(effects, 0);
  const hidden = Object.defineProperty(selector(), "offset", {
    value: 0,
    enumerable: false,
  });
  await assert.rejects(read.execute("hidden", hidden), /hidden/);
});

test("DATA result wrapper/page enforce exact fields, safe counters, hashes, EOF and UTF-8 census", () => {
  const original = result("🙂DATA");
  const pages = [
    { ...original.page, bytes: 1 },
    { ...original.page, offset: 1 },
    { ...original.page, nextOffset: 1 },
    { ...original.page, totalBytes: 128 * 1024 * 1024 + 1 },
    { ...original.page, totalBytes: -1 },
    { ...original.page, totalBytes: 0.5 },
    { ...original.page, eof: false },
    { ...original.page, sha256: "a".repeat(64) },
    { ...original.page, sha256: sha("🙂DATA") + "\n" },
    { ...original.page, text: "\ud800" },
    {
      ...original.page,
      text: "x".repeat(2049),
      bytes: 2049,
      totalBytes: 2049,
      nextOffset: 2049,
    },
    { ...original.page, path: "fake.txt" },
    { ...original.page, schema: "unknown" },
  ];
  for (const page of pages)
    assert.throws(() =>
      witness(turn("bad-page", selector(), { ...original, page })),
    );
  for (const change of [
    { status: "unknown" },
    { status: "blocked" },
    { recordId: "other" },
    { snapshotHash: "not-a-hash" },
    { snapshotHash: snapshotHash + "\n" },
    { schema: "unknown" },
    { path: "fake.txt" },
  ])
    assert.throws(() =>
      witness(turn("bad-result", selector(), { ...original, ...change })),
    );
  const negativeZero = JSON.stringify(original).replace(
    '"offset":0',
    '"offset":-0',
  );
  assert.throws(
    () =>
      witness([
        call("negative-zero-result", selector()),
        output("negative-zero-result", null, negativeZero),
      ]),
    /census/,
  );
});

test("DATA leaves bind operation IDs, record IDs, snapshot hashes and actual native text", () => {
  const original = result("DATA");
  const base = witness(turn("original", selector(), original));
  for (const [id, params, data] of [
    ["other-id", selector(), original],
    [
      "original",
      selector(0, "other-record"),
      { ...original, recordId: "other-record" },
    ],
    [
      "original",
      selector(),
      { ...original, snapshotHash: sha("other snapshot") },
    ],
    ["original", selector(), result("OTHER DATA")],
  ])
    assert.notEqual(
      witness(turn(id, params, data)).executionEvidence.root,
      base.executionEvidence.root,
    );
  const ignoredDetails = {
    ...output("original", original),
    details: result("UNSEEN DATA"),
  };
  assert.equal(
    witness([call("original", selector()), ignoredDetails]).executionEvidence
      .root,
    base.executionEvidence.root,
  );
  assert.equal(
    Object.hasOwn(
      witness([
        { role: "user", content: JSON.stringify(original) },
        {
          role: "assistant",
          content: [{ type: "text", text: JSON.stringify(original) }],
        },
      ]),
      "executionEvidence",
    ),
    false,
  );
});

test("missing/foreign/duplicate/error/fragmented/UNKNOWN native linkage cannot become complete DATA coverage", () => {
  const data = result("DATA"),
    good = turn("linked", selector(), data);
  const missing = witness([good[0]]);
  assert.equal(missing.coverage, "incomplete");
  assert.equal(missing.executionEvidence.operations, 0);
  for (const messages of [
    [good[1]],
    [good[0], { ...good[1], toolCallId: "foreign" }],
    [good[0], good[0]],
    [...good, good[1]],
    [good[0], { ...good[1], isError: true }],
    [
      good[0],
      {
        ...good[1],
        content: [
          { type: "text", text: "{}" },
          { type: "text", text: "{}" },
        ],
      },
    ],
    turn("unknown", selector(), {
      status: "unknown",
      message: "inert negative fixture",
    }),
  ])
    assert.throws(() => witness(messages));
});

test("DATA IDs cannot alias a file batch's hidden page operation IDs in either order", () => {
  // Generic negative Context only: no original channel/receipt/authority fixture.
  const batch = {
    schema: "goal-candidate-read-batch-v1",
    status: "ok",
    eof: true,
    stopReason: "eof",
    requestedPages: 2,
    returnedPages: 2,
    path: "missing.txt",
    artifact: null,
    expectedDigest: goalHash(null),
    pages: ["batch", "data"].map((operationId) => ({
      operationId,
      page: {
        encoding: "utf8",
        content: "",
        returnedBytes: 0,
        returnedLines: 0,
        nextCursor: null,
        eof: true,
      },
    })),
  };
  const file = turn("batch", { path: "missing.txt", maxPages: 2 }, batch);
  const data = turn("data", selector(), result("DATA"));
  assert.throws(() => witness([...file, ...data]), /duplicated/);
  assert.throws(() => witness([...data, ...file]), /duplicated/);
});

test("native DATA does not weaken the existing retained Context ceilings", () => {
  const messages = [];
  for (let i = 0; i < 160; i++)
    messages.push(...turn(`large-${i}`, selector(), result("x".repeat(2048))));
  assert.throws(() => witness(messages), /exceeds its ceiling/);
  assert.throws(
    () =>
      witness(
        Array.from({ length: 4097 }, () => ({ role: "user", content: "DATA" })),
      ),
    /unbounded array/,
  );
});

test("trusted binding is a host-only exact port; wrong/missing binding and actor hints fail closed in source", () => {
  const binding = functionNode("captureNativeEvidenceBinding").getText(source);
  assert.match(binding, /\["snapshotHash", "requiredRecords", "read"\]/);
  assert.match(binding, /nativeEvidenceHash\(snapshotHash\)/);
  assert.match(binding, /duplicate required record ID/);
  assert.match(
    originalChannel.getText(source),
    /captureNativeEvidenceBinding\(\s*input\.executionEvidence,?\s*\)/,
  );
  const validation = variable("validate")[0].initializer.getText(source);
  assert.match(validation, /nativeReadParams\(params\)/);
  assert.match(validation, /!executionEvidence/);
  assert.match(validation, /original execution evidence binding unavailable/);
  assert.equal(
    calls(originalChannel, "captureNativeEvidenceBinding").length,
    1,
  );
  const serializedChannel = variable("channel").find(
    (node) =>
      node.getStart(source) > originalChannel.getStart(source) &&
      node.end < originalChannel.end,
  );
  assert.match(
    serializedChannel.getText(source),
    /executionEvidence \? \{ executionEvidence: true as const \} : \{\}/,
  );
  assert.doesNotMatch(
    serializedChannel.getText(source),
    /requiredRecords|\.read\(/,
  );
  for (const name of [
    "GoalExecutionEvidenceReadBinding",
    "GoalExecutionEvidenceReadResult",
  ]) {
    const declaration = nodes(
      source,
      (node) => ts.isTypeAliasDeclaration(node) && node.name.text === name,
    )[0];
    assert.ok(
      declaration.modifiers.some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      ),
    );
  }
});

test("DATA read is inside the original synchronous reservation/hold/intent/current/peer protocol", () => {
  assert.ok(dataBranch);
  const compact = node => node.getText(source).replace(/\s+/g, " ").replace(/\(\s+/g, "(");
  const body = compact(dataBranch.thenStatement);
  const request = compact(variable("request")[0].initializer);
  assert.ok(
    request.indexOf("operations.set(data.toolCallId, operation)") <
      request.indexOf("operation.promise = track(queue.then"),
  );
  assert.ok(
    request.indexOf("await waitWhileHeld(operation)") < request.indexOf(body),
  );
  assert.ok(
    request.indexOf("operation.authority = await check()") <
      request.indexOf(body),
  );
  assert.ok(
    request.indexOf(
      "validate();",
      request.indexOf("operation.promise = track(queue.then"),
    ) < request.indexOf(body),
  );
  const read = body.indexOf(
    "await binding.read(params.recordId, params.offset)",
  );
  for (const guard of [
    "creationAttempted = true",
    "writeJsonExclusive",
    "operation.owned = true",
    "syncFileAndDirectory",
    "await check(operation); evidenceLive();",
  ]) {
    assert.ok(body.indexOf(guard) >= 0 && body.indexOf(guard) < read, guard);
  }
  assert.match(body, /departedPeers\.has\(operation\.peer\)/);
  assert.match(body, /operation\.phase === "unknown"/);
  assert.match(body, /binding\.snapshotHash/);
  assert.ok(body.indexOf('phase: "awaiting-ack"') > read);
  assert.ok(
    body.indexOf('operation.phase = "awaiting-ack"') >
      body.indexOf("writeJsonAtomicDurable"),
  );
  assert.equal(
    calls(dataBranch, "resolveGoalWorkspaceReadableSource").length,
    0,
  );
  assert.equal(
    nodes(
      dataBranch,
      (node) =>
        ts.isCallExpression(node) &&
        /input\.(workspace|sourceProgress)/.test(
          node.expression.getText(source),
        ),
    ).length,
    0,
  );
  assert.equal(calls(dataBranch, "goalWorkspacePathCheck").length, 0);
  assert.match(body, /operation\.executionEvidence = result/);
  assert.match(body, /record epoch changed/);
});

test("ACK/UNKNOWN settlement remains shared, and FS proof runs before separate DATA coverage", () => {
  const complete = variable(
    "assertCompleteSourceReadCoverage",
  )[0].initializer.getText(source);
  assert.match(
    complete,
    /!operation\.owned \|\| !operation\.peer \|\| operation\.phase !== "settled" \|\| !operation\.acknowledged/,
  );
  assert.match(complete, /intent\.params\?\.path === path/);
  const ack = nodes(
    originalChannel,
    (node) =>
      ts.isMethodDeclaration(node) &&
      node.name.getText(source) === "onAcknowledged",
  )[0].getText(source);
  assert.match(ack, /operation\.peer !== peer/);
  assert.match(ack, /operation\.fingerprint !== requestFingerprint/);
  assert.match(
    ack,
    /operation\.phase !== "awaiting-ack" \|\| !operation\.owned/,
  );
  assert.ok(
    ack.indexOf('phase: "settled"') <
      ack.indexOf(
        "operation.acknowledged = true;",
        ack.indexOf('phase: "settled"'),
      ),
  );
  assert.match(
    originalChannel.getText(source),
    /original authenticated connection lost before ACK settlement/,
  );
  const coverage = nativeCoverage.getText(source).replace(/\s+/g, " ");
  assert.equal(
    nativeCoverage.body.statements[0].getText(source),
    "assertCompleteSourceReadCoverage(expected);",
  );
  assert.match(
    coverage,
    /observed\.attemptRoot !== nativeReadAttemptRoot\(input\.attemptKey\)/,
  );
  assert.match(coverage, /result !== operation\.executionEvidence/);
  assert.match(coverage, /data\.root !== nativeEvidenceRoot\(evidenceLeaves\)/);
  assert.match(coverage, /data\.operations !== evidenceLeaves\.size/);
  assert.match(coverage, /data\.toolResults !== evidenceLeaves\.size/);
  assert.match(coverage, /executionEvidence\?\.requiredRecords/);
  assert.match(coverage, /if \(!pages\?\.length\)/);
  assert.match(coverage, /let nextOffset = 0, eof = false/);
  assert.match(coverage, /eof \|\| page\.offset !== nextOffset/);
  assert.match(
    coverage,
    /page\.sha256 !== first\.sha256 \|\| page\.totalBytes !== first\.totalBytes/,
  );
  assert.match(
    coverage,
    /!eof \|\| nextOffset !== first\.totalBytes \|\| hash\.digest\("hex"\) !== first\.sha256/,
  );
  assert.equal(calls(nativeCoverage, "readFile").length, 0);
  assert.equal(
    calls(nativeCoverage, "resolveGoalWorkspaceReadableSource").length,
    0,
  );
});

test("safe DATA client dispatch precedes file batching and leaves legacy timeout/codec unchanged", () => {
  const dispatch = functionNode("executeGoalCandidateReadBatch").getText(
    source,
  );
  assert.ok(
    dispatch.indexOf("nativeReadParams(input)") <
      dispatch.indexOf("JSON.parse(goalJson(input))"),
  );
  assert.ok(
    dispatch.indexOf("GOAL_CANDIDATE_TOOLS[0], selected, signal") <
      dispatch.indexOf("batchAbortSignal(signal)"),
  );
  const direct = functionNode("callGoalCandidateTool").getText(source);
  assert.ok(
    direct.indexOf("nativeReadParams(params)") <
      direct.indexOf("await exchange("),
  );
  assert.match(
    functionNode("batchAbortSignal").getText(source),
    /GOAL_AUTHENTICATED_ACTIVE_TIMEOUT/,
  );
  assert.doesNotMatch(
    functionNode("nativeEvidenceReadResult").getText(source),
    /goalWorkflowJson|Number\(text\)|JSON\.parse\(text\)/,
  );
  assert.match(
    functionNode("immutableNativeReadWitness").getText(source),
    /Object\.freeze\(\{ root, operations, toolResults, chars \}\)/,
  );
});
