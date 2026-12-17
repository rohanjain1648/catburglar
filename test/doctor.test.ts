import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { doctor } from "../src/doctor.ts";

test("doctor fails a missing base branch with a fix and never prints secrets", async () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  const lines: string[] = [];
  const log = console.log;
  console.log = (message?: unknown) => lines.push(String(message));
  try {
    writeFileSync(join(root, "catburglar.config.json"), JSON.stringify({
      base: "missing", sonar: { project: "project" }, rooms: [],
    }));
    const status = await doctor(root, { SONAR_TOKEN: "never-print-this" });
    assert.equal(status, 1);
    assert.ok(lines.some((line) =>
      line.includes("Base branch (missing): FAILED") && line.includes("Create or configure"),
    ));
    assert.ok(lines.some((line) => line.includes("SonarQube") && line.includes("warning")));
    assert.equal(lines.join("\n").includes("never-print-this"), false);
  } finally { console.log = log; rmSync(root, { recursive: true, force: true }); }
});

test("doctor runs each suite from a temporary worktree at base", async () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  const lines: string[] = [];
  const log = console.log;
  console.log = (message?: unknown) => lines.push(String(message));
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "test.mjs"), "process.exit(1);");
    writeFileSync(join(root, "catburglar.config.json"), JSON.stringify({ rooms: [
      {
        id: "shop", dir: ".", src: ["src"], tests: ".",
        test: { command: "node", args: ["test.mjs"] }, timeoutMs: 5000,
      },
    ] }));
    git("init", "-b", "main");
    git("config", "user.name", "Doctor test");
    git("config", "user.email", "doctor@example.invalid");
    git("add", ".");
    git("commit", "-m", "base");
    writeFileSync(join(root, "test.mjs"), "process.exit(0);");
    await doctor(root, {});
    assert.ok(lines.some((line) =>
      line.includes("Suite (shop): FAILED") && line.includes("Make the shop test command pass on main"),
    ));
  } finally { console.log = log; rmSync(root, { recursive: true, force: true }); }
});
