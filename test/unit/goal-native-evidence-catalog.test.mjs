import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { resolve, join } from 'node:path';
import test from 'node:test';
import { openWorkflowGoalNativeEvidenceCatalog } from '../../.tmp/unit/goal-native-evidence-catalog.js';
import { openGoalNativeEvidenceStore } from '../../.tmp/unit/goal-native-evidence-store.js';
import { encodeGoalNativeEvidenceData } from '../../.tmp/unit/goal-native-evidence-codec.js';
import { observeGoalNativeSdkResultSource } from '../../.tmp/unit/goal-execution-sdk-transport.js';

// Inert negative references ONLY. No original Goal/UI/lifetime/paid grant or
// successful catalog is fabricated by these tests.
const negative = () => ({ lifetime: {}, grant: {}, capture: {}, operationId: 'negative-data-only',
  root: '/negative-catalog-must-never-be-created', maximumRecords: 1, maximumRecordBytes: 100, maximumTotalBytes: 100 });

test('catalog creation refuses copied/JSON original-scope claims before storage or SDK work', async () => {
  for (const value of [negative(), structuredClone(negative()), JSON.parse(JSON.stringify(negative()))])
    await assert.rejects(openWorkflowGoalNativeEvidenceCatalog(value), /original|lifetime|capture|owner|prepared|host/i);
});

test('catalog metadata rejects getters/proxies/extra fields without running them', async () => {
  let effects = 0;
  const getter = Object.defineProperty(negative(), 'lifetime', { enumerable: true, get() { effects++; throw Error('never'); } });
  const proxy = new Proxy(negative(), { getPrototypeOf() { effects++; throw Error('never'); }, ownKeys() { effects++; throw Error('never'); } });
  for (const value of [getter, proxy, { ...negative(), extra: true }])
    await assert.rejects(openWorkflowGoalNativeEvidenceCatalog(value), /options/);
  assert.equal(effects, 0);
});

test('codec plus durable DATA receipt roundtrip still cannot become original SDK/financial evidence', async t => {
  mkdirSync('.tmp', { recursive: true });
  const parent = realpathSync(mkdtempSync(join(resolve('.tmp'), 'native-catalog-DATA-only-')));
  t.diagnostic(`retained inert DATA fixture: ${parent}`);
  const store = await openGoalNativeEvidenceStore({ root: join(parent, 'data'), owner: {}, ownerId: 'data-only', epoch: 0,
    maximumRecords: 1, maximumRecordBytes: 200000, maximumTotalBytes: 200000 });
  const value = { schema: 'FIXTURE-DATA-NOT-SDK-ORIGIN', message: '雪'.repeat(20000), usage: { cost: 0.125 }, disposition: 'known' };
  const encoded = encodeGoalNativeEvidenceData(value, 200000), receipt = await store.put('data-only', encoded.text);
  assert.equal(receipt.view.sha256, encoded.sha256);
  assert.equal(receipt.view.bytes, encoded.bytes);
  assert.deepEqual(JSON.parse(await store.read(receipt)), value);
  for (const data of [receipt, receipt.view, encoded, JSON.parse(encoded.text)])
    assert.throws(() => observeGoalNativeSdkResultSource(data, { lifetime: {}, capture: {}, operationId: 'data-only', profileHash: 'a'.repeat(64) }), /original SDK result/);
  await store.close();
});
