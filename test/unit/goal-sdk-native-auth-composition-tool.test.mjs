import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { initialSdkTest } from './helpers/initial-sdk-lane.mjs';

initialSdkTest("composition qualification accepts only explicit fixed technical cases", async () => {
  const { compositionArguments } = await import("../../tools/release/qualify-goal-sdk-native-auth-composition.mjs");
  assert.equal(compositionArguments(["--case", "normal"]), "normal");
  assert.equal(compositionArguments(["--case", "refuse"]), "refuse");
  assert.throws(() => compositionArguments([]));
  assert.throws(() => compositionArguments(["--case", "normal", "--sdk", "/other"]));
});
test("SOURCE calls native projection and native stream, no runtime-key mutation or alternate provider", async () => {
  const source = await readFile(new URL("../../tools/release/qualify-goal-sdk-native-auth-composition.mjs", import.meta.url), "utf8");
  assert.ok(source.includes("await nativePrepare.call(agent, request, signal)"));
  assert.ok(source.includes("return projected;"));
  assert.ok(source.includes("nativeStream.call(agent, model, context"));
  assert.ok(source.includes("assert.equal(options.signal, frame.signal)"));
  assert.ok(source.includes("operation.stop(); await operation.settled"));
  assert.ok(source.includes("return { ...event.payload, max_output_tokens: 64 }"));
  assert.ok(source.includes("assert.equal(agent.getApiKey, undefined)"));
  assert.ok(source.includes("agent.getApiKey = nativeAuthCallback"));
  assert.ok(source.includes("assert.equal(options.apiKey, frame.apiKey)"));
  assert.doesNotMatch(source, /\.setRuntimeApiKey\(|\.registerProvider\(/);
});
