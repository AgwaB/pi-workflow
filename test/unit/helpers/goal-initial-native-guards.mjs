// NONSECRET technical fixture guard; not a universal containment claim.
import http from 'node:http'; import https from 'node:https'; import net from 'node:net'; import tls from 'node:tls';
import child from 'node:child_process'; import fs from 'node:fs'; import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module'; import { basename } from 'node:path';
const counts = { modelNetwork: 0, commands: 0, userSettingsOrCredentialReads: 0 };
const noNetwork = () => { counts.modelNetwork++; throw Error('NONSECRET fixture denies network'); };
const noCommand = () => { counts.commands++; throw Error('NONSECRET fixture denies commands'); };
globalThis.fetch = noNetwork;
for (const m of [http, https]) for (const n of ['request', 'get']) m[n] = noNetwork;
for (const n of ['connect', 'createConnection']) net[n] = noNetwork; tls.connect = noNetwork;
for (const n of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) child[n] = noCommand;
const sensitive = new Set(['auth.json', 'credentials.json', 'settings.json', 'models.json', '.npmrc', '.netrc', '.env']);
for (const [m, names] of [[fs, ['readFileSync', 'readFile', 'openSync', 'open']], [fsp, ['readFile', 'open']]]) for (const name of names) {
 const original = m[name]; m[name] = function(path, ...args) {
  if (typeof path === 'string' && sensitive.has(basename(path))) { counts.userSettingsOrCredentialReads++; throw Error('NONSECRET fixture denies private data read'); }
  return Reflect.apply(original, this, [path, ...args]);
 };
}
syncBuiltinESMExports();
export const guardCounts = () => ({ ...counts });
