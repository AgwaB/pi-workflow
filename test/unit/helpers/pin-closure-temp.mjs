import { existsSync, lstatSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

// The closure walks all ancestors, not just the fixture's npm tree. Keep the
// host peer genuinely absent even if TMPDIR has a shared/hoisted node_modules.
export function pinClosureTemp(prefix) {
  const peer = '@earendil-works/pi-ai';
  for (const base of [tmpdir(), '/var/tmp']) {
    if (!existsSync(base)) continue;
    const root = realpathSync(base);
    let shadowed = false;
    for (let dir = root; ; dir = dirname(dir)) {
      if (basename(dir) !== 'node_modules' && ['', '.js', '.json', '.node', '.mjs', '.cjs'].some(ext => {
        return lstatSync(join(dir, 'node_modules', peer + ext), { throwIfNoEntry: false }) !== undefined;
      })) { shadowed = true; break; }
      if (dirname(dir) === dir) break;
    }
    if (!shadowed) return realpathSync(mkdtempSync(join(root, prefix)));
  }
  throw new Error('pin closure fixture needs a temporary parent without an ancestor pi-ai install');
}
