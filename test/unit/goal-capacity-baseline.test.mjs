// Intentionally failing UNFIXED contract baseline. Not an observed private Root refusal.
import test from 'node:test';
import assert from 'node:assert/strict';
import {capacityFixture,capacityReceipt} from './goal-capacity-fixture.mjs';
test('LS-CAPACITY baseline: scheduler continuation must forward the exact existing issued grant',async t=>{
 const f=await capacityFixture(t);await f.hold();
 const first=await f.schedule();assert.equal(first.tasks[0].status,'pending');
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].result.kind,'capacity');assert.equal(f.calls[0].phaseAtReturn,'issued');assert.equal(f.counts().transports,0);
 await f.expire();const second=await f.schedule();assert.equal(second.tasks[0].status,'running');
 assert.equal(f.calls.length,2);assert.equal(f.counts().transports,1);
 console.log(JSON.stringify(capacityReceipt(f)));
 // Actual issueWorkflowLaunchAuthority retains record.grant; actual engine
 // creates and transfers a distinct equal-value object on its second pass.
 assert.strictEqual(f.calls[1].launch.authority,f.calls[1].record.grant,'same attempt re-issued a new grant reference instead of continuing original ownership');
});
