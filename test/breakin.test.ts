import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import test from "node:test";
import { breakIn, surroundingLines } from "../src/breakin.ts";
import { fixture } from "./workflow-fixture.ts";
import { Ledger } from "../src/ledger.ts";

// A child has to load @future-agi/omega-core before it does anything, which takes seconds on its own
// and several times longer while the whole suite runs at once. The wait ends as soon as the child is ready.
const CHILD_READY_MS = 120_000;

test("caught mutations close without opening", async () => {
  const data = await fixture({ catches: true });
  try {
    assert.equal(await breakIn(data.kit, { job: "job-1", room: data.kit.config.rooms[0]!, mutant: data.mutant }), "caught");
    assert.equal(data.kit.ledger.events.filter((event) => event.kind === "window.open").length, 0);
  } finally { await data.cleanup(); }
});

test("a lock is inspected, committed to its job branch, and replays its saved result", async () => {
  const data = await fixture();
  try {
    const input = { job: "job-1", room: data.kit.config.rooms[0]!, mutant: data.mutant };
    assert.equal(await breakIn(data.kit, input), "locked");
    assert.equal(await breakIn(data.kit, input), "locked");
    const closed = data.kit.ledger.events.filter((event) => event.kind === "window.closed");
    assert.equal(closed.length, 1);
    assert.equal(data.kit.ledger.events.filter((event) => event.kind === "window.open").length, 1);
    assert.equal(data.calls.length, 1);
    const testFile = String(closed[0]!.data.testFile);
    assert.equal(await data.kit.tree.changes().then((changes) => changes.length), 0);
    assert.equal(await (await import("../src/worktree.ts")).fileOnBranch(data.repo, "nightshift/night-1/job-1", testFile), true);
  } finally { await data.cleanup(); }
});

test("one rejected lock can be retried; two rejections escape", async () => {
  const retry = await fixture({ lockReplies: ["reject", "fit"] });
  try {
    assert.equal(await breakIn(retry.kit, { job: "job-1", room: retry.kit.config.rooms[0]!, mutant: retry.mutant }), "locked");
    assert.equal(retry.kit.ledger.events.filter((event) => event.kind === "lock.rejected").length, 1);
    assert.equal(retry.calls.length, 2);
  } finally { await retry.cleanup(); }
  const failed = await fixture({ lockReplies: ["reject", "reject"] });
  try {
    assert.equal(await breakIn(failed.kit, { job: "job-1", room: failed.kit.config.rooms[0]!, mutant: failed.mutant }), "escaped");
    assert.equal(failed.kit.ledger.events.filter((event) => event.kind === "lock.rejected").length, 2);
  } finally { await failed.cleanup(); }
});

test("a fresh worktree resumes a second window without losing the first branch lock", async () => {
  const data = await fixture();
  const marker = join(data.root, "lock-entered.txt");
  const script = fileURLToPath(new URL("./fixtures/breakin-interrupt.ts", import.meta.url));
  const branch = "nightshift/night-1/job-1";
  const originalTree = data.kit.tree;
  try {
    const room = data.kit.config.rooms[0]!;
    assert.equal(await breakIn(data.kit, { job: "job-1", room, mutant: data.mutant }), "locked");
    const child = spawn(process.execPath, [
      "--experimental-strip-types", script, data.root, marker, data.otherMutant.id,
    ], { stdio: "ignore" });
    const deadline = Date.now() + CHILD_READY_MS;
    while (!existsSync(marker) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(existsSync(marker), true, "child did not enter the second lock step");
    child.kill("SIGKILL");
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => resolve());
    });
    data.kit.ledger = Ledger.open(join(data.kit.config.runs, "night-1", "events.jsonl"));
    data.kit.tree = await (await import("../src/worktree.ts")).Worktree.create(
      data.repo, join(data.root, "fresh-home"), "main",
    );
    data.kit.locksmith = { order: async (request) => {
      const testLine = request.prompt.split(String.fromCharCode(10)).find((line) => line.startsWith("Write at exactly: "));
      const testFile = testLine?.slice("Write at exactly: ".length).replace(/\.$/, "")!;
      const contents = [
        "import assert from \"node:assert/strict\";",
        "import test from \"node:test\";",
        "import { clamp } from \"../src/other.js\";",
        "test(\"second lock\", () => assert.equal(clamp(10), 0));",
      ].join(String.fromCharCode(10));
      writeFileSync(join(data.kit.tree.path, testFile), contents);
      return { kind: "answer", verdict: "lock_fitted", note: "recovered", vortex: "off" };
    } };
    assert.equal(await breakIn(data.kit, { job: "job-1", room, mutant: data.otherMutant }), "locked");
    const closed = data.kit.ledger.events.filter((event) => event.kind === "window.closed");
    assert.equal(closed.length, 2);
    assert.equal(await (await import("../src/worktree.ts")).fileOnBranch(
      data.repo, branch, String(closed[0]!.data.testFile),
    ), true);
    assert.equal(await (await import("../src/worktree.ts")).fileOnBranch(
      data.repo, branch, String(closed[1]!.data.testFile),
    ), true);
  } finally {
    await originalTree.remove();
    await data.cleanup();
  }
});

test("a crash after inspect restores checkpointed test text before evidence", async () => {
  const data = await fixture();
  const marker = join(data.root, "inspect-finished.txt");
  const script = fileURLToPath(new URL("./fixtures/breakin-interrupt.ts", import.meta.url));
  const originalTree = data.kit.tree;
  try {
    const room = data.kit.config.rooms[0]!;
    const child = spawn(process.execPath, [
      "--experimental-strip-types", script, data.root, marker, data.mutant.id, "inspect",
    ], { stdio: "ignore" });
    const deadline = Date.now() + CHILD_READY_MS;
    while (!existsSync(marker) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(existsSync(marker), true, "child did not finish inspect");
    child.kill("SIGKILL");
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => resolve());
    });
    data.kit.ledger = Ledger.open(join(data.kit.config.runs, "night-1", "events.jsonl"));
    data.kit.tree = await (await import("../src/worktree.ts")).Worktree.create(
      data.repo, join(data.root, "fresh-home"), "main",
    );
    assert.equal(await breakIn(data.kit, { job: "job-1", room, mutant: data.mutant }), "locked");
    assert.equal(data.kit.ledger.events.filter((event) => event.kind === "lock.rejected").length, 0);
    assert.equal(data.kit.ledger.events.some((event) => event.kind === "workflow.resumed" && event.data.step === "evidence"), true, JSON.stringify(data.kit.ledger.events.filter((event) => event.kind === "workflow.resumed")));
    const closed = data.kit.ledger.events.find((event) => event.kind === "window.closed");
    assert.equal(await (await import("../src/worktree.ts")).fileOnBranch(
      data.repo, "nightshift/night-1/job-1", String(closed?.data.testFile),
    ), true, JSON.stringify(closed?.data));
  } finally {
    await originalTree.remove();
    await data.cleanup();
  }
});

test("waiting windows can retry on a later try", async () => {
  const data = await fixture({ lockReplies: ["unavailable", "fit"] });
  try {
    const room = data.kit.config.rooms[0]!;
    data.kit.ledger.append("job.cased", {
      job: "job-1", room: room.id, file: data.mutant.file, why: "test",
      windows: [{ id: data.mutant.id, line: data.mutant.line, label: data.mutant.label,
        before: data.mutant.before, after: data.mutant.after }],
    });
    const input = { job: "job-1", room, mutant: data.mutant };
    assert.equal(await breakIn(data.kit, input), "waiting");
    assert.equal(await breakIn(data.kit, input), "locked");
    const closed = data.kit.ledger.events.filter((event) => event.kind === "window.closed");
    assert.deepEqual(closed.map((event) => [event.data.try, event.data.state]), [[1, "waiting"], [2, "locked"]]);
    assert.equal(data.kit.ledger.events.some((event) => event.kind === "workflow.step" &&
      String(event.data.key).endsWith("#2")), true);
    assert.equal((await import("../src/night.ts")).foldNight(data.kit.ledger.events).jobs[0]?.windows[0]?.state, "locked");
  } finally {
    await data.cleanup();
  }
});

test("surroundingLines returns only lines around the requested line", () => {
  const source = ["zero", "one", "two", "three", "four", "five", "six"].join(String.fromCharCode(10));
  const expected = ["one", "two", "three", "four", "five"].join(String.fromCharCode(10));
  assert.equal(surroundingLines(source, 4), expected);
});

test("a SIGKILL during lock resumes at lock without planting again", async () => {
  const data = await fixture();
  const marker = join(data.root, "lock-entered.txt");
  const script = fileURLToPath(new URL("./fixtures/breakin-interrupt.ts", import.meta.url));
  const child = spawn(process.execPath, ["--experimental-strip-types", script, data.root, marker], { stdio: "ignore" });
  try {
    const deadline = Date.now() + CHILD_READY_MS;
    while (!existsSync(marker) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(existsSync(marker), true, "child did not enter the lock step");
    child.kill("SIGKILL");
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => resolve());
    });
    data.kit.ledger = Ledger.open(join(data.kit.config.runs, "night-1", "events.jsonl"));
    data.kit.locksmith = { order: async (request) => {
      const pathLine = request.prompt.split("\n").find((line) => line.startsWith("Write at exactly: "));
      const testFile = pathLine?.slice("Write at exactly: ".length).replace(/\.$/, "") ?? "test/recovered.test.js";
      const contents = `import assert from "node:assert/strict";\nimport test from "node:test";\nimport { clamp } from "../src/math.js";\ntest("recovered", () => assert.equal(clamp(10), 0));\n`;
      writeFileSync(join(data.kit.tree.path, testFile), contents);
      return { kind: "answer", verdict: "lock_fitted", note: "recovered", vortex: "off" };
    } };
    assert.equal(await breakIn(data.kit, { job: "job-1", room: data.kit.config.rooms[0]!, mutant: data.mutant }), "locked");
    assert.equal(data.kit.ledger.events.filter((event) => event.kind === "window.open").length, 1);
    assert.equal(data.kit.ledger.events.some((event) => event.kind === "workflow.resumed" && event.data.step === "lock"), true);
    assert.deepEqual(data.kit.ledger.events.filter((event) => event.kind === "window.closed").map((event) => event.data.state), ["locked"]);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    await data.cleanup();
  }
});

test("non-locksmith outcomes close with their distinct state", async (t) => {
  for (const [reply, expected] of [["no_visible_effect", "unprovable"], ["original_looks_wrong", "suspicious"], ["unavailable", "waiting"]] as const) {
    await t.test(reply, async () => {
      const data = await fixture({ lockReplies: [reply] });
      try {
        assert.equal(await breakIn(data.kit, { job: "job-1", room: data.kit.config.rooms[0]!, mutant: data.mutant }), expected);
      } finally { await data.cleanup(); }
    });
  }
});
