import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runNightParent } from "../src/cli.ts";

test("night parent restarts a real child after it exits and respects configured delay", async () => {
  const dir = mkdtempSync(join(tmpdir(), "catburglar-"));
  const marker = join(dir, "first");
  try {
    const script = [
      "const fs=require('node:fs');",
      `const p=${JSON.stringify(marker)};`,
      "if(!fs.existsSync(p)){fs.writeFileSync(p,'x');process.exit(9)}",
    ].join(" ");
    const result = await runNightParent({
      command: process.execPath, args: ["-e", script], cwd: dir,
      restartDelayMs: 1, maxRestartDelayMs: 2, maxDeaths: 3, maxStarts: 2,
    });
    assert.equal(result.starts, 2);
    assert.equal(readFileSync(marker, "utf8"), "x");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CLI help describes every command", () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const result = spawnSync(process.execPath, ["--experimental-strip-types", cli, "help"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  for (const command of ["night", "shift", "dashboard", "report", "verify", "drill", "doctor", "help"]) {
    assert.match(result.stdout, new RegExp(`^  ${command}\\s+\\S+`, "m"));
  }
});

test("a clean shift exit ends the night parent without restarting", async () => {
  const result = await runNightParent({
    command: process.execPath, args: ["-e", "process.exit(0)"], restartDelayMs: 1, maxStarts: 3,
  });
  assert.deepEqual(result, { starts: 1, stopped: true });
});

test("ten child deaths in an hour stop the night parent and backoff is capped", async () => {
  const waits: number[] = [];
  const result = await runNightParent({
    command: process.execPath, args: ["-e", "process.exit(7)"], restartDelayMs: 1,
    maxRestartDelayMs: 4, maxDeaths: 10, onRestartWait: (ms: number) => waits.push(ms),
  });
  assert.deepEqual(result, { starts: 10, stopped: false });
  assert.deepEqual(waits, [1, 2, 4, 4, 4, 4, 4, 4, 4]);
});
