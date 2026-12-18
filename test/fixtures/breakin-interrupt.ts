import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CrewMemory } from "../../src/crew.ts";
import type { Config } from "../../src/config.ts";
import type { Kit } from "../../src/crew.ts";
import { Ledger } from "../../src/ledger.ts";
import { listMutants } from "../../src/mutants.ts";
import { breakIn } from "../../src/breakin.ts";
import { Worktree } from "../../src/worktree.ts";

const root = process.argv[2]!;
const marker = process.argv[3]!;
const mutantId = process.argv[4] ?? "";
const interruptAfterInspect = process.argv[5] === "inspect";
const repo = join(root, "repo");
const source = "export function clamp(value) { return value < 10 ? value : 0; }\n";
const room = { id: "shop", dir: ".", src: ["src"], tests: "test", test: { command: "node", args: ["--test"] }, timeoutMs: 10_000 };
const config = { repo, home: join(repo, ".catburglar"), runs: join(repo, "runs"), base: "main", rooms: [room], limits: { windowsPerFile: 25, locksPerNight: 40, locksmithMinutes: 1, gateMinutes: 1, patrolMinutes: 1 }, merge: "hold", tirion: { command: "tirion", args: [], env: {} } } as Config;
const tree = await Worktree.create(repo, join(root, "child-home"), "main");
const memory = await CrewMemory.open(join(root, "memory.sqlite"));
const selected = mutantId
  ? listMutants("src/other.js", source).find((item) => item.id === mutantId) ??
    listMutants("src/math.js", source).find((item) => item.id === mutantId)
  : undefined;
const mutant = selected ?? listMutants("src/math.js", source).find((item) => item.kind === "boundary")!;
const ledger = Ledger.open(join(config.runs, "night-1", "events.jsonl"));

const kit: Kit = {
  config,
  ledger,
  tree,
  ...(interruptAfterInspect ? {
    onCheckpoint: (checkpoint: { nextNodeIds: readonly string[] }) => {
      if (!checkpoint.nextNodeIds.includes("evidence")) return;
      writeFileSync(marker, "inspect finished");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
    },
  } : {}),
  locksmith: { order: async (request) => {
    if (!interruptAfterInspect) {
      writeFileSync(marker, "lock entered");
      // A real stuck Tirion holds the process open on its child. Without a handle Node exits with code 13 as
      // soon as the marker is written, and when that exit beats the test's kill, the test waits forever.
      return new Promise<never>(() => { setInterval(() => {}, 60_000); });
    }
    const promptLines = request.prompt.split(String.fromCharCode(10));
    const testLine = promptLines.find((line) => line.startsWith("Write at exactly: "));
    const fileLine = promptLines.find((line) => line.startsWith("File: "));
    const testFile = testLine?.slice("Write at exactly: ".length).replace(/\.$/, "")!;
    const file = fileLine?.slice("File: ".length).split(";")[0] ?? mutant.file;
    const contents = [
      "import assert from \"node:assert/strict\";",
      "import test from \"node:test\";",
      `import { clamp } from \"../${file}\";`,
      "test(\"resumed\", () => assert.equal(clamp(10), 0));",
    ].join(String.fromCharCode(10));
    writeFileSync(join(tree.path, testFile), contents);
    return { kind: "answer", verdict: "lock_fitted", note: "written", vortex: "off" };
  } },
  model: { name: "house rules (no model)" }, memory, night: "night-1",
  host: { ready: async () => undefined, push: async () => {}, openPullRequest: async () => ({ number: "1", url: "local" }), merge: async () => {} },
};
await breakIn(kit, { job: "job-1", room, mutant });
