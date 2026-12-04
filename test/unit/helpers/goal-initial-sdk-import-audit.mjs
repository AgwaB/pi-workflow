// Disposable resolve audit only. Successful resolutions are delegated unchanged;
// attempted SDK evaluation before the CLOSED gate fails instead of being hidden.
import {pathToFileURL} from 'node:url';
import {writeSync} from 'node:fs';
import {INITIAL_SDK_PACKAGE} from '../../../.tmp/unit/goal-initial-sdk-source.js';
const currentSdkUrl=pathToFileURL(INITIAL_SDK_PACKAGE+'/').href;
let imports = 0;
export async function resolve(specifier, context, next) {
  const result = await next(specifier, context);
  if (result.url.startsWith(currentSdkUrl) || /\/parallel-b(?:k\/parent-sdk-qualified|m\/sdk-summary-boundary)\/build-a\/package\//.test(result.url)) {
    imports++;
    // An uncaught loader rejection may terminate before the worker beforeExit.
    writeSync(2, 'PRE_GATE_SDK_IMPORTS=' + imports + '\n');
    throw Error("TEST_FORBIDS_PRE_GATE_SDK_IMPORT");
  }
  return result;
}
process.on("beforeExit", () => process.stderr.write("PRE_GATE_SDK_IMPORTS=" + imports + "\n"));
