import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { workShift } from "../src/shift.ts";
import { fixture } from "./workflow-fixture.ts";

test("a work pass fetches shared Sonar intel once instead of once per source", async () => {
  const data = await fixture();
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.setHeader("content-type", "application/json");
    if (request.url?.startsWith("/api/measures/component_tree")) {
      response.end(JSON.stringify({ paging: { total: 0 }, components: [] }));
    } else response.end(JSON.stringify({ facets: [] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const oldHost = process.env.SONAR_HOST_URL;
  const oldProject = process.env.SONAR_PROJECT_KEY;
  delete process.env.SONAR_HOST_URL;
  delete process.env.SONAR_PROJECT_KEY;
  try {
    writeFileSync(join(data.repo, "catburglar.config.json"), JSON.stringify({
      base: "main", sonar: { host: `http://127.0.0.1:${address.port}`, project: "shop" },
      limits: { windowsPerFile: 1, locksPerNight: 10 },
      rooms: [{ id: "shop", dir: ".", src: ["src"], tests: "test",
        test: { command: "node", args: ["--test"] }, timeoutMs: 10_000 }],
    }));
    await workShift({ repo: data.repo, once: true, locksmith: {
      order: async () => ({ kind: "answer", verdict: "no_visible_effect", note: "none", vortex: "off" }),
    } });
    assert.equal(requests.filter((url) => url.startsWith("/api/measures/component_tree")).length, 3);
    assert.equal(requests.filter((url) => url.startsWith("/api/issues/search")).length, 3);
  } finally {
    if (oldHost === undefined) delete process.env.SONAR_HOST_URL;
    else process.env.SONAR_HOST_URL = oldHost;
    if (oldProject === undefined) delete process.env.SONAR_PROJECT_KEY;
    else process.env.SONAR_PROJECT_KEY = oldProject;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await data.cleanup();
  }
});
