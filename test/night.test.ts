import assert from "node:assert/strict";
import test from "node:test";
import type { LedgerEvent } from "../src/ledger.ts";
import { foldNight } from "../src/night.ts";

const event = (
  seq: number,
  kind: string,
  data: Record<string, unknown>,
  at = `2025-01-01T00:00:0${seq}Z`,
): LedgerEvent => ({ seq, kind, data, at, prev: "", hash: "" });

test("folds jobs, window transitions, counts, delivery and trouble", () => {
  const events = [
    event(1, "shift.clocked_in", { night: "n1", repo: "repo", hours: 8, crew: { locksmith: "T" } }),
    event(2, "job.cased", {
      job: "j",
      room: "r",
      file: "src/a.ts",
      why: "why",
      windows: [{ id: "w", line: 4, label: "label", before: "a", after: "b" }],
    }),
    event(3, "window.open", { job: "j", window: "w" }),
    event(4, "window.dossier", { job: "j", window: "w", story: "customer impact" }),
    event(5, "window.closed", { job: "j", window: "w", state: "locked", testFile: "test/a.test.ts" }),
    event(6, "job.delivered", { job: "j", outcome: "merged", reason: "green", branch: "fix" }),
    event(7, "trouble", { what: "warning" }),
    event(8, "report.filed", { headline: "All secure" }),
  ];
  const night = foldNight(events);
  assert.equal(night.jobs[0]?.windows[0]?.state, "locked");
  assert.equal(night.jobs[0]?.windows[0]?.story, "customer impact");
  assert.equal(night.jobs[0]?.delivery?.outcome, "merged");
  assert.equal(night.counts.locked, 1);
  assert.equal(night.troubles[0]?.what, "warning");
  assert.equal(night.headline, "All secure");
});

test("a retry close replaces the prior waiting state", () => {
  const night = foldNight([
    event(1, "job.cased", {
      job: "retry", room: "r", file: "src/a.ts", why: "why",
      windows: [{ id: "w", line: 1, label: "bug", before: "a", after: "b" }],
    }),
    event(2, "window.closed", { job: "retry", window: "w", try: 1, state: "waiting" }),
    event(3, "window.closed", { job: "retry", window: "w", try: 2, state: "locked", testFile: "test/a.test.ts" }),
  ]);
  assert.equal(night.jobs[0]?.windows[0]?.state, "locked");
  assert.equal(night.counts.waiting, 0);
  assert.equal(night.counts.locked, 1);
});

test("records boots, outages and resume progress; retains a window on recase", () => {
  const events = [
    event(1, "shift.clocked_in", { night: "n", repo: "r", hours: 1, crew: {} }, "2025-01-01T00:00:00Z"),
    event(2, "job.cased", {
      job: "j",
      room: "r",
      file: "a",
      why: "w",
      windows: [{ id: "x", line: 1, label: "x", before: "", after: "" }],
    }, "2025-01-01T00:00:01Z"),
    event(3, "window.closed", { job: "j", window: "x", state: "caught" }, "2025-01-01T00:00:02Z"),
    event(4, "shift.heartbeat", { doing: "tests" }, "2025-01-01T00:00:03Z"),
    event(5, "shift.clocked_in", { night: "n", repo: "r", hours: 1, crew: {} }, "2025-01-01T00:01:03Z"),
    event(6, "workflow.resumed", {
      workflow: "breakin",
      step: "inspect",
      stepNumber: 2,
      steps: 4,
    }, "2025-01-01T00:01:04Z"),
    event(7, "job.cased", {
      job: "j",
      room: "r",
      file: "a",
      why: "w",
      windows: [
        { id: "x", line: 1, label: "x", before: "", after: "" },
        { id: "y", line: 2, label: "y", before: "", after: "" },
      ],
    }, "2025-01-01T00:01:05Z"),
  ];
  const night = foldNight(events);
  assert.equal(night.boots, 2);
  assert.equal(night.outages[0]?.seconds, 60);
  assert.equal(night.outages[0]?.resumed?.step, "inspect");
  assert.equal(night.jobs[0]?.windows[0]?.state, "caught");
  assert.equal(night.counts.dark, 1);
});

test("Tirion is down from its unavailable trouble until the locksmith recovers", () => {
  const down = [
    event(1, "shift.clocked_in", { night: "n1", repo: "repo", hours: 8, crew: {} }),
    event(2, "trouble", { what: "Tirion unavailable" }),
  ];
  assert.equal(foldNight(down).locksmithDown, true);
  assert.equal(foldNight([...down, event(3, "locksmith.recovered", {})]).locksmithDown, false);
  assert.equal(foldNight([down[0]!, event(2, "trouble", { what: "something else" })]).locksmithDown, false);
});
