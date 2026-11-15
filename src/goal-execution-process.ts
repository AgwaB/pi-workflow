import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

/** Observation only; a saved identity grants no signalling authority. */
export interface GoalDockerProcessIdentity {
  readonly pid: number;
  readonly parentPid: number;
  readonly group: number;
  readonly birth: string;
}
export interface GoalDockerProcessObservation {
  readonly identity: GoalDockerProcessIdentity | null;
  /** False retains an unresolved observation, never proves helper termination. */
  readonly settled: boolean;
  readonly observerPid: number | null;
}
export type GoalDockerProcessObserver = (pid: number, signal: AbortSignal) => Promise<GoalDockerProcessObservation>;
const observation = (identity: GoalDockerProcessIdentity | null, settled = true, observerPid: number | null = null) =>
  Object.freeze({ identity: identity && Object.freeze(identity), settled, observerPid });

/** Async kernel/ps observation: no shell, signals, retries, or event-loop blocking.
 * Darwin birth has seconds precision and additionally requires the exact original
 * live ChildProcess at the caller's nonyielding final signal check. A stuck query
 * is fenced, NOT killed without independently verified identity or called settled.
 * launch is a trusted test seam, never selected by candidate/serialized data.
 */
export async function observeGoalDockerProcess(pid: number, signal: AbortSignal,
  launch: typeof spawn = spawn): Promise<GoalDockerProcessObservation> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return observation(null);
  if (signal.aborted) return observation(null, false);
  if (process.platform === "linux") {
    try {
      const stat = await readFile(`/proc/${pid}/stat`, { encoding: "utf8", signal });
      if (!stat.startsWith(`${pid} (`)) return observation(null);
      const fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
      const parentPid = Number(fields[1]), group = Number(fields[2]);
      if (![parentPid, group].every(n => Number.isSafeInteger(n) && n > 0) || !/^[0-9]+$/.test(fields[19] ?? ""))
        return observation(null);
      return observation({ pid, parentPid, group, birth: `linux-ticks:${fields[19]}` });
    } catch { return observation(null, !signal.aborted); }
  }
  if (process.platform !== "darwin") return observation(null);
  return new Promise(resolveObservation => {
    let child: ReturnType<typeof spawn>;
    try {
      child = launch("/bin/ps", ["-p", String(pid), "-o", "pid=,ppid=,pgid=,lstart="], {
        shell: false, detached: true, stdio: ["ignore", "pipe", "ignore"],
        env: { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
      });
    } catch { resolveObservation(observation(null)); return; }
    const observerPid = Number.isSafeInteger(child.pid) ? child.pid! : null;
    let done = false, bytes = Buffer.alloc(0);
    const finish = (identity: GoalDockerProcessIdentity | null, settled: boolean) => {
      if (done) return;
      done = true; clearTimeout(timer); signal.removeEventListener("abort", abort);
      child.stdout?.destroy();
      resolveObservation(observation(identity, settled, observerPid));
    };
    const abort = () => finish(null, false);
    const timer = setTimeout(abort, 250);
    signal.addEventListener("abort", abort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => {
      if (done) return;
      if (bytes.length + chunk.length > 4096) { finish(null, false); return; }
      bytes = Buffer.concat([bytes, chunk]);
    });
    child.stdout?.on("error", abort);
    child.once("error", () => finish(null, child.pid === undefined));
    child.once("close", (code: number | null) => {
      if (done) return;
      const match = code === 0 && /^(\d+)\s+(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})$/.exec(bytes.toString("utf8").trim());
      if (!match || Number(match[1]) !== pid) { finish(null, true); return; }
      const parentPid = Number(match[2]), group = Number(match[3]);
      finish([parentPid, group].every(n => Number.isSafeInteger(n) && n > 0)
        ? { pid, parentPid, group, birth: `darwin-ps:${match[4].replace(/\s+/g, " ")}` } : null, true);
    });
    if (signal.aborted) abort();
  });
}
