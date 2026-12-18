import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { workShift } from "../src/shift.ts";
import { readLedger } from "../src/ledger.ts";
import type { LedgerEvent } from "../src/ledger.ts";
import { listMutants } from "../src/mutants.ts";

function git(repo: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function initialize(repo: string, rooms: unknown[]): void {
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "catburglar.config.json"), JSON.stringify({
    base: "main", limits: { locksPerNight: 10, windowsPerFile: 1, patrolMinutes: 0.00002 }, rooms,
  }));
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Patrol test");
  git(repo, "config", "user.email", "patrol@example.invalid");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "base");
}
async function waitForEvent(repo: string, wanted: (event: LedgerEvent) => boolean): Promise<boolean> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const runs = join(repo, "runs");
    const nights = existsSync(runs) ? readdirSync(runs) : [];
    if (nights.some((night) => readLedger(join(runs, night, "events.jsonl")).some(wanted))) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}
const room = {
  id: "shop", dir: ".", src: ["src"], tests: "test",
  test: { command: "node", args: ["--test"] }, timeoutMs: 5000,
};
const nothingVisible = {
  order: async () => ({
    kind: "answer" as const, verdict: "no_visible_effect" as const, note: "none", vortex: "off" as const,
  }),
};
function temp(): string { return mkdtempSync(join(tmpdir(), "catburglar-")); }
function addOrigin(repo: string): string {
  const origin = temp();
  git(origin, "init", "--bare", "-b", "main");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "origin", "main");
  return origin;
}
// Someone else's push: a commit that reaches origin but not the crew's local branch.
function pushFromElsewhere(origin: string, files: Record<string, string>): { clone: string; commit: string } {
  const clone = temp();
  git(clone, "clone", origin, ".");
  git(clone, "config", "user.name", "Teammate");
  git(clone, "config", "user.email", "teammate@example.invalid");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(clone, path, ".."), { recursive: true });
    writeFileSync(join(clone, path), text);
  }
  git(clone, "add", ".");
  git(clone, "commit", "-m", "pushed from elsewhere");
  git(clone, "push", "origin", "main");
  return { clone, commit: git(clone, "rev-parse", "HEAD") };
}

test("patrol works on commits pushed to origin without moving the local branch", async () => {
  const repo = temp();
  initialize(repo, [room]);
  const origin = addOrigin(repo);
  const localMain = git(repo, "rev-parse", "main");
  const shift = workShift({ repo, hours: 0.05, patrolMinutes: 0.00002, locksmith: nothingVisible });
  let clone = "";
  try {
    assert.ok(await waitForEvent(repo, (event) => event.kind === "patrol.idle"), "shift did not enter patrol");
    const pushed = pushFromElsewhere(origin, {
      "src/changed.js": "export function changed(x) { return x < 4 ? x : 0; }\n",
    });
    clone = pushed.clone;
    // Casing reads the file from the crew's worktree, so this only happens if it was made from origin.
    const job = `shop/src/changed.js@${pushed.commit.slice(0, 8)}`;
    const cased = await waitForEvent(repo, (event) => event.kind === "job.cased" && event.data.job === job);
    assert.ok(cased, "patrol did not work on the commit pushed to origin");
    assert.equal(git(repo, "rev-parse", "main"), localMain);
  } finally {
    // Stop it the way the night parent does, so a failed check doesn't leave the shift running.
    process.emit("message", "stop", undefined);
    await shift;
    for (const folder of [repo, origin, clone]) if (folder) rmSync(folder, { recursive: true, force: true });
  }
});

test("a lock merged on origin is not planted again", async () => {
  const repo = temp();
  const source = "export function limit(x) { return x < 4; }\n";
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "a.js"), source);
  initialize(repo, [room]);
  const origin = addOrigin(repo);
  const boundary = listMutants("src/a.js", source).find((mutant) => mutant.kind === "boundary")!;
  const { clone } = pushFromElsewhere(origin, {
    [`test/a.${boundary.id}.test.js`]: 'import test from "node:test";\ntest("locked upstream", () => {});\n',
  });
  try {
    const view = await workShift({ repo, once: true, locksmith: nothingVisible });
    const job = view.jobs.find((item) => item.file === "src/a.js");
    assert.ok(job, "src/a.js was not cased");
    assert.equal(job.windows.some((window) => window.id === boundary.id), false);
  } finally {
    for (const folder of [repo, origin, clone]) rmSync(folder, { recursive: true, force: true });
  }
});

test("commit during patrol creates one commit-suffixed job for only changed files", async () => {
  const repo = mkdtempSync(join(tmpdir(), "catburglar-"));
  initialize(repo, [room]);
  const shift = workShift({
    repo, hours: 0.05, patrolMinutes: 0.00002,
    locksmith: { order: async () => ({ kind: "answer", verdict: "no_visible_effect", note: "none", vortex: "off" }) },
  });
  try {
    assert.ok(await waitForEvent(repo, (event) => event.kind === "patrol.idle"), "shift did not enter patrol");
    writeFileSync(join(repo, "src", "changed.js"), "export function changed(x) { return x < 4 ? x : 0; }\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "changed one source");
    const commit = git(repo, "rev-parse", "HEAD").slice(0, 8);
    // Stop the shift the way the night parent does once the patrol has cased the commit, rather than racing
    // a few-second deadline that a busy machine can miss.
    const job = `shop/src/changed.js@${commit}`;
    await waitForEvent(repo, (event) => event.kind === "job.cased" && event.data.job === job);
    process.emit("message", "stop", undefined);
    const view = await shift;
    assert.ok(view.jobs.some((job) => job.job === `shop/src/changed.js@${commit}`));
    assert.equal(view.jobs.some((job) => job.file === "src/a.js"), false);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("idle patrol records idle and creates no jobs", async () => {
  const repo = mkdtempSync(join(tmpdir(), "catburglar-"));
  initialize(repo, []);
  try {
    const view = await workShift({ repo, hours: 0.0015, patrolMinutes: 0.00002 });
    assert.ok(view.jobs.length === 0);
    assert.ok(view.lastEventAt);
    const { readLedger } = await import("../src/ledger.ts");
    const events = readLedger(join(repo, "runs", String(view.night), "events.jsonl"));
    assert.ok(events.some((event) => event.kind === "patrol.idle"));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
