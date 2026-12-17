import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import test from "node:test";
import { Sonar } from "../src/sonar.ts";

async function withServer(handler: (url: URL, authorization: string | undefined) => { status?: number; body: unknown }, run: (sonar: Sonar, calls: string[]) => Promise<void>): Promise<void> {
  const calls: string[] = [];
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://local");
    calls.push(`${url.pathname}${url.search}`);
    const result = handler(url, request.headers.authorization);
    response.statusCode = result.status ?? 200;
    response.end(JSON.stringify(result.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try { await run(new Sonar({ host: `http://127.0.0.1:${address.port}`, project: "p", token: "secret", wait: async () => {} }), calls); }
  finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}
function pr(sha: string) { return { pullRequests: [{ key: "42", commit: { sha } }] }; }
function gate(status: string, conditions: unknown[] = []) { return { projectStatus: { status, conditions } }; }

test("intel paginates at 500, merges issue facets, and sends bearer auth", async () => {
  await withServer((url, auth) => {
    assert.equal(auth, "Bearer secret");
    if (url.pathname.endsWith("component_tree")) {
      assert.equal(url.searchParams.get("ps"), "500");
      return { body: { paging: { total: 501 }, components: [{ path: `src/${url.searchParams.get("p")}.ts`, measures: [{ metric: "coverage", value: "75" }] }] } };
    }
    return { body: { facets: [{ property: "files", values: [{ val: "src/1.ts", count: 2 }] }] } };
  }, async (sonar, calls) => {
    const intel = await sonar.intel();
    assert.equal(intel.get("src/1.ts")?.coverage, 75);
    assert.equal(intel.get("src/1.ts")?.openIssues, 2);
    assert.equal(calls.length, 3);
  });
});

test("waitForGate waits for the matching commit, then returns passed", async () => {
  let poll = 0;
  await withServer((url) => {
    if (url.pathname.endsWith("pull_requests/list")) return { body: pr(poll++ === 0 ? "old" : "wanted") };
    return { body: gate("OK") };
  }, async (sonar) => assert.equal((await sonar.waitForGate({ pullRequest: "42", commit: "wanted" }, 1000)).status, "passed"));
});

test("formats both failing gate comparators and handles NONE", async () => {
  await withServer((url) => ({ body: url.pathname.endsWith("pull_requests/list") ? pr("wanted") : gate("ERROR", [
    { status: "ERROR", metricKey: "new_coverage", actualValue: "61.2", errorThreshold: "80", comparator: "LT" },
    { status: "ERROR", metricKey: "new_duplicated_lines_density", actualValue: "7.1", errorThreshold: "3", comparator: "GT" },
  ]) }), async (sonar) => {
    const failed = await sonar.waitForGate({ pullRequest: "42", commit: "wanted" }, 1000);
    assert.deepEqual(failed.status === "failed" ? failed.conditions : [], ["new_coverage 61.2, needs at least 80", "new_duplicated_lines_density 7.1, must be at most 3"]);
  });
  await withServer((url) => ({ body: url.pathname.endsWith("pull_requests/list") ? pr("wanted") : gate("NONE") }), async (sonar) => assert.equal((await sonar.waitForGate({ pullRequest: "42", commit: "wanted" }, 1000)).status, "none"));
});

test("401, 403, and 404 are none and never passed", async () => {
  for (const status of [401, 403, 404]) await withServer(() => ({ status, body: { message: "denied" } }), async (sonar) => {
    const result = await sonar.mainGate();
    assert.equal(result.status, "none");
    assert.notEqual(result.status, "passed");
    if (result.status === "none") assert.doesNotMatch(result.reason, /secret/);
  });
});

test("retries 503 three times before succeeding, then stops after fourth 503", async () => {
  let calls = 0;
  await withServer(() => ({ status: ++calls < 3 ? 503 : 200, body: gate("OK") }), async (sonar) => assert.equal((await sonar.mainGate()).status, "passed"));
  calls = 0;
  await withServer(() => ({ status: ++calls < 5 ? 503 : 200, body: gate("OK") }), async (sonar) => {
    const result = await sonar.mainGate();
    assert.equal(result.status, "none");
    assert.equal(calls, 4);
  });
});

test("waitForGate times out and never puts the token in a reason", async () => {
  await withServer((url) => ({ body: url.pathname.endsWith("pull_requests/list") ? pr("old") : gate("OK") }), async (sonar) => {
    const result = await sonar.waitForGate({ pullRequest: "42", commit: "wanted" }, 1);
    assert.equal(result.status, "none");
    if (result.status === "none") assert.doesNotMatch(result.reason, /secret/);
  });
});

test("mainGate passes and fails", async () => {
  let status = "OK";
  await withServer(() => ({ body: gate(status, [{ status: "ERROR", metricKey: "coverage", actualValue: "20", errorThreshold: "80", comparator: "LT" }]) }), async (sonar) => {
    assert.equal((await sonar.mainGate()).status, "passed");
    status = "ERROR";
    assert.equal((await sonar.mainGate()).status, "failed");
  });
});
