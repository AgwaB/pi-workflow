// Negative/static checks only. No original lifetime, held queue, SDK grant,
// affirmative UI or physical request is fabricated by these tests.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createGoalHostWorkQueue } from "../../.tmp/unit/goal-host-work.js";
test("original queue start restriction cannot be acquired with lifetime labels",()=>{
  let effects=0;
  assert.throws(()=>createGoalHostWorkQueue({lifetime:{rootRunId:"not-authority"},stopOwned:async()=>{effects++;}}),/original|host|lifetime/i);
  assert.equal(effects,0);
});
test("source: original queue exposes a synchronous hold restriction, never effect permission",async()=>{
  const source=await readFile(new URL("../../src/goal-host-work.ts",import.meta.url),"utf8");
  const match=source.match(/    assertMayStartRequest\(\) \{([\s\S]*?)\n    \},/);
  assert.ok(match);
  assert.match(match[1],/assertWorkflowGoalHostLifetimeCurrent\(lifetime\)/);
  assert.match(match[1],/if \(holds\) throw new Error/);
  assert.doesNotMatch(match[1],/\bawait\b|\breturn\b|createGoalRequestBudget|approve|reserve|grant/i);
});
