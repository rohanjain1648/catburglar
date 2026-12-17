import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ModelProvider } from "@future-agi/omega-core";
import { CrewMemory } from "../src/crew.ts";
import { caseJob } from "../src/casing.ts";
import { Sonar } from "../src/sonar.ts";
import { fixture, git } from "./workflow-fixture.ts";

test("SQLite crew memory recalls facts after reopening", async () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const file = join(root, "crew.sqlite");
    const memory = await CrewMemory.open(file);
    await memory.remember("Boundary bug in clamp at src/math.js", ["boundary", "clamp"]);
    assert.equal((await memory.recall("Boundary bug", 5)).some((item) => item.includes("clamp")), true);
    await memory.close();
    const reopened = await CrewMemory.open(file);
    assert.equal((await reopened.recall("Boundary bug", 5)).some((item) => item.includes("clamp")), true);
    await reopened.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("house rules case a file and the durable result replays", async () => {
  const data = await fixture();
  try {
    const input = { job: "case-1", room: data.kit.config.rooms[0]!, file: "src/math.js" };
    const first = await caseJob(data.kit, input);
    const replay = await caseJob(data.kit, input);
    assert.deepEqual(replay, first);
    assert.equal(first[0]?.id, data.mutant.id);
    assert.equal(data.kit.ledger.events.filter((event) => event.kind === "job.cased").length, 1);
    assert.match(String(data.kit.ledger.events.find((event) => event.kind === "job.cased")?.data.why), /No SonarQube/);
  } finally { await data.cleanup(); }
});

test("casing uses real local Sonar intel and drops a mutant closed on the base branch", async () => {
  const data = await fixture();
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.setHeader("content-type", "application/json");
    response.end(request.url?.includes("measures/component_tree")
      ? JSON.stringify({ paging: { total: 0 }, components: [] })
      : JSON.stringify({ facets: [] }));
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    data.kit.sonar = new Sonar({ host: `http://127.0.0.1:${address.port}`, project: "shop" });
    const closedFile = `test/math.${data.mutant.id}.test.js`;
    await import("node:fs").then(({ writeFileSync }) => writeFileSync(`${data.repo}/${closedFile}`, "// prior lock\n"));
    git(data.repo, "add", closedFile);
    git(data.repo, "commit", "-m", "prior night lock");
    const windows = await caseJob(data.kit, { job: "case-2", room: data.kit.config.rooms[0]!, file: "src/math.js" });
    assert.equal(windows.some((window) => window.id === data.mutant.id), false);
    assert.equal(requests.length, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await data.cleanup();
  }
});

test("the burglar model answer chooses only known candidates", async () => {
  const data = await fixture();
  try {
    const provider: ModelProvider = {
      id: "answer-provider",
      supports: ["text"],
      async generate() { return { content: [{ type: "text", text: JSON.stringify({ why: "Model picked the boundary.", windows: [data.mutant.id, "unknown"] }) }] }; },
    };
    data.kit.model = { provider, name: provider.id };
    const windows = await caseJob(data.kit, { job: "case-model", room: data.kit.config.rooms[0]!, file: "src/math.js" });
    assert.equal(windows.some((window) => window.id === "unknown"), false);
    assert.equal(String(data.kit.ledger.events.find((event) => event.kind === "job.cased")?.data.why), "Model picked the boundary.");
  } finally { await data.cleanup(); }
});

test("a failed model adds trouble and falls back to house rules", async () => {
  const data = await fixture();
  try {
    const provider: ModelProvider = {
      id: "throwing-provider",
      supports: ["text"],
      async generate() { throw new Error("model outage"); },
    };
    data.kit.model = { provider, name: provider.id };
    const windows = await caseJob(data.kit, { job: "case-3", room: data.kit.config.rooms[0]!, file: "src/math.js" });
    assert.equal(windows[0]?.id, data.mutant.id);
    assert.equal(data.kit.ledger.events.some((event) => event.kind === "trouble" && String(event.data.what).includes("model outage")), true);
  } finally { await data.cleanup(); }
});
