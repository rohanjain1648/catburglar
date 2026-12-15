import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { defineWorkflow, toolStep } from "@future-agi/omega-core";
import { runDurable } from "../src/durable.ts";

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function waitForText(file: string, text: string, child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      clearInterval(poll);
      clearTimeout(timeout);
      child.removeListener("error", onError);
      child.removeListener("exit", onExit);
      if (error) reject(error);
      else resolve();
    };
    const pollFile = () => {
      try {
        if (readFileSync(file, "utf8").includes(text)) finish();
      } catch (error) {
        if (!isMissingFile(error)) finish(error as Error);
      }
    };
    const onError = (error: Error) => finish(error);
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      finish(new Error(`Fixture exited before writing its marker (code ${code}, signal ${signal})`));
    };
    const poll = setInterval(pollFile, 25);
    const timeout = setTimeout(() => finish(new Error("Fixture did not start")), 10000);
    child.once("error", onError);
    child.once("exit", onExit);
    pollFile();
  });
}

function killWorkflow(side: string, interrupted: boolean) {
  return defineWorkflow({
    name: "kill-fixture",
    steps: [
      toolStep("finished", {
        name: "finished",
        description: "done",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: () => {
          writeFileSync(side, "finished\n", { flag: "a" });
          return { ok: true };
        },
      }),
      toolStep("blocked", {
        name: "blocked",
        description: "block",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: () => {
          writeFileSync(side, interrupted ? "resumed\n" : "entered\n", { flag: "a" });
          return interrupted ? { ok: true } : new Promise(() => {});
        },
      }),
    ],
  });
}

test("finished workflows replay; keys are isolated; corrupt snapshots are set aside", async () => {
  const dir = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    let calls = 0;
    const workflow = defineWorkflow({
      name: "replay",
      steps: [toolStep("work", {
        name: "count",
        description: "count",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: () => ({ count: ++calls }),
      })],
    });
    const first = await runDurable("a/b", workflow, {}, { dir });
    const replay = await runDurable("a/b", workflow, {}, { dir });
    const other = await runDurable("a?b", workflow, {}, { dir });
    assert.deepEqual(replay, first);
    assert.deepEqual(other, { count: 2 });
    assert.equal(calls, 2);

    const corruptPath = join(
      dir,
      `broken-${createHash("sha256").update("broken").digest("hex").slice(0, 8)}.json`,
    );
    writeFileSync(corruptPath, "not-json");
    await runDurable("broken", workflow, {}, { dir });
    assert.equal(readFileSync(`${corruptPath}.corrupt`, "utf8"), "not-json");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed step resumes from its failed checkpoint", async () => {
  const dir = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    let calls = 0;
    const workflow = defineWorkflow({
      name: "retry",
      steps: [toolStep("flaky", {
        name: "flaky",
        description: "sometimes fails",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: () => {
          calls++;
          if (calls === 1) throw new Error("temporary failure");
          return { ok: true };
        },
      })],
    });
    await assert.rejects(runDurable("retry", workflow, {}, { dir }), /temporary failure/);
    let resumed = "";
    const result = await runDurable("retry", workflow, {}, {
      dir,
      onResume: (step) => { resumed = step.step; },
    });
    assert.equal(resumed, "flaky");
    assert.deepEqual(result, { ok: true });
    assert.equal(calls, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SIGKILL resumes the next step without rerunning finished steps", async () => {
  const dir = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const side = join(dir, "effects.txt");
    const fixture = fileURLToPath(new URL("./fixtures/durable-kill.ts", import.meta.url));
    const child = spawn(process.execPath, ["--experimental-strip-types", fixture, dir, side], { stdio: "ignore" });
    await waitForText(side, "entered", child);
    child.kill("SIGKILL");
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => resolve());
    });

    const workflow = killWorkflow(side, true);
    let resumedStep: { step: string; stepNumber: number } | undefined;
    await runDurable("fixture", workflow, {}, {
      dir,
      onResume: (step) => { resumedStep = step; },
    });
    const expectedStepNumber = workflow.workflow.nodes.findIndex((node) => node.id === "blocked") + 1;
    assert.equal(resumedStep?.step, "blocked");
    assert.equal(resumedStep?.stepNumber, expectedStepNumber);
    assert.deepEqual(readFileSync(side, "utf8").trim().split("\n"), ["finished", "entered", "resumed"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
