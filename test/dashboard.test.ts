import assert from "node:assert/strict";
import { request } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startDashboard } from "../src/dashboard.ts";
import { Ledger } from "../src/ledger.ts";

interface Reply { status: number; headers: IncomingHttpHeaders; body: string }

// node:http sends the path exactly as given, so dot segments and odd encodings reach the server untouched.
function get(base: string, path: string, options: { method?: string; host?: string } = {}): Promise<Reply> {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const outgoing = request({
      host: url.hostname, port: url.port, path, method: options.method ?? "GET",
      headers: options.host ? { host: options.host } : {},
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

type View = Record<string, unknown>;
interface Stream { next(wanted: (view: View) => boolean, ms?: number): Promise<View>; close(): void }

function openStream(base: string, path: string): Promise<Stream> {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const views: Array<Record<string, unknown>> = [];
    let buffer = "";
    const outgoing = request({ host: url.hostname, port: url.port, path }, (response: IncomingMessage) => {
      assert.equal(response.statusCode, 200);
      assert.match(String(response.headers["content-type"]), /^text\/event-stream/);
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        buffer += chunk;
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          const lines = block.split("\n").filter((line) => line.startsWith("data: "));
          const data = lines.map((line) => line.slice(6)).join("");
          if (data) views.push(JSON.parse(data) as Record<string, unknown>);
        }
      });
      resolve({
        async next(wanted, ms = 5000) {
          const deadline = Date.now() + ms;
          while (Date.now() < deadline) {
            const index = views.findIndex(wanted);
            if (index >= 0) return views.splice(0, index + 1).at(-1)!;
            await new Promise((done) => setTimeout(done, 20));
          }
          throw new Error(`no matching stream message in ${ms} ms`);
        },
        close: () => outgoing.destroy(),
      });
    });
    outgoing.on("error", (error) => { if (!outgoing.destroyed) reject(error); });
    outgoing.end();
  });
}

interface Street { runs: string; root: string; close(): void }

function street(): Street {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  return { root, runs: join(root, "runs"), close: () => rmSync(root, { recursive: true, force: true }) };
}

function night(runs: string, id: string, startedMsAgo = 0): Ledger {
  const ledger = Ledger.open(join(runs, id, "events.jsonl"), { now: () => new Date(Date.now() - startedMsAgo) });
  ledger.append("shift.clocked_in", { night: id, repo: "repo", hours: 8, crew: { model: "house rules", tirion: "t" } });
  ledger.append("job.cased", { job: "shop/src/a.js", room: "shop", file: "src/a.js", why: "",
    windows: [{ id: "w1", line: 3, label: '"<" became "<="', before: "a < b", after: "a <= b" }] });
  return ledger;
}

test("serves the page, its two assets and the night list with a strict policy", async () => {
  const place = street();
  night(place.runs, "2025-04-05-2");
  night(place.runs, "2025-04-05-10");
  mkdirSync(join(place.runs, "scratch"), { recursive: true });
  const board = await startDashboard({ runs: place.runs, port: 0 });
  try {
    assert.match(board.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const page = await get(board.url, "/");
    assert.equal(page.status, 200);
    assert.match(String(page.headers["content-type"]), /^text\/html/);
    const policy = String(page.headers["content-security-policy"]);
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /script-src 'self'/);
    assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval|\*/);
    assert.equal(page.headers["x-content-type-options"], "nosniff");
    assert.match(page.body, /<script src="\/skyline\.js" defer><\/script>/);
    assert.doesNotMatch(page.body, /<script>|\sstyle=|\son[a-z]+=/i, "nothing inline for the policy to allow");
    assert.match(String((await get(board.url, "/skyline.js")).headers["content-type"]), /^text\/javascript/);
    assert.match(String((await get(board.url, "/skyline.css")).headers["content-type"]), /^text\/css/);
    const nights = await get(board.url, "/api/nights");
    assert.equal(nights.status, 200);
    const list = JSON.parse(nights.body) as Array<{ id: string }>;
    assert.deepEqual(list.map((item) => item.id), ["2025-04-05-10", "2025-04-05-2"],
      "newest first, folders without a ledger left out");
  } finally { await board.close(); place.close(); }
});

test("a night comes back folded, with alive, the log tail and each window's steps", async () => {
  const place = street();
  const ledger = night(place.runs, "2025-04-05");
  ledger.append("window.open", { job: "shop/src/a.js", window: "w1" });
  ledger.append("workflow.step", { key: "2025-04-05/breakin/shop/src/a.js/w1", workflow: "break-in", step: "lock",
    stepNumber: 3, steps: 7 });
  writeFileSync(join(place.runs, "2025-04-05", "shift.log"), ["one", "two", "three"].join("\n") + "\n");
  const board = await startDashboard({ runs: place.runs, port: 0 });
  try {
    const reply = await get(board.url, "/api/night/2025-04-05");
    assert.equal(reply.status, 200);
    const view = JSON.parse(reply.body) as Record<string, any>;
    assert.equal(view.id, "2025-04-05");
    assert.equal(view.alive, true);
    assert.equal(view.ended, false);
    assert.equal(view.hasReport, false);
    assert.equal(view.jobs[0].windows[0].state, "open");
    assert.deepEqual(view.active, { job: "shop/src/a.js", window: "w1" });
    assert.deepEqual(view.log, ["one", "two", "three"]);
    const steps = view.history["shop/src/a.js"].w1 as Array<{ what: string }>;
    assert.deepEqual(steps.map((step) => step.what), ["Bug planted", "Step 3 of 7: lock"]);
    assert.equal((await get(board.url, "/api/night/2025-04-06")).status, 404);
  } finally { await board.close(); place.close(); }
});

test("traversal attempts, bad night ids and other methods get nowhere", async () => {
  const place = street();
  night(place.runs, "2025-04-05");
  writeFileSync(join(place.root, "secret.txt"), "the-secret");
  const board = await startDashboard({ runs: place.runs, port: 0 });
  try {
    for (const path of [
      "/api/night/../../secret.txt", "/api/night/..%2F..%2Fsecret.txt", "/api/night/2025-04-05/../../secret.txt",
      "/report/..%5C..%5Csecret.txt", "/report/2025-04-05%00", "/skyline.js/../../secret.txt", "/../secret.txt",
      "//secret.txt", "/api/night/2025-4-5", "/api/night/2025-04-05x", "/api/night/2025-04-05/stream/../..",
      "/public/skyline.js", "/src/dashboard.ts", "/package.json",
    ]) {
      const reply = await get(board.url, path);
      assert.equal(reply.status, 404, path);
      assert.doesNotMatch(reply.body, /the-secret|"dependencies"/, path);
    }
    for (const method of ["POST", "PUT", "DELETE", "HEAD"]) {
      const reply = await get(board.url, "/api/nights", { method });
      assert.equal(reply.status, 405, method);
    }
    assert.equal((await get(board.url, "/api/nights", { host: "evil.test" })).status, 403, "rebinding host refused");
    assert.equal((await get(board.url, "/api/nights", { host: "localhost" })).status, 200);
  } finally { await board.close(); place.close(); }
});

test("the stream sends the view, then again as soon as the ledger grows", async () => {
  const place = street();
  const ledger = night(place.runs, "2025-04-05");
  const board = await startDashboard({ runs: place.runs, port: 0 });
  const stream = await openStream(board.url, "/api/night/2025-04-05/stream");
  try {
    const first = await stream.next(() => true);
    assert.equal((first.counts as Record<string, number>).open, 0);
    ledger.append("window.open", { job: "shop/src/a.js", window: "w1" });
    const grown = await stream.next((view) => (view.counts as Record<string, number>).open === 1, 3000);
    assert.equal(grown.alive, true);
  } finally { stream.close(); await board.close(); place.close(); }
});

test("alive flips to false when the ledger goes quiet for 90 seconds, and the stream says so", async () => {
  const place = street();
  night(place.runs, "2025-04-05", 89_000);
  const board = await startDashboard({ runs: place.runs, port: 0 });
  const stream = await openStream(board.url, "/api/night/2025-04-05/stream");
  try {
    assert.equal((await stream.next(() => true)).alive, true);
    const dark = await stream.next((view) => view.alive === false, 4000);
    assert.equal(dark.ended, false, "a power cut, not the end of the night");
  } finally { stream.close(); await board.close(); place.close(); }
});

test("an ended night is not alive, and its report is served under the report's own policy", async () => {
  const place = street();
  const ledger = night(place.runs, "2025-04-05");
  ledger.append("shift.clocked_out", {});
  const board = await startDashboard({ runs: place.runs, port: 0 });
  try {
    assert.equal((await get(board.url, "/report/2025-04-05")).status, 404);
    writeFileSync(join(place.runs, "2025-04-05", "morning-report.html"), "<!doctype html><p>report</p>");
    const view = JSON.parse((await get(board.url, "/api/night/2025-04-05")).body) as Record<string, unknown>;
    assert.equal(view.ended, true);
    assert.equal(view.alive, false);
    assert.equal(view.hasReport, true);
    const report = await get(board.url, "/report/2025-04-05");
    assert.equal(report.status, 200);
    assert.match(report.body, /<p>report<\/p>/);
    assert.match(String(report.headers["content-security-policy"]), /default-src 'none'; style-src 'sha256-/);
  } finally { await board.close(); place.close(); }
});
