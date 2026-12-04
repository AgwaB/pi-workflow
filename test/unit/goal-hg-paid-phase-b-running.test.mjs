// HG: driver phase B must accept the genuine release at REAL driver entry. The session moves
// "approved" -> "running" (launched) BEFORE it invokes the driver, so phase B binds the live
// running grant, never the pre-launch "approved" phase. ID: there is no paid screen; the Goal
// consent is the only human decision and the release is the session's own synchronous check.
// Real session, real grant check. Offline; synthetic consent; no ports/wire.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createGoalExecutionSession, goalExecutionRequestFingerprint, assertGoalExecutionDriverGrantCurrent } from '../../.tmp/unit/goal-execution-session.js';

const hash = c => c.repeat(64);
const PROFILE = hash('3'), SNAPSHOT = hash('b'), CANDIDATE = hash('2');
const factoryText = await readFile(new URL('../../src/goal-execution-native-factory.ts', import.meta.url), 'utf8');

async function consentThenLaunch(t, { refuse = false, driverCheck } = {}) {
  const owner = Object.freeze({}), stop = new AbortController(), observed = [], releases = [];
  let grantSeen;
  const session = createGoalExecutionSession({ ownerId: 'hg-owner', owner, epoch: 0, stopped: stop.signal,
    profiles: [{ id: 'paid', kind: 'paid', profileHash: PROFILE }],
    assertLive(actual) { assert.equal(actual, owner); },
    async captureSnapshot() { return { candidateHash: CANDIDATE, profileHash: PROFILE, snapshotHash: SNAPSHOT }; },
    async assertSnapshotCurrent() {},
    assertPaidAuthority(snapshot) { if (refuse) throw Error('outside the consented envelope'); releases.push(snapshot.snapshotHash); },
    async driver(input) {
      observed.push(session.status({ operationId: input.request.operationId, requestFingerprint: input.request.requestFingerprint }).phase);
      grantSeen = input.grant;
      observed.push((driverCheck ?? ((g, o) => assertGoalExecutionDriverGrantCurrent(g, o, 0, input.request.operationId, PROFILE, input.snapshot.snapshotHash)))(input.grant, owner));
      throw Error('HG test stops after phase B (no ports/wire)');
    },
    async createExclusive() { return 'created'; }, async update() {},
  });
  t.after(() => session.stop().catch(() => undefined));
  const origin = {}, submitted = { operationId: 'op-hg', profileId: 'paid', expectedCandidateHash: CANDIDATE };
  const request = { ...submitted, requestFingerprint: goalExecutionRequestFingerprint(submitted) };
  const identity = { operationId: 'op-hg', requestFingerprint: request.requestFingerprint };
  await session.request(request, origin); session.acknowledgeSubmission(origin, identity);
  const launched = await session.advance(identity);
  return { launched, observed, releases, owner, grantSeen, session };
}

test('HG: consent -> session launch -> driver-entry phase B accepts the running paid grant', async t => {
  const r = await consentThenLaunch(t);
  assert.deepEqual(r.observed, ['running', 'paid'], 'phase B binds the launched driver-entry phase');
  assert.deepEqual(r.releases, [SNAPSHOT, SNAPSHOT], 'released before approved and again before launch');
  assert.equal(r.launched.phase, 'unknown'); // driver threw on purpose after phase B; no retry
  assert.match(r.launched.error, /stops after phase B/);
  assert.throws(() => assertGoalExecutionDriverGrantCurrent(r.grantSeen, r.owner, 0, 'op-hg', PROFILE, SNAPSHOT), /unavailable/,
    'the grant dies with the driver call');
});

test('HG: phase B refuses a grant for another snapshot/profile/owner', async t => {
  for (const wrong of [(g, o) => assertGoalExecutionDriverGrantCurrent(g, {}, 0, 'op-hg', PROFILE, SNAPSHOT),
    (g, o) => assertGoalExecutionDriverGrantCurrent(g, o, 0, 'op-hg', PROFILE, hash('9')),
    (g, o) => assertGoalExecutionDriverGrantCurrent(g, o, 0, 'op-hg', hash('8'), SNAPSHOT),
    (g, o) => assertGoalExecutionDriverGrantCurrent(g, o, 1, 'op-hg', PROFILE, SNAPSHOT)]) {
    const r = await consentThenLaunch(t, { driverCheck: (g, o) => { try { wrong(g, o); return 'accepted'; } catch { return 'refused'; } } });
    assert.deepEqual(r.observed, ['running', 'refused']);
  }
});

test('HG: a refused consent-envelope check launches no driver; nothing is asked', async t => {
  const r = await consentThenLaunch(t, { refuse: true });
  assert.equal(r.launched.phase, 'unknown'); assert.deepEqual(r.observed, []); assert.deepEqual(r.releases, []);
});

test('HG SOURCE: phase B checks release, definition and the running grant BEFORE fixed ports', () => {
  const driver = factoryText.slice(factoryText.indexOf('async driver({ request, capture, grant, signal })'));
  const produce = driver.indexOf('ports = produceWorkflowGoalPaidFixedPorts(lifetime)');
  for (const step of ['fail("PAID_RELEASE_REQUIRED")', 'fail("PAID_CONSENT_DEFINITION_DRIFT")', 'fail("PAID_RELEASE_REQUEST_MISMATCH")',
    'assertGoalExecutionDriverGrantCurrent(grant, lifetime, 0, operationId, profileHash, snapshot.snapshotHash) !== "paid"',
    'paidRequestsUnchangedSinceView(entry.requestLedger, ledger.used)', 'PAID_FRAME_OUTSIDE_CONSENT'])
    assert.ok(driver.indexOf(step) > 0 && driver.indexOf(step) < produce, step);
  assert.doesNotMatch(factoryText, /status\.phase === "approved"/);
});
