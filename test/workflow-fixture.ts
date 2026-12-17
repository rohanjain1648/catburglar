import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/config.ts";
import { CrewMemory } from "../src/crew.ts";
import type { Kit } from "../src/crew.ts";
import { Ledger } from "../src/ledger.ts";
import { listMutants } from "../src/mutants.ts";
import type { Mutant } from "../src/mutants.ts";
import { Worktree, headOf, fileOnBranch } from "../src/worktree.ts";

export const source = "export function clamp(value) { return value < 10 ? value : 0; }\n";
export const missedTest = `import assert from "node:assert/strict";\nimport test from "node:test";\nimport { clamp } from "../src/math.js";\ntest("clamp above boundary", () => assert.equal(clamp(11), 0));\n`;
export const catchingTest = `${missedTest}test("clamp at boundary", () => assert.equal(clamp(10), 0));\n`;

export interface Fixture {
  root: string;
  repo: string;
  kit: Kit;
  mutant: Mutant;
  otherMutant: Mutant;
  calls: string[];
  hostCalls: string[];
  cleanup(): Promise<void>;
}

export async function fixture(options: { catches?: boolean; lockReplies?: Array<"fit" | "reject" | "unavailable" | "no_visible_effect" | "original_looks_wrong"> } = {}): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(repo, "test"), { recursive: true });
  writeFileSync(join(repo, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(repo, "src", "math.js"), source);
  writeFileSync(join(repo, "src", "other.js"), source);
  writeFileSync(join(repo, "test", "math.test.js"), options.catches ? catchingTest : missedTest);
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "base");
  const tree = await Worktree.create(repo, join(root, "home"), "main");
  const room = { id: "shop", dir: ".", src: ["src"], tests: "test", test: { command: "node", args: ["--test"] }, timeoutMs: 10_000 };
  const config = { repo, home: join(repo, ".catburglar"), runs: join(repo, "runs"), base: "main", rooms: [room], limits: { windowsPerFile: 25, locksPerNight: 40, locksmithMinutes: 1, gateMinutes: 1, patrolMinutes: 1 }, merge: "hold", tirion: { command: "tirion", args: [], env: {} } } as Config;
  const ledger = Ledger.open(join(config.runs, "night-1", "events.jsonl"));
  const memory = await CrewMemory.open(join(root, "memory.sqlite"));
  const calls: string[] = [];
  let order = 0;
  const replies = options.lockReplies ?? ["fit"];
  const hostCalls: string[] = [];
  const kit: Kit = {
    config, ledger, tree, memory, night: "night-1", model: { name: "house rules (no model)" },
    locksmith: { order: async (request) => {
      const reply = replies[Math.min(order, replies.length - 1)] ?? "unavailable";
      order++;
      calls.push("lock");
      const testPath = request.prompt.match(/Write at exactly: ([^\r\n]+)/)?.[1]?.trim().replace(/\.$/, "");
      if (reply === "fit" || reply === "reject") {
        const path = testPath ?? "test/math.lock.test.js";
        const file = request.prompt.match(/^File: ([^;]+);/m)?.[1] ?? "src/math.js";
        const modulePath = `../${file}`;
        const assertion = reply === "fit" ? "assert.equal(clamp(10), 0)" : "assert.equal(clamp(10), 99)";
        writeFileSync(join(tree.path, path), `import assert from "node:assert/strict";\nimport test from "node:test";\nimport { clamp } from "${modulePath}";\ntest("lock", () => ${assertion});\n`);
      }
      if (reply === "unavailable") return { kind: "unavailable", reason: "Tirion unavailable" };
      if (reply === "no_visible_effect" || reply === "original_looks_wrong") return { kind: "answer", verdict: reply, note: reply, vortex: "off" };
      return { kind: "answer", verdict: "lock_fitted", note: "test", vortex: "off" };
    } },
    host: {
      ready: async () => undefined,
      push: async (branch) => { hostCalls.push(`push:${branch}`); },
      openPullRequest: async (branch) => { hostCalls.push(`pr:${branch}`); return { number: "12", url: "http://localhost/pr/12" }; },
      merge: async (number, commit) => { hostCalls.push(`merge:${number}:${commit}`); },
    },
  };
  const mutant = listMutants("src/math.js", source).find((item) => item.kind === "boundary")!;
  const otherMutant = listMutants("src/other.js", source).find((item) => item.kind === "boundary")!;
  return {
    root, repo, kit, mutant, otherMutant, calls, hostCalls,
    cleanup: async () => { await kit.tree.remove(); await memory.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

export async function hasBranchFile(repo: string, branch: string, path: string): Promise<boolean> {
  return fileOnBranch(repo, branch, path);
}

export async function currentHead(repo: string, branch: string): Promise<string> {
  return headOf(repo, branch);
}

export async function removeFixture(item: Fixture): Promise<void> { await item.cleanup(); }
