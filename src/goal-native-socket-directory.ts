import { constants, type BigIntStats } from "node:fs";
import {
  lstat,
  mkdtemp,
  open,
  realpath,
  rmdir,
  type FileHandle,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { goalSocketTemporaryParent } from "./goal-workflow-runtime.js";

const PREFIX = "pi-goal-native-socket-";
const SOCKET_NAME = "requests.sock";
const SOCKET_BYTE_LIMIT = 103;

/** Directory custody ONLY. Neither the handle nor its path grants Goal, SDK,
 * send, paid, or execution permission. socketPath is nominal path DATA. */
export interface GoalNativeSocketDirectory {
  readonly socketPath: string;
  readonly assertCurrent: () => Promise<void>;
  readonly close: () => Promise<void>;
}

/** Fresh, private, short socket parent, never a reopened run directory.
 * The original factory MUST collect BOTH channel and SDK child-close outcomes
 * before closing this directory. No automatic lifetime/exit fence is installed.
 * Only an empty directory is removed; socket/evidence entries are never touched.
 *
 * No-follow applies to the final component, not all ancestors. FD/path checks
 * detect observed identity/owner/mode drift, NOT hostile same-user races or an
 * atomic openat/check/rmdir transaction. No universal OS cleanup deadline is
 * promised. Constructor uncertainty retains the directory for diagnosis. */
export async function createGoalNativeSocketDirectory(): Promise<GoalNativeSocketDirectory> {
  const effectiveUid = process.geteuid;
  if (
    process.platform === "win32" ||
    typeof process.getuid !== "function" ||
    typeof effectiveUid !== "function" ||
    !Number.isInteger(constants.O_NOFOLLOW) ||
    constants.O_NOFOLLOW <= 0 ||
    !Number.isInteger(constants.O_DIRECTORY) ||
    constants.O_DIRECTORY <= 0
  )
    throw new Error(
      "Goal native socket directory requires POSIX UID and no-follow directory semantics",
    );
  const uid = effectiveUid();
  if (!Number.isSafeInteger(uid) || uid < 0)
    throw new Error(
      "Goal native socket directory requires a supported effective UID",
    );
  const parent = goalSocketTemporaryParent(PREFIX, SOCKET_NAME);
  if (!isAbsolute(parent))
    throw new Error(
      "Goal native socket directory requires an absolute temporary parent",
    );

  const directoryPath = await mkdtemp(join(parent, PREFIX));
  let descriptor: FileHandle | undefined;
  try {
    const socketPath = join(directoryPath, SOCKET_NAME);
    if (Buffer.byteLength(socketPath) > SOCKET_BYTE_LIMIT)
      throw new Error("Goal native socket path exceeds 103 bytes");
    const original = await lstat(directoryPath, { bigint: true });
    const assertStat = (stat: BigIntStats): void => {
      if (
        !stat.isDirectory() ||
        stat.uid !== BigInt(uid) ||
        (stat.mode & 0o7777n) !== 0o700n ||
        stat.dev !== original.dev ||
        stat.ino !== original.ino
      )
        throw new Error(
          "Goal native socket directory identity, type, owner or mode changed",
        );
    };
    assertStat(original);
    const owned = await open(
      directoryPath,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    descriptor = owned;
    // Keep the nominal spelling (notably /tmp on macOS) for the socket length.
    // Check the physical spelling independently against the same pinned inode.
    const physicalDirectory = await realpath(directoryPath);
    const checkCurrent = async (): Promise<void> => {
      if (effectiveUid() !== uid)
        throw new Error("Goal native socket directory effective UID changed");
      assertStat(await owned.stat({ bigint: true }));
      assertStat(await lstat(physicalDirectory, { bigint: true }));
      assertStat(await lstat(directoryPath, { bigint: true }));
    };
    await checkCurrent();

    const inFlight = new Set<Promise<void>>();
    let closing: Promise<void> | undefined;
    let failure: Error | undefined;
    const assertCurrent = (): Promise<void> => {
      if (closing)
        return Promise.reject(
          new Error("Goal native socket directory is closing or closed"),
        );
      if (failure) return Promise.reject(failure);
      const operation = checkCurrent().catch((cause) => {
        failure ??= new Error(
          `Goal native socket directory custody unresolved at ${directoryPath}`,
          { cause },
        );
        throw failure;
      });
      inFlight.add(operation);
      void operation.then(
        () => inFlight.delete(operation),
        () => inFlight.delete(operation),
      );
      return operation;
    };
    const close = (): Promise<void> => {
      // Publish before any asynchronous work; later callers get this EXACT
      // promise. Join only our admitted checks, never arbitrary child callbacks.
      closing ??= Promise.resolve().then(async () => {
        await Promise.allSettled([...inFlight]);
        let problem: unknown = failure;
        try {
          if (failure) throw failure;
          await checkCurrent();
          // rmdir itself enforces emptiness, including entries added after the
          // checks. No unlink, recursive removal, retry, reopen or rollback.
          await rmdir(directoryPath);
        } catch (cause) {
          failure ??= new Error(
            `Goal native socket directory close unresolved at ${directoryPath}`,
            { cause },
          );
          problem = failure;
        }
        try {
          await owned.close();
        } catch (cause) {
          problem = new AggregateError(
            problem ? [problem, cause] : [cause],
            `Goal native socket directory descriptor cleanup unresolved at ${directoryPath}`,
          );
        }
        if (problem) throw problem;
      });
      return closing;
    };
    return Object.freeze({ socketPath, assertCurrent, close });
  } catch (cause) {
    if (descriptor) {
      try {
        await descriptor.close();
      } catch (cleanupCause) {
        throw new AggregateError(
          [cause, cleanupCause],
          `Goal native socket directory creation and descriptor cleanup unresolved; directory retained at ${directoryPath}`,
        );
      }
    }
    throw new Error(
      `Goal native socket directory creation failed; directory retained at ${directoryPath}`,
      { cause },
    );
  }
}
