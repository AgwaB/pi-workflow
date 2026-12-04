// Fixed source-read observation tests, not an atomic import or Goal grant.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { readInitialSdkFile } from "../../.tmp/unit/goal-initial-sdk-source.js";
for (const kind of ["symlink", "regular-file"]) test("final fresh ancestor fence rejects replacement by " + kind, () => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "gaf-"))), parent = join(root, "parent"), held = join(root, "held");
  fs.mkdirSync(parent, { mode: 0o700 }); const file = join(parent, "source.js"), body = "NONSECRET_CODE";
  fs.writeFileSync(file, body, { mode: 0o644 });
  const descriptor = { path: file, mode: 0o644, bytes: Buffer.byteLength(body), sha256: createHash("sha256").update(body).digest("hex") };
  const original = fs.lstatSync; let observations = 0, changed = false;
  fs.lstatSync = function(path, ...args) {
    const result = Reflect.apply(original, fs, [path, ...args]);
    if (path === file && ++observations === 2) {
      fs.renameSync(parent, held);
      if (kind === "symlink") fs.symlinkSync(held, parent, "dir"); else fs.writeFileSync(parent, "NONSECRET_NOT_A_DIRECTORY");
      changed = true;
    }
    return result;
  };
  syncBuiltinESMExports();
  try { assert.throws(() => readInitialSdkFile(descriptor)); assert.equal(changed, true); }
  finally { fs.lstatSync = original; syncBuiltinESMExports(); }
});
