import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import type { Mutant } from "./mutants.ts";
import { applyMutant } from "./mutants.ts";
import { runProgram } from "./proc.ts";
import type { Worktree } from "./worktree.ts";

export interface Room {
  id: string; dir: string; src: string[]; tests: string;
  test: { command: string; args: string[] }; timeoutMs: number;
}
export type Verdict = { passed: true } | { passed: false; reason: string };

function outputOf(result: { stdout: string; stderr: string }): string {
  return `${result.stdout}${result.stderr}`.slice(-1500);
}
function failedRun(label: string, result: { code: number | null; timedOut: boolean; stdout: string; stderr: string }): Verdict {
  let reason = `${label} failed`;
  if (result.timedOut) reason = `${label} timed out`;
  const output = outputOf(result);
  if (output) reason += `:\n${output}`;
  return { passed: false, reason };
}

function alarmHow(result: { code: number | null; timedOut: boolean }): "failed" | "timeout" | "quiet" {
  if (result.timedOut) return "timeout";
  if (result.code === 0) return "quiet";
  return "failed";
}

export async function soundAlarm(root: string, room: Room): Promise<{ rang: boolean; how: "failed" | "timeout" | "quiet"; output: string }> {
  const result = await runProgram(room.test.command, room.test.args, { cwd: join(root, room.dir), timeoutMs: room.timeoutMs });
  return { rang: result.timedOut || result.code !== 0, how: alarmHow(result), output: outputOf(result) };
}

function staticProblem(source: string, mutant: Mutant): string | undefined {
  if (!/\b(assert\s*\.|assert\s*\(|expect\s*\()/.test(source)) return "Test must contain at least one assertion.";
  if (/\.(?:skip|only|todo)\b|\b(?:skip|only|todo)\s*:/.test(source)) return "Test must not use .skip, .only, .todo, skip:, only:, or todo:.";
  if (/\bchild_process\b|\bfetch\s*\(|node:net/.test(source)) return "Test must not use child_process, fetch(, or node:net.";
  const readsSource = /\breadFile(?:Sync|\s*\()/.test(source) && source.includes(basename(mutant.file));
  if (readsSource) return "Test must not read the mutant source as text.";
  return undefined;
}

function assertionFailure(result: { stdout: string; stderr: string }): boolean {
  const output = `${result.stdout}\n${result.stderr}`;
  return /not ok \d+/.test(output);
}

export async function inspectLock(input: { tree: Worktree; room: Room; mutant: Mutant; testFile: string }): Promise<Verdict> {
  const testPath = resolve(input.tree.path, input.testFile);
  const changes = await input.tree.changes();
  const unauthorized = changes.filter((change) => change.path !== input.testFile || !["??", "A ", "AM"].includes(change.status));
  if (unauthorized.length) return { passed: false, reason: `Changed files it must not touch: ${unauthorized.map((item) => item.path).join(", ")}` };
  if (!existsSync(testPath)) return { passed: false, reason: `No test was written at ${input.testFile}` };
  const testSource = readFileSync(testPath, "utf8");
  const problem = staticProblem(testSource, input.mutant);
  if (problem) return { passed: false, reason: problem };
  const roomDir = resolve(input.tree.path, input.room.dir);
  const testArg = relative(roomDir, testPath);
  for (let pass = 0; pass < 3; pass++) {
    const result = await runProgram("node", ["--test-reporter=tap", "--test", testArg], { cwd: roomDir, timeoutMs: input.room.timeoutMs });
    if (result.timedOut || result.code !== 0) return failedRun(`Real-code test run ${pass + 1}`, result);
  }
  const sourcePath = join(input.tree.path, input.mutant.file);
  const original = readFileSync(sourcePath);
  try {
    writeFileSync(sourcePath, applyMutant(original.toString("utf8"), input.mutant));
    const result = await runProgram("node", ["--test-reporter=tap", "--test", testArg], { cwd: roomDir, timeoutMs: input.room.timeoutMs });
    if (result.timedOut) return failedRun("Mutant test run", result);
    if (result.code === 0 || !assertionFailure(result)) {
      return { passed: false, reason: `Test did not fail by an assertion or thrown error on the planted mutant.${outputOf(result) ? `\n${outputOf(result)}` : ""}` };
    }
  } finally {
    writeFileSync(sourcePath, original);
  }
  const suite = await runProgram(input.room.test.command, input.room.test.args, { cwd: roomDir, timeoutMs: input.room.timeoutMs });
  if (suite.timedOut || suite.code !== 0) return failedRun("Whole room suite", suite);
  return { passed: true };
}

