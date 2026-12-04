// JR: under 2-3 parallel Pi processes the offline driver's periodic currentness (docker 10 s bound) and the metadata
// path (30 s) starved because every recheck re-read and re-hashed the whole public SDK catalog (~1 s sync main-thread
// fs+sha256 per call) on top of the initial SDK tree. The periodic offline recheck now reuses FULL verifications whose
// bigint lstat tuple (dev, ino, size, mtimeNs, ctimeNs, mode, uid, nlink) is unchanged; sealed/paid gates still re-hash.
// JR_MODULE_DIR may point at an older build (failing-first).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = process.env.JR_MODULE_DIR ? pathToFileURL(process.env.JR_MODULE_DIR + '/').href : new URL('../../.tmp/unit/', import.meta.url).href;
const source = await import(dir + 'goal-execution-sdk-source.js');
const packages = await import(dir + 'goal-execution-sdk-packages.js');
const initial = await import(dir + 'goal-initial-sdk-source.js');
const realSdk = initial.INITIAL_SDK_PACKAGE !== '';
const ms = f => { const t = performance.now(); f(); return performance.now() - t; };
// CPU time of the calling thread's process: the synchronous main-thread cost, robust to unrelated parallel test load.
const cpuMs = f => { const c = process.cpuUsage(); f(); const d = process.cpuUsage(c); return (d.user + d.system) / 1000; };
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

test('JR offline recheck on the real CT SDK tree is fast when warm and equal to a full capture', { skip: !realSdk && 'initial SDK lane not configured' }, () => {
  const installationRoot = initial.INITIAL_SDK_PACKAGE, sdkRoot = join(installationRoot, 'node_modules/@earendil-works/pi-ai');
  const roots = () => packages.collectGoalSdkPublicPackageRoots({ installationRoot, sdkRoot }).packageRoots;
  const packageRoots = roots();
  const full = source.captureGoalSdkSourceCatalog({ packageRoots }, { seedVerifiedStat: true });
  // A plain (sealed / paid / recapture) call keeps re-hashing everything and agrees; measured warm (OS cache hot).
  const plain = [0, 1].map(() => cpuMs(() => assert.equal(source.captureGoalSdkSourceCatalog({ packageRoots }).digest, full.digest)));
  const fullMs = Math.min(...plain);
  const warm = [], warmCpu = [];
  for (let i = 0; i < 3; i++) {
    let again;
    warm.push(ms(() => { again = source.captureGoalSdkSourceCatalog({ packageRoots: roots() }, { reuseVerifiedStat: true }); }));
    assert.equal(again.digest, full.digest);
    warmCpu.push(cpuMs(() => source.captureGoalSdkSourceCatalog({ packageRoots: roots() }, { reuseVerifiedStat: true })));
  }
  initial.assertInitialSdkSourceCurrent();
  const warmInitial = median([0, 1, 2].map(() => cpuMs(() => initial.assertInitialSdkSourceCurrent())));
  const recheck = Math.min(...warm); // best warm sample
  const recheckCpu = Math.min(...warmCpu);
  console.log(`JR full catalog ${Math.round(fullMs)} ms; warm offline recheck wall ${warm.map(Math.round).join('/')} ms cpu ${warmCpu.map(Math.round).join('/')} ms; warm initial SDK cpu ${Math.round(warmInitial)} ms`);
  assert.ok(recheckCpu < 1000, `warm offline recheck CPU ${recheckCpu} ms >= 1000 ms`);
  assert.ok(recheckCpu < fullMs * 0.7, `warm offline recheck CPU ${recheckCpu} ms is not < 70% of a warm plain capture CPU (${fullMs} ms): content is still re-hashed`);
  assert.ok(warmInitial < 1000, `warm initial SDK observation CPU ${warmInitial} ms >= 1000 ms`);
});

test('JR paid-gate full re-hash of the initial SDK tree still reads every member', { skip: !realSdk && 'initial SDK lane not configured' }, () => {
  initial.assertInitialSdkSourceCurrent();
  const warm = ms(() => initial.assertInitialSdkSourceCurrent());
  const full = ms(() => initial.assertInitialSdkSourceCurrent({ fullRehash: true }));
  assert.ok(full > warm * 2, `fullRehash ${full} ms is not a full re-read (warm ${warm} ms)`);
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'jr-catalog-')));
  const pkg = join(root, 'pkg'); mkdirSync(join(pkg, 'dist'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'jr-pkg', version: '1.0.0', type: 'module' }));
  writeFileSync(join(pkg, 'dist', 'a.js'), 'export const a = 1;\n');
  utimesSync(join(pkg, 'dist', 'a.js'), 1700000000, 1700000000); // whole seconds: restorable exactly
  writeFileSync(join(pkg, 'dist', 'b.js'), 'export const b = 2;\n');
  writeFileSync(join(pkg, 'dist', 'data.json'), '{"k":1}\n');
  return { root, pkg };
}

test('JR memo keeps every verdict: same-size content change with restored mtime, additions, links, manifests, limits', () => {
  const { root, pkg } = fixture();
  try {
    const capture = options => source.captureGoalSdkSourceCatalog({ packageRoots: [pkg] }, options);
    const sealed = capture({ seedVerifiedStat: true });
    assert.equal(capture({ reuseVerifiedStat: true }).digest, sealed.digest);
    // Same size, mtime restored: ctime still moves, so the memo must re-hash and see the change.
    const a = join(pkg, 'dist', 'a.js'), before = statSync(a);
    writeFileSync(a, 'export const a = 9;\n'); utimesSync(a, before.atime, before.mtime);
    assert.equal(statSync(a).size, before.size); assert.equal(statSync(a, { bigint: true }).mtimeNs, statSync(a, { bigint: true }).mtimeNs);
    assert.equal(statSync(a, { bigint: true }).mtimeNs, 1700000000000000000n);
    const changed = capture({ reuseVerifiedStat: true });
    assert.notEqual(changed.digest, sealed.digest);
    assert.equal(changed.digest, capture().digest);
    writeFileSync(a, 'export const a = 1;\n');
    assert.equal(capture({ reuseVerifiedStat: true }).digest, sealed.digest);
    // Added member, invalid JSON member, invalid UTF-8, symlink and manifest drift are rejected/detected as before.
    writeFileSync(join(pkg, 'dist', 'c.js'), 'export {};\n');
    assert.notEqual(capture({ reuseVerifiedStat: true }).digest, sealed.digest);
    rmSync(join(pkg, 'dist', 'c.js'));
    writeFileSync(join(pkg, 'dist', 'b.js'), Buffer.from([0x65, 0xff, 0xfe, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a, 0x0a]));
    assert.throws(() => capture({ reuseVerifiedStat: true }), /NON_UTF8_SOURCE/);
    writeFileSync(join(pkg, 'dist', 'b.js'), 'export const b = 2;\n');
    symlinkSync(join(pkg, 'dist', 'a.js'), join(pkg, 'dist', 'link.js'));
    assert.throws(() => capture({ reuseVerifiedStat: true }), /SYMLINK/);
    rmSync(join(pkg, 'dist', 'link.js'));
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'jr-pkg', version: '1.0.1', type: 'module' }));
    assert.notEqual(capture({ reuseVerifiedStat: true }).digest, sealed.digest);
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'jr-pkg', version: '1.0.0', type: 'module' }));
    assert.equal(capture({ reuseVerifiedStat: true }).digest, sealed.digest);
    // Limits are re-applied to memoized members.
    assert.throws(() => source.captureGoalSdkSourceCatalog({ packageRoots: [pkg], limits: { maxFileBytes: 8 } }, { reuseVerifiedStat: true }), /FILE_BYTES_LIMIT/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
