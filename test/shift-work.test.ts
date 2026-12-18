import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { workShift } from "../src/shift.ts";
import { Ledger } from "../src/ledger.ts";

test("once shift clocks in/out and resumes a completed night without rerunning work", async () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  let runs = 0;
  try {
    mkdirSync(join(root, "runs"), { recursive: true });
    writeFileSync(join(root, "catburglar.config.json"), JSON.stringify({ rooms: [] }));
    const factory = async () => ({ run: async () => { runs++; } });
    const first = await workShift({ repo: root, once: true, runWork: factory });
    const second = await workShift({ repo: root, once: true, runWork: factory });
    assert.equal(first.boots, 1);
    assert.equal(first.crew?.model, "house rules");
    assert.equal(typeof first.crew?.tirion, "string");
    assert.equal(second.boots, 1);
    assert.equal(runs, 2);
    assert.ok(first.endedAt);
    assert.ok(second.endedAt);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("workflow events are written as readable local-time shift log lines", async () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    mkdirSync(join(root, "runs"), { recursive: true });
    const runWork = async ({ ledger }: { ledger: import("../src/ledger.ts").Ledger }) => ({
      run: async () => {
        ledger.append("workflow.step", {
          workflow: "break-in", step: "lock", stepNumber: 4, steps: 7,
        });
      },
    });
    await workShift({ repo: root, once: true, runWork });
    const night = readdirSync(join(root, "runs"))[0]!;
    const log = readFileSync(join(root, "runs", night, "shift.log"), "utf8");
    assert.match(log, /^\d{2}:\d{2}:\d{2}  break-in  step 4 of 7 \(lock\)$/m);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("window.open log uses source basename, line, and planned mutation label", async () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const runWork = async ({ ledger }: { ledger: import("../src/ledger.ts").Ledger }) => ({
      run: async () => {
        ledger.append("job.cased", { job: "job-a", file: "src/pricing.js", windows: [
          { id: "w1", line: 14, label: '\">=\" became \">\"' },
        ] });
        ledger.append("window.open", { job: "job-a", window: "w1" });
        ledger.append("window.closed", { job: "job-a", window: "w1", state: "locked" });
        ledger.append("trouble", { what: "sample trouble" });
        ledger.append("job.delivered", { job: "job-a", outcome: "delivered" });
      },
    });
    const view = await workShift({ repo: root, once: true, runWork });
    const night = readdirSync(join(root, "runs"))[0]!;
    const log = readFileSync(join(root, "runs", night, "shift.log"), "utf8");
    assert.ok(log.includes('break-in  pricing.js:14 ">=" became ">"'));
    assert.ok(log.includes("job.cased  job-a (src/pricing.js)"));
    assert.ok(log.includes("window.closed  job-a w1 locked"));
    assert.ok(log.includes("trouble  sample trouble"));
    assert.ok(log.includes("job.delivered  job-a delivered"));
    assert.ok(log.includes("shift  clocked in"));
    assert.ok(log.includes("shift  clocked out"));
    assert.ok(view.endedAt);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the shift files its morning report before clocking out, and clocks out even when the report fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const runWork = async () => ({ run: async () => undefined });
    const order: string[] = [];
    await workShift({ repo: root, once: true, runWork, fileReport: (ledger) => {
      order.push(ledger.events.at(-1)!.kind);
      ledger.append("report.filed", { headline: "A quiet night." });
    } });
    assert.notEqual(order[0], "shift.clocked_out");
    const failing = await workShift({ repo: root, once: true, runWork, fileReport: () => {
      throw new Error("disk full");
    } });
    assert.ok(failing.endedAt, "clocked out");
    assert.ok(failing.troubles.some((trouble) => trouble.what === "Morning report failed: disk full"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a restart picks up the newest unfinished night, counting night numbers as numbers", async () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    for (const name of ["2026-12-18-2", "2026-12-18-10"]) {
      mkdirSync(join(root, "runs", name), { recursive: true });
      Ledger.open(join(root, "runs", name, "events.jsonl")).append("shift.clocked_in", { night: name, hours: 8 });
    }
    let picked = "";
    await workShift({ repo: root, once: true, runWork: async ({ night }) => {
      picked = night;
      return { run: async () => undefined };
    } });
    assert.equal(picked, "2026-12-18-10");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
