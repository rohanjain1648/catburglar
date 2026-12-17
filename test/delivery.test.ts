import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { deliver } from "../src/delivery.ts";
import { Sonar } from "../src/sonar.ts";
import { fixture, git } from "./workflow-fixture.ts";

async function sonarGate(data: Awaited<ReturnType<typeof fixture>>, status: "OK" | "ERROR" | "NONE") {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url?.includes("project_pull_requests/list")) {
      response.end(JSON.stringify({ pullRequests: [{ key: "12", commit: { sha: git(data.repo, "rev-parse", "nightshift/night-1/job-1") } }] }));
      return;
    }
    response.end(JSON.stringify({ projectStatus: { status, conditions: status === "ERROR" ? [{ status: "ERROR", metricKey: "coverage", actualValue: "10", errorThreshold: "80", comparator: "LT" }] : [] } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  data.kit.sonar = new Sonar({ host: `http://127.0.0.1:${address.port}`, project: "shop", wait: async () => {} });
  return () => new Promise<void>((resolve) => server.close(() => resolve()));
}

async function seedLockedJob(data: Awaited<ReturnType<typeof fixture>>): Promise<void> {
  const branch = "nightshift/night-1/job-1";
  git(data.repo, "branch", branch, "main");
  data.kit.ledger.append("job.cased", { job: "job-1", room: "shop", file: "src/math.js", why: "test", windows: [{ id: data.mutant.id, line: data.mutant.line, label: data.mutant.label, before: data.mutant.before, after: data.mutant.after }] });
  data.kit.ledger.append("window.closed", { job: "job-1", window: data.mutant.id, state: "locked", testFile: "test/lock.test.js" });
}

test("nothing and missing Sonar hold without pushing", async () => {
  const empty = await fixture();
  try {
    assert.equal((await deliver(empty.kit, "job-1")).outcome, "nothing");
    assert.deepEqual(empty.hostCalls, []);
  } finally { await empty.cleanup(); }
  const locked = await fixture();
  try {
    await seedLockedJob(locked);
    const result = await deliver(locked.kit, "job-1");
    assert.equal(result.outcome, "held");
    assert.match(result.reason, /SonarQube/);
    assert.deepEqual(locked.hostCalls, []);
  } finally { await locked.cleanup(); }
});

test("only a passed gate with auto merge can call merge", async (t) => {
  for (const scenario of [
    { status: "ERROR" as const, merge: "auto" as const, outcome: "held", reason: "coverage 10, needs at least 80", merges: 0 },
    { status: "NONE" as const, merge: "auto" as const, outcome: "held", reason: "No quality gate", merges: 0 },
    { status: "OK" as const, merge: "hold" as const, outcome: "held", reason: "Ready. The gate passed; waiting for your approval.", merges: 0 },
    { status: "OK" as const, merge: "auto" as const, outcome: "merged", reason: "Quality gate passed.", merges: 1 },
  ]) {
    await t.test(`${scenario.status}/${scenario.merge}`, async () => {
      const data = await fixture();
      const closeServer = await sonarGate(data, scenario.status);
      try {
        await seedLockedJob(data);
        data.kit.config.merge = scenario.merge;
        const result = await deliver(data.kit, "job-1");
        assert.equal(result.outcome, scenario.outcome);
        assert.equal(result.reason, scenario.reason);
        assert.equal(data.hostCalls.filter((call) => call.startsWith("merge:")).length, scenario.merges);
        assert.equal(data.hostCalls.filter((call) => call.startsWith("push:")).length, 1);
      } finally { await closeServer(); await data.cleanup(); }
    });
  }
});

test("a missing branch returns nothing without pushing", async () => {
  const data = await fixture();
  try {
    data.kit.ledger.append("job.cased", { job: "job-1", room: "shop", file: "src/math.js", why: "test", windows: [{ id: data.mutant.id, line: data.mutant.line, label: data.mutant.label, before: data.mutant.before, after: data.mutant.after }] });
    data.kit.ledger.append("window.closed", { job: "job-1", window: data.mutant.id, state: "locked" });
    assert.equal((await deliver(data.kit, "job-1")).outcome, "nothing");
    assert.deepEqual(data.hostCalls, []);
  } finally { await data.cleanup(); }
});
