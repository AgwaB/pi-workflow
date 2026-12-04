import assert from 'node:assert/strict';
import test from 'node:test';
import { freezeGoalNativeSdkResultData, observeGoalNativeSdkResultSource } from '../../.tmp/unit/goal-execution-sdk-transport.js';

// Inert DATA and negative references only. No real lifetime, Core grant, SDK
// dispatch, native result or successful original financial scope is fabricated.
const expected = () => ({ lifetime: {}, capture: {}, operationId: 'negative-only', profileHash: 'a'.repeat(64) });
const resultData = () => ({ id: 'data-only', bindingId: 'data-only', requestHash: 'b'.repeat(64),
  disposition: 'known', sdk: null, https: null, rootRequest: null,
  credentialUnresolved: false, heldRefused: false, cleanupUnresolved: false });

test('SDK result DATA freezing preserves long text and fractional usage without minting source', () => {
  const data = resultData();
  data.sdk = { message: { text: '가'.repeat(60000), usage: { cost: { input: 0.125 } } } };
  assert.equal(freezeGoalNativeSdkResultData(data), data);
  assert.equal(data.sdk.message.text, '가'.repeat(60000));
  assert.equal(data.sdk.message.usage.cost.input, 0.125);
  assert.ok(Object.isFrozen(data.sdk.message.usage.cost));
  assert.throws(() => { data.sdk.message.usage.cost.input = 999; }, TypeError);
  assert.throws(() => observeGoalNativeSdkResultSource(data, expected()), /original SDK result required/);
});

test('SDK result DATA freezer refuses getter/proxy/nonfinite fields without executing them', () => {
  let effects = 0;
  const getter = Object.defineProperty({}, 'value', { enumerable: true, get() { effects++; return 'not data'; } });
  const proxy = new Proxy({}, { ownKeys() { effects++; return []; } });
  for (const sdk of [getter, proxy, { cost: Infinity }]) {
    const data = resultData(); data.sdk = sdk;
    assert.throws(() => freezeGoalNativeSdkResultData(data), /non-data/);
    assert.throws(() => observeGoalNativeSdkResultSource(data, expected()), /original SDK result required/);
  }
  assert.equal(effects, 0);
});

test('SDK result origin is not minted by a successful-looking JSON disposition', () => {
  for (const value of [resultData(), Object.freeze(resultData()), JSON.parse(JSON.stringify(resultData()))])
    assert.throws(() => observeGoalNativeSdkResultSource(value, expected()), /original SDK result required/);
});

test('SDK result/source hashes and copied metadata cannot become an issued outcome', () => {
  const source = { schema: 'goal-native-sdk-result-source-v1', operationId: 'negative-only', profileHash: 'a'.repeat(64),
    snapshotHash: 'c'.repeat(64), id: 'data-only', bindingId: 'data-only', requestHash: 'b'.repeat(64), disposition: 'known' };
  for (const value of [source, { ...source }, JSON.parse(JSON.stringify(source))])
    assert.throws(() => observeGoalNativeSdkResultSource(value, expected()), /original SDK result required/);
});

test('SDK result origin refusal precedes proxy/getter examination of supplied scope', () => {
  let effects = 0;
  const proxy = new Proxy({}, { get() { effects++; throw new Error('must not read'); }, ownKeys() { effects++; throw new Error('must not enumerate'); } });
  assert.throws(() => observeGoalNativeSdkResultSource(proxy, proxy), /original SDK result required/);
  assert.throws(() => observeGoalNativeSdkResultSource(resultData(), proxy), /original SDK result required/);
  const getters = Object.defineProperty({}, 'lifetime', { get() { effects++; throw new Error('must not read scope getter'); } });
  assert.throws(() => observeGoalNativeSdkResultSource(resultData(), getters), /original SDK result required/);
  assert.equal(effects, 0);
});
