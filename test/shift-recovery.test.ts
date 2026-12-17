import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { workShift } from "../src/shift.ts";
import { readLedger } from "../src/ledger.ts";
import { fixture } from "./workflow-fixture.ts";

function config(limit: number, windows: number) {
  return {
    base: "main",
    limits: {
      windowsPerFile: windows, locksPerNight: limit,
      locksmithMinutes: 1, gateMinutes: 1, patrolMinutes: 1,
    },
    rooms: [{
      id: "shop", dir: ".", src: ["src"], tests: "test",
      test: { command: "node", args: ["--test"] }, timeoutMs: 15000,
    }],
  };
}

function lockTest(request: { prompt: string; cwd: string }, calls: { count: number }, downFor: number) {
  calls.count++;
  if (calls.count <= downFor) return { kind: "unavailable" as const, reason: "Tirion is offline" };
  const testFile = request.prompt.match(/^Write at exactly: ([^\r\n]+)/m)?.[1]?.replace(/\.$/, "");
  const sourceFile = request.prompt.match(/^File: ([^;]+);/m)?.[1];
  assert.ok(testFile && sourceFile);
  writeFileSync(join(request.cwd, testFile), [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    `import { clamp } from "../${sourceFile}";`,
    'test("clamp preserves values around its upper bound", () => {',
    '  assert.equal(clamp(10), 0);',
    '  assert.equal(clamp(11), 0);',
    '});',
  ].join("\n"));
  return { kind: "answer" as const, verdict: "lock_fitted" as const, note: "prepared", vortex: "off" as const };
}

test("Tirion outage pauses once, probes, then retries waiting windows until locked", async () => {
  const data = await fixture();
  const calls = { count: 0 };
  try {
    writeFileSync(join(data.repo, "catburglar.config.json"), JSON.stringify(config(20, 2)));
    const view = await workShift({ repo: data.repo, once: true, retryMinutes: 0, locksmith: {
      order: async (request) => lockTest(request, calls, 3),
    } });
    const events = readLedger(join(data.repo, "runs", String(view.night), "events.jsonl"));
    assert.ok(calls.count >= 4, `expected recovery order, got ${calls.count}; ` +
      `states=${view.jobs.map((job) => job.windows.map((window) => window.state).join(",")).join("|")}; ` +
      `events=${events.map((event) => event.kind).join(",")}`);
    const waiting = events.filter((event) => event.kind === "window.closed" && event.data.state === "waiting");
    assert.ok(waiting.length > 0);
    assert.ok(waiting.every((event) => typeof event.data.try === "number"));
    const states = view.jobs.flatMap((job) => job.windows).map((window) => window.state);
    assert.ok(states.includes("locked"));
    assert.ok(states.every((state) => state === "locked" || state === "caught"));
    assert.equal(view.troubles.filter((item) => item.what === "Tirion unavailable").length, 1);
  } finally { await data.cleanup(); }
});

test("locksPerNight limits actual locksmith orders and reports the cap once", async () => {
  const data = await fixture();
  let orders = 0;
  try {
    writeFileSync(join(data.repo, "catburglar.config.json"), JSON.stringify(config(2, 2)));
    const view = await workShift({ repo: data.repo, once: true, locksmith: {
      order: async () => {
        orders++;
        return { kind: "answer", verdict: "no_visible_effect", note: "no effect", vortex: "off" };
      },
    } });
    assert.equal(orders, 2);
    assert.equal(view.troubles.filter((item) => item.what === "locksPerNight cap reached").length, 1);
    const events = readLedger(join(data.repo, "runs", String(view.night), "events.jsonl"));
    const waiting = events.filter((event) => event.kind === "window.closed" && event.data.state === "waiting");
    assert.ok(waiting.length > 0);
    assert.ok(waiting.every((event) => typeof event.data.try === "number"));
  } finally { await data.cleanup(); }
});

test("a second Tirion outage in the same night is recorded as its own trouble", async () => {
  const data = await fixture();
  const calls = { count: 0 };
  const down = new Set([1, 2, 3, 5, 6, 7]);
  try {
    writeFileSync(join(data.repo, "catburglar.config.json"), JSON.stringify(config(40, 25)));
    const view = await workShift({ repo: data.repo, once: true, retryMinutes: 0, locksmith: {
      order: async (request) => {
        const reply = lockTest(request, calls, 0);
        return down.has(calls.count) ? { kind: "unavailable" as const, reason: "Tirion is offline" } : reply;
      },
    } });
    assert.ok(calls.count >= 8, `expected two outages and recoveries, got ${calls.count} orders`);
    assert.equal(view.troubles.filter((item) => item.what === "Tirion unavailable").length, 2);
  } finally { await data.cleanup(); }
});
