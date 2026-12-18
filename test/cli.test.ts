import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runNightParent } from "../src/cli.ts";
import { Ledger } from "../src/ledger.ts";

test("the CLI reads .env from the repository it runs in", async () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  const posts: string[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
    request.on("end", () => { posts.push(body); response.end(); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    Ledger.open(join(root, "runs", "2026-12-18", "events.jsonl")).append("shift.clocked_in", {
      night: "2026-12-18", repo: root, hours: 8, crew: { model: "house rules", tirion: "unknown" },
    });
    // The blank lines are what a copied .env.example holds; counted as set, they would break the config.
    writeFileSync(join(root, ".env"),
      `MORNING_WEBHOOK_URL=http://127.0.0.1:${port}/hook\nSONAR_PROJECT_KEY=\nTIRION_BIN=\n`);
    const env = { ...process.env };
    delete env.MORNING_WEBHOOK_URL;
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    const child = spawn(process.execPath, ["--experimental-strip-types", cli, "report"], {
      cwd: root, env, stdio: "pipe",
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    assert.equal(code, 0, stderr);
    assert.equal(posts.length, 1, "the webhook from .env was not called");
    assert.match(posts[0]!, /I broke into your code/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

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
