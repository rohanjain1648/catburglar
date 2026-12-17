import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { listMutants } from "../src/mutants.ts";
import { Worktree } from "../src/worktree.ts";
import { inspectLock, soundAlarm } from "../src/inspector.ts";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

function setup(): { repo: string; home: string } {
  const repo = mkdtempSync(join(tmpdir(), "catburglar-"));
  const home = mkdtempSync(join(tmpdir(), "catburglar-"));
  git(repo, "init");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "user.name", "Test");
  mkdirSync(join(repo, "room", "src"), { recursive: true });
  mkdirSync(join(repo, "room", "tests"), { recursive: true });
  writeFileSync(join(repo, "room", "src", "math.js"), "export function add(a, b) { return a + b; }\n");
  writeFileSync(join(repo, "room", "tests", "base.test.js"), "import assert from 'node:assert/strict'; import { add } from '../src/math.js'; import test from 'node:test'; test('base', () => assert.equal(add(1, 2), 3));\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "initial");
  return { repo, home };
}

function room(timeoutMs = 5000) {
  return { id: "room", dir: "room", src: ["src/math.js"], tests: "tests", test: { command: "node", args: ["--test"] }, timeoutMs };
}

const catchesMutation = "import assert from 'node:assert/strict'; import { add } from '../src/math.js'; import test from 'node:test'; test('addition', () => assert.equal(add(2, 3), 5));\n";

function mathMutant() {
  return listMutants("room/src/math.js", "export function add(a, b) { return a + b; }\n").find((item) => item.kind === "arithmetic")!;
}

test("inspects an added assertion that passes real code and fails the mutant", async () => {
  const { repo, home } = setup();
  const tree = await Worktree.create(repo, home, "HEAD");
  const mutant = mathMutant();
  const sourcePath = join(tree.path, "room/src/math.js");
  const sourceBefore = readFileSync(sourcePath);
  const testPath = join(tree.path, "room/tests/lock.test.js");
  writeFileSync(testPath, catchesMutation);
  try {
    assert.deepEqual(await inspectLock({ tree, room: room(), mutant, testFile: "room/tests/lock.test.js" }), { passed: true });
    assert.deepEqual(readFileSync(sourcePath), sourceBefore);
  } finally {
    await tree.remove();
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

async function rejectionCase(
  label: string,
  contents: string | undefined,
  expected: RegExp,
  configure?: (treePath: string, testPath: string) => void,
  timeoutMs = 5000,
  mutant = mathMutant(),
): Promise<void> {
  const { repo, home } = setup();
  const tree = await Worktree.create(repo, home, "HEAD");
  const relativeTest = "room/tests/lock.test.js";
  const testPath = join(tree.path, relativeTest);
  const sourcePath = join(tree.path, "room/src/math.js");
  const sourceBefore = readFileSync(sourcePath);
  if (contents !== undefined) writeFileSync(testPath, contents);
  configure?.(tree.path, testPath);
  try {
    const result = await inspectLock({ tree, room: room(timeoutMs), mutant, testFile: relativeTest });
    assert.equal(result.passed, false, label);
    if (!result.passed) assert.match(result.reason, expected, label);
    assert.deepEqual(readFileSync(sourcePath), sourceBefore, `${label}: source bytes changed`);
  } finally {
    await tree.remove();
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

test("rejects a change to another file", async () => {
  await rejectionCase("other changed file", catchesMutation, /Changed files it must not touch/, (root) => {
    writeFileSync(join(root, "extra.txt"), "no");
  });
});

test("rejects skipped tests", async () => {
  await rejectionCase("skip", "test.skip('skip', () => assert.equal(1, 1));", /must not use/);
});

test("rejects focused tests", async () => {
  await rejectionCase("only", "test.only('only', () => assert.equal(1, 1));", /must not use/);
});

test("rejects tests with no assertion", async () => {
  await rejectionCase("no assertion", "import test from 'node:test'; test('empty', () => {});", /at least one assertion/);
});

test("rejects reading the mutant source", async () => {
  await rejectionCase("source text", "import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs'; import test from 'node:test'; test('read', () => assert.ok(readFileSync('../src/math.js')));", /must not read/);
});

test("rejects child_process use", async () => {
  await rejectionCase("child_process", "import assert from 'node:assert/strict'; import 'node:child_process'; test('x', () => assert.ok(true));", /child_process/);
});

test("rejects a test failing against real code", async () => {
  await rejectionCase("real code failure", "import assert from 'node:assert/strict'; import { add } from '../src/math.js'; import test from 'node:test'; test('wrong', () => assert.equal(add(2, 3), 6));", /Real-code test run/);
});

test("rejects a test that passes on the mutant", async () => {
  await rejectionCase("mutant survives", "import assert from 'node:assert/strict'; import { add } from '../src/math.js'; import test from 'node:test'; test('weak', () => assert.notEqual(add(2, 3), 0));\n", /did not fail/);
});

test("rejects mutant timeout", async () => {
  const returnMutant = listMutants("room/src/math.js", "export function add(a, b) { return a + b; }\n").find((item) => item.kind === "return")!;
  const loopMutant = { ...returnMutant, replacement: "while (true) {}" };
  await rejectionCase("mutant timeout", catchesMutation, /^Mutant test run timed out:/, undefined, 4000, loopMutant);
});

test("rejects a passing lock that makes the full room suite fail", async () => {
  const generated = "import assert from 'node:assert/strict'; import test from 'node:test'; test('generated', () => assert.equal(1, 2));";
  const writesFailure = `import assert from 'node:assert/strict'; import { add } from '../src/math.js'; import { writeFileSync } from 'node:fs'; import test from 'node:test'; test('addition', () => { assert.equal(add(2, 3), 5); writeFileSync(new URL('./generated-failure.test.js', import.meta.url), ${JSON.stringify(generated)}); });`;
  await rejectionCase("whole suite failure", writesFailure, /Whole room suite/);
});

test("rejects a missing test and reports whole-suite alarm outcomes", async () => {
  const { repo, home } = setup();
  const tree = await Worktree.create(repo, home, "HEAD");
  try {
    assert.deepEqual(await inspectLock({ tree, room: room(), mutant: {} as never, testFile: "room/tests/missing.test.js" }), {
      passed: false,
      reason: "No test was written at room/tests/missing.test.js",
    });
    assert.equal((await soundAlarm(tree.path, room())).rang, false);
  } finally {
    await tree.remove();
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
