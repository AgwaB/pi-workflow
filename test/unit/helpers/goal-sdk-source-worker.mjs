// Trusted synthetic-only bootstrap. Never imports SDK/vendor code or task code.
import { parentPort, workerData } from "node:worker_threads";
import { registerHooks } from "node:module";
import { writeFileSync, unlinkSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { installGoalSdkSourceGuard } from "../../../.tmp/unit/goal-execution-sdk-source.js";

const {
  catalog,
  mode,
  proof,
  root,
  hookFault,
  mutate,
  target = "index.mjs",
  extraBuiltin,
  skipImport,
  nonFile,
  entryMismatch,
  secondInstall,
} = workerData;
const fileTargetURL = pathToFileURL(join(root, target)).href;
const targetURL =
  nonFile === "data"
    ? 'data:text/javascript,export default "fixed-data-literal";'
    : nonFile === "query"
      ? `${fileTargetURL}?alias=1`
      : fileTargetURL;
// Fault injection belongs to the trusted bootstrap, not to fixture code.
if (hookFault)
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      return hookFault === "resolution" && specifier === "./dep.mjs"
        ? { ...result, url: pathToFileURL(join(root, "alternate.mjs")).href }
        : result;
    },
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
      if (url !== targetURL) return result;
      if (hookFault === "null") return { ...result, source: null };
      if (hookFault === "binary")
        return { ...result, source: new Uint16Array([1, 2]) };
      if (hookFault === "format") return { ...result, format: "wasm" };
      if (hookFault === "transformed")
        return {
          ...result,
          source: 'export default "transformed-fixed-literal";\n',
        };
      return result;
    },
  });
let guard;
try {
  const options = {
    catalog,
    mode,
    proof,
    entryParentURL: entryMismatch ? fileTargetURL : import.meta.url,
  };
  guard = installGoalSdkSourceGuard(options);
  if (secondInstall) installGoalSdkSourceGuard(options);
  if (mutate === "source")
    writeFileSync(
      join(root, "dep.mjs"),
      'export default "changed-fixed-literal";\n',
    );
  if (mutate === "manifest")
    writeFileSync(
      join(root, "node_modules/fixed-dep/package.json"),
      '{"name":"fixed-dep","version":"1.0.0","type":"module","exports":"./other.mjs"}',
    );
  if (mutate === "symlink") {
    unlinkSync(join(root, "dep.mjs"));
    symlinkSync(join(root, "alternate.mjs"), join(root, "dep.mjs"));
  }
  let value;
  if (!skipImport) value = (await import(targetURL)).default;
  if (extraBuiltin) await import("node:os");
  const snapshot = guard.snapshot();
  parentPort.postMessage({
    ok: true,
    value,
    proof: snapshot,
    frozen:
      Object.isFrozen(snapshot) &&
      Object.isFrozen(snapshot.resolutions) &&
      snapshot.resolutions.every(Object.isFrozen) &&
      Object.isFrozen(snapshot.loads),
    repeatDigest: guard.snapshot().digest,
  });
} catch (error) {
  let snapshotError;
  try {
    guard?.snapshot();
  } catch (failure) {
    snapshotError = failure.message;
  }
  parentPort.postMessage({ ok: false, error: error.message, snapshotError });
}
