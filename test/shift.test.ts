import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { acquireShiftLock } from "../src/shift.ts";

test("a live process owns the lock and releasing it permits the next shift", async () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  const path = join(root, "shift.lock");
  const childScript = [
    "const fs=require('node:fs');",
    `fs.writeFileSync(${JSON.stringify(path)}, JSON.stringify({pid:process.pid,time:Date.now()}));`,
    "setInterval(() => {}, 1000);",
  ].join(" ");
  const child = spawn(process.execPath, ["-e", childScript], { stdio: "ignore" });
  try {
    const deadline = Date.now() + 30_000;
    while (!existsSync(path) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(existsSync(path), "child did not write its live lock");
    assert.throws(() => acquireShiftLock(path), /already running/);
    child.kill("SIGKILL");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    assert.doesNotThrow(() => acquireShiftLock(path)());
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
});

test("an untouched or dead-pid lock is stale", () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const path = join(root, "shift.lock");
    writeFileSync(path, JSON.stringify({ pid: 2_000_000_000, time: 0 }));
    assert.doesNotThrow(() => acquireShiftLock(path)());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("an empty lock is treated as stale", () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const path = join(root, "shift.lock");
    writeFileSync(path, "");
    assert.doesNotThrow(() => acquireShiftLock(path)());
  } finally { rmSync(root, { recursive: true, force: true }); }
});
