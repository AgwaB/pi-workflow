import { constants, closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
const MAX_BYTES = 1024 * 1024;
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.uid === b.uid &&
  a.nlink === b.nlink && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
/** Own PUBLIC build input only. A fixed allocation, EOF probe and retained
 * descriptor/path identities bound reads even if a file grows or is replaced. */
export function readBuildInput(path, maximumBytes = MAX_BYTES) {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > MAX_BYTES) throw Error('Invalid build input bound');
  const before = lstatSync(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.size < 1n || before.size > BigInt(maximumBytes))
    throw Error('Invalid or oversized own build input');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!same(before, fstatSync(fd, { bigint: true }))) throw Error('Build input identity changed');
    const bytes = Buffer.alloc(Number(before.size)); let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) throw Error('Build input changed');
      offset += count;
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0 || !same(before, fstatSync(fd, { bigint: true })) ||
        !same(before, lstatSync(path, { bigint: true }))) throw Error('Build input changed');
    return bytes;
  } finally { closeSync(fd); }
}
