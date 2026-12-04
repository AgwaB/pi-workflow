import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { encodeGoalNativeEvidenceData } from '../../.tmp/unit/goal-native-evidence-codec.js';
const sha = text => createHash('sha256').update(text).digest('hex');
const encode = value => encodeGoalNativeEvidenceData(value, 1024 * 1024);
// DATA fixtures only: no SDK result issuance, store source, Goal or paid scope.

test('large finite SDK-looking DATA retains >16k strings, fractional numbers and semantic fields', () => {
  const value = { message: '雪🙂'.repeat(12000), usage: { inputCost: 0.125, outputCost: 1.75e-8 },
    tool: { url: 'https://example.com/public', headers: { 'x-data': 'literal' }, cause: 'data', stack: 'data', apiKey: 'SYNTHETIC-DATA-NOT-CREDENTIAL' } };
  const result = encode(value);
  assert.deepEqual(JSON.parse(result.text), value);
  assert.equal(result.bytes, Buffer.byteLength(result.text));
  assert.equal(result.sha256, sha(result.text));
  assert.ok(Object.isFrozen(result));
});

test('negative zero survives exact JSON spelling rather than silently normalizing it', () => {
  const result = encode({ a: -0, values: [0, -0, 0.125] });
  const value = JSON.parse(result.text);
  assert.ok(Object.is(value.a, -0)); assert.ok(Object.is(value.values[1], -0));
  assert.ok(!Object.is(value.values[0], -0));
});

for (const text of ['', '\u0000\b\t\n\f\r\u001f"\\', '\u007f\u0080\u07ff\u0800\uffff', '\u2028\u2029\ufeff雪🙂']) {
  test(`UTF8 JSON byte count is exact for ${JSON.stringify(text)}`, () => {
    const expected = JSON.stringify(text), bytes = Buffer.byteLength(expected);
    assert.equal(encodeGoalNativeEvidenceData(text, bytes).text, expected);
    assert.throws(() => encodeGoalNativeEvidenceData(text, bytes - 1), /byte/);
  });
}

test('escaping capacity is checked before any large JSON spelling is allocated', () => {
  const stringify = JSON.stringify, text = '\u0000'.repeat(1500);
  let largeAllocations = 0;
  JSON.stringify = function (value, ...args) { if (value === text) largeAllocations++; return stringify(value, ...args); };
  try { assert.throws(() => encodeGoalNativeEvidenceData(text, 2000), /byte capacity/); }
  finally { JSON.stringify = stringify; }
  assert.equal(largeAllocations, 0);
});

test('DATA byte bounds are explicit positive integers, never clamped', () => {
  for (const cap of [0, -0, -1, 0.5, NaN, Infinity, '100', 128 * 1024 * 1024 + 1])
    assert.throws(() => encodeGoalNativeEvidenceData(null, cap), /byte limit/);
});

test('undefined/function/symbol/bigint/nonfinite data refuses instead of dropping fields', () => {
  for (const value of [undefined, () => 1, Symbol('x'), 1n, NaN, Infinity, { a: undefined }, [undefined], { toJSON() { throw Error('never'); } }])
    assert.throws(() => encode(value), /non-DATA/);
});

test('accessors/proxies/special prototypes/nonenumerable and symbol fields are never executed or ignored', () => {
  let effects = 0;
  const getter = Object.defineProperty({}, 'a', { enumerable: true, get() { effects++; return 'not data'; } });
  const proxy = new Proxy({}, { getPrototypeOf() { effects++; throw Error('never'); }, ownKeys() { effects++; throw Error('never'); } });
  const hidden = Object.defineProperty({}, 'a', { value: 1 });
  for (const value of [getter, proxy, hidden, { [Symbol('hidden')]: 1 }, Object.create({ a: 1 }), new Date(0), new Map(), Buffer.from('x')])
    assert.throws(() => encode(value), /DATA/);
  assert.equal(effects, 0);
});

test('sparse/extended arrays and malformed UTF16 are explicit refusals', () => {
  const extended = [1]; extended.extra = 'not JSON array data';
  const nonenumerable = [1]; Object.defineProperty(nonenumerable, '0', { value: 1, enumerable: false });
  for (const value of [Array(2), extended, nonenumerable]) assert.throws(() => encode(value), /DATA/);
  for (const value of ['\ud800', '\udfff', { '\ud800': 1 }]) assert.throws(() => encode(value), /UTF-16/);
});

test('shared DATA is duplicated normally, cycles and excessive depth refuse', () => {
  const shared = { text: 'literal' };
  assert.deepEqual(JSON.parse(encode({ a: shared, b: shared }).text), { a: shared, b: shared });
  const cycle = {}; cycle.self = cycle;
  assert.throws(() => encode(cycle), /non-DATA/);
  let deep = null; for (let index = 0; index < 66; index++) deep = { next: deep };
  assert.throws(() => encode(deep), /complexity/);
});

test('null-prototype and security-looking DATA keys retain exact values without acquiring authority', () => {
  const value = Object.create(null); value.__proto__ = 'literal'; value.constructor = 'data'; value.schema = 'not-an-sdk-receipt';
  assert.deepEqual(JSON.parse(encode(value).text), { ['__proto__']: 'literal', constructor: 'data', schema: 'not-an-sdk-receipt' });
});
