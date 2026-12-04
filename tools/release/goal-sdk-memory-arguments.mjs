import assert from "node:assert/strict";
import { isAbsolute, normalize } from "node:path";
import { types } from "node:util";

const FLAGS = new Set(["--print", "--no-session", "--no-context-files", "--no-tools", "--no-skills", "--no-extensions"]);
const VALUES = new Set(["--mode", "--session-id", "--exclude-tools", "--system-prompt", "--model", "--thinking", "--tools", "--extension"]);
const THINKING = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const FAIL = "Memory SDK entry requires the exact supported headless argument contract";
function string(value) {
  assert.ok(typeof value === "string" && !value.includes("\0") && Buffer.from(value, "utf8").toString("utf8") === value, FAIL);
  return value;
}

/** No SDK import, file/model/auth lookup, defaults, fuzzy matching or authority. */
export function snapshotMemoryHeadlessArguments(input) {
  assert.ok(Array.isArray(input) && !types.isProxy(input), FAIL);
  const length = Object.getOwnPropertyDescriptor(input, "length")?.value;
  assert.ok(Number.isSafeInteger(length) && length >= 1 && length <= 16384 && Reflect.ownKeys(input).length === length + 1, FAIL);
  const args = [];
  let bytes = 0;
  for (let i = 0; i < length; i++) {
    const property = Object.getOwnPropertyDescriptor(input, String(i));
    assert.ok(property && "value" in property && property.enumerable, FAIL);
    const value = string(property.value); bytes += Buffer.byteLength(value);
    assert.ok(bytes <= 1024 * 1024, FAIL); args.push(value);
  }
  const values = new Map(), flags = new Set(), extensions = [];
  const prompt = args.at(-1);
  assert.ok(prompt.length > 0 && !prompt.startsWith("-") && !prompt.startsWith("@"), FAIL);
  for (let i = 0; i < args.length - 1; i++) {
    const key = args[i];
    if (FLAGS.has(key)) {
      assert.ok(!flags.has(key), FAIL); flags.add(key); continue;
    }
    assert.ok(VALUES.has(key) && i + 1 < args.length - 1, FAIL);
    const value = args[++i];
    assert.ok(value.length > 0, FAIL);
    if (key === "--extension") {
      assert.ok(isAbsolute(value) && normalize(value) === value && !value.includes("\\") && !extensions.includes(value), FAIL);
      extensions.push(value);
    } else {
      assert.ok(!values.has(key), FAIL); values.set(key, value);
    }
  }
  assert.equal(values.get("--mode"), "json", FAIL);
  for (const required of ["--print", "--no-context-files", "--no-skills", "--no-extensions"]) assert.ok(flags.has(required), FAIL);
  assert.equal(values.get("--exclude-tools"), "subagent", FAIL);
  assert.equal(flags.has("--no-session"), !values.has("--session-id"), FAIL);
  const sessionId = values.get("--session-id");
  if (sessionId !== undefined) assert.match(sessionId, /^[A-Za-z0-9._-]{1,128}$/, FAIL);
  const model = values.get("--model"), thinking = values.get("--thinking"), systemPrompt = values.get("--system-prompt");
  assert.ok(typeof model === "string" && /^[A-Za-z0-9_-]+\/[^\s:]+$/.test(model), FAIL);
  assert.ok(THINKING.has(thinking) && typeof systemPrompt === "string", FAIL);
  assert.equal(flags.has("--no-tools"), !values.has("--tools"), FAIL);
  const tools = flags.has("--no-tools") ? [] : values.get("--tools").split(",");
  assert.ok(tools.every(name => /^[A-Za-z][A-Za-z0-9_:-]*$/.test(name)) && new Set(tools).size === tools.length && !tools.includes("subagent"), FAIL);
  return Object.freeze({ args: Object.freeze(args), model, thinking, systemPrompt, sessionId,
    tools: Object.freeze(tools), extensions: Object.freeze(extensions), prompt });
}

/** Compare against the ACTUAL public SDK parser result; do not recreate it as authority. */
export function assertMemorySdkParsedArguments(snapshot, parsed) {
  assert.deepEqual(parsed.diagnostics, [], FAIL);
  assert.ok(parsed.unknownFlags instanceof Map && parsed.unknownFlags.size === 0, FAIL);
  assert.deepEqual(parsed.fileArgs, [], FAIL); assert.deepEqual(parsed.messages, [snapshot.prompt], FAIL);
  assert.equal(parsed.mode, "json", FAIL); assert.equal(parsed.print, true, FAIL);
  assert.equal(parsed.model, snapshot.model, FAIL); assert.equal(parsed.thinking, snapshot.thinking, FAIL);
  assert.equal(parsed.systemPrompt, snapshot.systemPrompt, FAIL); assert.equal(parsed.sessionId, snapshot.sessionId, FAIL);
  assert.equal(parsed.noSession === true, snapshot.sessionId === undefined, FAIL);
  assert.equal(parsed.noTools === true, snapshot.tools.length === 0, FAIL);
  assert.deepEqual(parsed.tools ?? [], snapshot.tools, FAIL); assert.deepEqual(parsed.extensions ?? [], snapshot.extensions, FAIL);
  for (const field of ["noContextFiles", "noSkills", "noExtensions"]) assert.equal(parsed[field], true, FAIL);
  assert.deepEqual(parsed.excludeTools, ["subagent"], FAIL);
}
