// Authored inert package metadata only: no SDK evaluation, worker, Goal, consent,
// credentials, Docker or network. Reproduces the offline driver's first
// put("source") overflow (catalog inline > record partition) and proves the
// by-reference catalog blob fits and is integrity-checked on every read.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureGoalSdkSourceCatalog } from "../../.tmp/unit/goal-execution-sdk-source.js";
import { encodeGoalNativeEvidenceData } from "../../.tmp/unit/goal-native-evidence-codec.js";
import { writeGoalOfflineSourceCatalogBlob, readGoalOfflineSourceCatalogBlob, GOAL_OFFLINE_SOURCE_CATALOG_MAX_BYTES }
  from "../../.tmp/unit/goal-execution-offline-driver.js";

// Same partition as the driver for the minimal 1 MiB outputBytes declaration.
const outputBytes = 1048576, recordBytes = outputBytes - 2 * Math.floor(outputBytes / 4);

function largeCatalog(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gx-offline-source-catalog-")));
  t.after(() => { try { chmodSync(join(root, "run"), 0o700); } catch {} rmSync(root, { recursive: true, force: true }); });
  const sdk = join(root, "sdk"); mkdirSync(join(sdk, "dist"), { recursive: true });
  writeFileSync(join(sdk, "package.json"), '{"name":"metadata-only-large","version":"1.0.0","type":"module"}');
  for (let i = 0; i < 6500; i++)
    writeFileSync(join(sdk, "dist", `generated-provider-model-catalog-entry-${String(i).padStart(5, "0")}.js`), `export default ${i};\n`);
  const catalog = captureGoalSdkSourceCatalog({ packageRoots: [sdk] });
  const run = join(root, "run"); mkdirSync(run, { mode: 0o700 }); chmodSync(run, 0o700);
  return { root, run, catalog };
}
const metadataFiller = "m".repeat(190_000); // ~2x metadata proof retained inline.
const sourceRecord = extra => ({ schema: "goal-offline-source-v2", qualification: "offline-public-source-only",
  actualCredentialKind: "unresolved-not-observed", ...extra, metadata: metadataFiller });

test("pre-fix inline catalog overflows the source record partition; reference fits", t => {
  const { run, catalog } = largeCatalog(t);
  const inline = encodeGoalNativeEvidenceData(catalog, GOAL_OFFLINE_SOURCE_CATALOG_MAX_BYTES).bytes;
  assert.ok(inline > recordBytes, `catalog ${inline} B must exceed record partition ${recordBytes} B`);
  assert.throws(() => encodeGoalNativeEvidenceData(sourceRecord({ catalog }), recordBytes), /byte capacity exhausted/);
  const ref = writeGoalOfflineSourceCatalogBlob(run, "generation-0", catalog);
  assert.equal(ref.bytes, inline); assert.equal(ref.digest, catalog.digest);
  assert.equal(ref.packages, catalog.packages.length); assert.equal(ref.files, catalog.files.length);
  assert.ok(ref.path.startsWith(run + "/") && ref.path.endsWith(`-${ref.sha256}.json`));
  assert.equal(statSync(ref.path).mode & 0o777, 0o400);
  const encoded = encodeGoalNativeEvidenceData(sourceRecord({ catalogReference: ref }), recordBytes);
  assert.ok(encoded.bytes < recordBytes);
  // Consumer path: reference from the committed record text, verified on read.
  const parsed = JSON.parse(encoded.text).catalogReference;
  assert.deepEqual(readGoalOfflineSourceCatalogBlob(parsed), catalog);
  // Immutable/content-addressed: no rewrite of the same blob.
  assert.throws(() => writeGoalOfflineSourceCatalogBlob(run, "generation-0", catalog), /EEXIST/);
});

test("catalog blob integrity: hash, size, reference shape, symlink and writable mode refuse", t => {
  const { run, catalog } = largeCatalog(t);
  const ref = writeGoalOfflineSourceCatalogBlob(run, "generation-1", catalog);
  assert.throws(() => readGoalOfflineSourceCatalogBlob({ ...ref, extra: 1 }), /SOURCE_CATALOG_REFERENCE/);
  assert.throws(() => readGoalOfflineSourceCatalogBlob({ ...ref, digest: "0".repeat(64) }), /SOURCE_CATALOG_BINDING/);
  assert.throws(() => readGoalOfflineSourceCatalogBlob({ ...ref, files: ref.files + 1 }), /SOURCE_CATALOG_BINDING/);
  assert.throws(() => readGoalOfflineSourceCatalogBlob({ ...ref, bytes: ref.bytes - 1 }), /SOURCE_CATALOG_BLOB/);
  assert.throws(() => readGoalOfflineSourceCatalogBlob({ ...ref, bytes: GOAL_OFFLINE_SOURCE_CATALOG_MAX_BYTES + 1 }), /SOURCE_CATALOG_REFERENCE/);
  const link = join(run, `goal-native-sdk-catalog-link-${ref.sha256}.json`); symlinkSync(ref.path, link);
  assert.throws(() => readGoalOfflineSourceCatalogBlob({ ...ref, path: link }));
  chmodSync(ref.path, 0o600);
  assert.throws(() => readGoalOfflineSourceCatalogBlob(ref), /SOURCE_CATALOG_BLOB/);
  const bytes = readFileSync(ref.path); bytes[bytes.length - 3] ^= 1; writeFileSync(ref.path, bytes); chmodSync(ref.path, 0o400);
  assert.throws(() => readGoalOfflineSourceCatalogBlob(ref), /SOURCE_CATALOG_HASH/);
});

test("driver source record carries the catalog by reference, never inline", () => {
  const text = readFileSync(new URL("../../.tmp/unit/goal-execution-offline-driver.js", import.meta.url), "utf8");
  const put = text.slice(text.indexOf('await put("source"'), text.indexOf('const description = encodeGoalNativeEvidenceData'));
  assert.match(put, /schema: "goal-offline-source-v2"/);
  assert.match(put, /catalogReference/);
  assert.doesNotMatch(put, /\broots, catalog,/);
  assert.ok(existsSync(new URL("../../.tmp/unit/goal-execution-offline-driver.js", import.meta.url)));
});
