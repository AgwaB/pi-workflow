// Default node --test stays unchanged. Only this owned child enables module mocks.
// The child stubs bootstrap materialization, not original SSH callbacks/ledger.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

test("initial settlement ACK: original ledger and authenticated callback regressions", () => {
  const base = process.platform === "darwin" ? "/private/tmp" : tmpdir();
  const root = realpathSync(mkdtempSync(join(base, "gn1-"))), home = join(root, "home"), agent = join(root, "agent");
  mkdirSync(home, { mode: 0o700 }); mkdirSync(agent, { mode: 0o700 });
  try {
    const result = spawnSync(process.execPath, ["--experimental-test-module-mocks", "--unhandled-rejections=strict", "--test",
      fileURLToPath(new URL("./helpers/goal-initial-settlement-ack-ssh.mjs", import.meta.url))], {
      encoding: "utf8", timeout: 60_000, maxBuffer: 1024 * 1024,
      env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, XDG_CONFIG_HOME: home,
        PI_CODING_AGENT_DIR: agent, NPM_CONFIG_USERCONFIG: join(home, ".npmrc"), TMPDIR: root, TMP: root, TEMP: root,
        PI_OFFLINE: "1", LANG: "C", LC_ALL: "C" },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    for (const [kind, count] of [["tests", 25], ["pass", 25], ["fail", 0]])
      assert.match(result.stdout, new RegExp(`^(?:#|ℹ)\\s+${kind}\\s+${count}$`, "m"));
    const rows = result.stdout.split("\n").map(line => /^(?:# )?N1_LEDGER:(.*)$/.exec(line))
      .filter(Boolean).map(match => JSON.parse(match[1]));
    assert.equal(rows.length, 22);
    const ssh = rows.filter(row => /^original-ssh-(normal|lost|bad-ack|stale|stall-stop)$/.test(row.name));
    assert.equal(ssh.length, 5);
    for (const row of ssh) { assert.equal(row.authCalls, 0); assert.equal(row.sdkEntry, "refused"); }
    console.log(JSON.stringify({ scope: "OWNED_N1_CHILD_NOT_GOAL_H1", tests: 25, pass: 25, fail: 0,
      ledgerObservations: rows.length, originalSshCases: ssh.length, authCalls: 0, modelRequests: 0,
      observations: rows, childStderr: result.stderr }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
