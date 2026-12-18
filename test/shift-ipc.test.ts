import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readLedger } from "../src/ledger.ts";

test("a real shift child clocks out after its slow locksmith step on IPC stop", async () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(repo, "test"), { recursive: true });
  writeFileSync(join(repo, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(repo, "src", "math.js"), "export function clamp(value) { return value < 10 ? value : 0; }\n");
  writeFileSync(join(repo, "test", "math.test.js"), "import test from 'node:test'; test('empty', () => {});\n");
  writeFileSync(join(repo, "catburglar.config.json"), JSON.stringify({
    base: "main", rooms: [{ id: "shop", dir: ".", src: ["src"], tests: "test",
      test: { command: "node", args: ["--test"] }, timeoutMs: 5000 }],
    limits: { windowsPerFile: 2, locksPerNight: 10, locksmithMinutes: 1, gateMinutes: 1, patrolMinutes: 1 },
  }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-b", "main");
  git("config", "user.name", "IPC test");
  git("config", "user.email", "ipc@example.invalid");
  git("add", ".");
  git("commit", "-m", "base");
  const script = fileURLToPath(new URL("./fixtures/slow-ipc-shift.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--experimental-strip-types", script, repo], {
    env: { ...process.env, OMEGA_MODEL: "" }, stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  try {
    let output = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => { output += chunk; });
    child.stderr?.on("data", (chunk) => { output += chunk; });
    // Loading @future-agi/omega-core takes seconds on its own and several times longer while the whole
    // suite runs at once. The wait ends as soon as the child reaches the locksmith.
    const deadline = Date.now() + 120_000;
    while (!output.includes("order-started") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(output.includes("order-started"), `shift child did not reach locksmith: ${output}`);
    child.send("stop");
    const exit = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    assert.equal(exit, 0);
    const runDir = join(repo, "runs");
    const night = readdirSync(runDir)[0]!;
    const events = readLedger(join(runDir, night, "events.jsonl"));
    assert.ok(events.some((event) => event.kind === "shift.clocked_out"));
    assert.equal(events.filter((event) => event.kind === "lock.ordered").length, 1);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
});
