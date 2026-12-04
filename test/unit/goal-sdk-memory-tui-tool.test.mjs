import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';

initialSdkTest("UI qualifier refuses arbitrary arguments before imports or side effects", async () => {
  const { qualifyMemoryTui } = await import("../../tools/release/qualify-goal-sdk-memory-tui.mjs");
  await assert.rejects(qualifyMemoryTui([]), assert.AssertionError);
  await assert.rejects(qualifyMemoryTui(["--case", "startup", "--sdk", "/other"]), assert.AssertionError);
});
test("SOURCE genuine public SDK UI has no replacement terminal, fake ExtensionAPI or prompt", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-memory-tui.mjs", import.meta.url), "utf8");
  assert.ok(source.includes("process.stdin.isTTY && process.stdout.isTTY"));
  assert.ok(source.includes('new sdk.InteractiveMode(runtime, { tuiMode: "inline" })'));
  assert.ok(source.includes("await ui.init()")); assert.ok(source.includes("ui.stop()"));
  assert.ok(source.includes("await runtime.dispose()"));
  assert.doesNotMatch(source, /terminal:\s|\.prompt\(|registerHooks|installSdkCandidateLoader|ctx\.ui\s*=/);
});
test("SOURCE host auth is the actual SDK UI registry, with only NONSECRET memory services", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-memory-tui.mjs", import.meta.url), "utf8");
  assert.ok(source.includes("credentials: storage.AuthStorage.inMemory"));
  assert.ok(source.includes("modelsStore: new ai.InMemoryModelsStore()"));
  assert.ok(source.includes("sdk.discoverAndLoadExtensions([extension, observer]"));
  assert.ok(source.includes("ctx.modelRegistry.startRequestAuthOperation"));
  assert.ok(source.includes('started.mode, "tui"')); assert.ok(source.includes("started.hasUI, true"));
  assert.ok(source.includes("record.extension.shutdowns, 1"));
});
