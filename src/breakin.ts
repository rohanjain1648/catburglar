import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  defineWorkflow, inputStep, runAgent, toolStep, workflowEdge,
} from "@future-agi/omega-core";
import type { JsonValue } from "@future-agi/omega-core";
import { runDurable } from "./durable.ts";
import { burglar, contentText, safeJson, safeText, trouble } from "./crew.ts";
import type { Kit } from "./crew.ts";
import { inspectLock, soundAlarm } from "./inspector.ts";
import type { Room } from "./inspector.ts";
import { applyMutant } from "./mutants.ts";
import type { Mutant } from "./mutants.ts";
import type { WindowState } from "./night.ts";
import { branchExists, fileOnBranch } from "./worktree.ts";
import { durableOptions, makeWorkflowTool, unwrapInput, workflowPhaseStep } from "./steps.ts";
import type { WorkflowArgs } from "./steps.ts";

interface BreakInput {
  job: string;
  room: Room;
  mutant: Mutant;
  try?: number;
}
type Args = WorkflowArgs;

export async function breakIn(kit: Kit, input: BreakInput): Promise<WindowState> {
  const workflow = defineWorkflow({
    name: "break-in",
    steps: [
      inputStep("input"),
      workflowPhaseStep("plant", "breakin_plant", (args) => plant(kit, unwrapInput(args)), "{{input}}"),
      workflowPhaseStep(
        "dossier", "breakin_dossier", (args) => dossier(kit, unwrapInput(args)),
        "{{nodes.plant.content}}",
      ),
      workflowPhaseStep(
        "lock", "breakin_lock", (args) => lock(kit, unwrapInput(args)),
        "{{nodes.dossier.content}}",
      ),
      workflowPhaseStep(
        "inspect", "breakin_inspect", (args) => inspect(kit, unwrapInput(args)),
        "{{nodes.lock.content}}",
      ),
      workflowPhaseStep(
        "evidence", "breakin_evidence", (args) => evidence(kit, unwrapInput(args)),
        "{{nodes.inspect.content}}",
      ),
      toolStep("final", makeWorkflowTool("breakin_final", async (args) => ({ state: extractState(args) }))),
    ],
    edges: [
      workflowEdge("input", "plant"),
      workflowEdge("plant", "dossier", { condition: { path: "output.content.survived", equals: true } }),
      workflowEdge("plant", "final", { kind: "fallback" }),
      workflowEdge("dossier", "lock"),
      workflowEdge("lock", "inspect"),
      {
        ...workflowEdge("inspect", "lock"),
        loop: { until: { path: "output.content.done", equals: true }, maxPasses: 2 },
      } as never,
      workflowEdge("inspect", "evidence", { condition: { path: "output.content.done", equals: true } }),
      workflowEdge("evidence", "final"),
    ],
  });
  const retries = kit.ledger.events.filter((event) =>
    event.kind === "window.closed" && event.data.job === input.job &&
    event.data.window === input.mutant.id && event.data.state === "waiting").length;
  const attempt = retries + 1;
  const key = `${kit.night}/breakin/${input.job}/${input.mutant.id}${retries ? `#${attempt}` : ""}`;
  const result = await runDurable(
    key, workflow, { ...input, try: attempt } as unknown as JsonValue, durableOptions(kit),
  );
  const final = result as { content?: { state?: WindowState } };
  return final.content?.state ?? "escaped";
}


function context(args: Args): BreakInput & { try: number } {
  return {
    job: String(args.job), room: args.room as Room, mutant: args.mutant as Mutant,
    try: Number(args.try ?? 1),
  };
}

async function plant(kit: Kit, args: Args): Promise<Args> {
  const input = context(args);
  const prior = kit.ledger.events.find((event) =>
    event.kind === "window.closed" && event.data.job === input.job &&
    event.data.window === input.mutant.id &&
    (event.data.state !== "waiting" || event.data.try === input.try));
  if (prior) return { ...input, survived: false, state: prior.data.state };
  await prepareTree(kit, input.job);
  const sourceFile = join(kit.tree.path, input.mutant.file);
  const source = readFileSync(sourceFile, "utf8");
  let alarm;
  try {
    writeFileSync(sourceFile, applyMutant(source, input.mutant));
    alarm = await soundAlarm(kit.tree.path, input.room);
  } finally {
    writeFileSync(sourceFile, source);
  }
  if (alarm.rang) {
    appendClosed(kit, input.job, input.mutant.id, input.try, "caught", alarm.how);
    return { ...input, survived: false, state: "caught" };
  }
  const open = kit.ledger.events.some((event) =>
    event.kind === "window.open" && matches(event, input.job, input.mutant.id) &&
    event.data.try === input.try);
  if (!open) {
    kit.ledger.append("window.open", {
      job: input.job, window: input.mutant.id, try: input.try,
    });
  }
  const memories = await kit.memory.recall(`${input.mutant.kind} ${input.mutant.functionName} ${input.mutant.file}`, 1);
  if (!memories.length) {
    const text = `${input.mutant.kind} bug in ${input.mutant.functionName} at ${input.mutant.file}`;
    await kit.memory.remember(text, [input.mutant.kind, input.mutant.functionName, input.mutant.file]);
  }
  return { ...input, survived: true };
}

async function dossier(kit: Kit, args: Args): Promise<Args> {
  const input = context(args);
  const fallback = {
    story: safeText(
      `${input.mutant.label} in ${input.mutant.functionName}: ${input.mutant.before} changed to ${input.mutant.after}.`,
    ),
    check: "Assert the expected behaviour for this function.",
  };
  let result = fallback;
  if (kit.model.provider) {
    try {
      const source = readFileSync(join(kit.tree.path, input.mutant.file), "utf8");
      const prompt = JSON.stringify({
        brief: "dossier", file: input.mutant.file, function: input.mutant.functionName,
        before: input.mutant.before, after: input.mutant.after,
        surrounding: surroundingLines(source, input.mutant.line), source,
      });
      const response = await runAgent(burglar(kit.model, kit.memory), prompt, { providers: [kit.model.provider] });
      const answer = safeJson(contentText(response.content));
      if (!isDossier(answer)) throw new Error("Burglar returned no valid dossier JSON.");
      result = { story: safeText(answer.story) || fallback.story, check: safeText(answer.check) || fallback.check };
    } catch (error) {
      kit.ledger.append("trouble", { what: trouble(error) });
    }
  }
  const recorded = kit.ledger.events.some((event) =>
    event.kind === "window.dossier" && matches(event, input.job, input.mutant.id) &&
    event.data.try === input.try);
  if (!recorded) {
    kit.ledger.append("window.dossier", {
      job: input.job, window: input.mutant.id, try: input.try,
      story: result.story, check: result.check,
    });
  }
  return { ...input, ...result };
}

async function lock(kit: Kit, args: Args): Promise<Args> {
  const input = context(args);
  const attempt = rejectionCount(kit, input.job, input.mutant.id, input.try);
  const testFile = testPath(input.room, input.mutant);
  await prepareTree(kit, input.job);
  const reply = await kit.locksmith.order({
    prompt: lockPrompt(kit, input, args, testFile, attempt),
    cwd: kit.tree.path,
    timeoutMs: kit.config.limits.locksmithMinutes * 60_000,
    label: `lock ${input.mutant.id}`,
  });
  const fitted = reply.kind === "answer" && reply.verdict === "lock_fitted";
  const testPathOnTree = join(kit.tree.path, testFile);
  const testText = fitted && existsSync(testPathOnTree)
    ? readFileSync(testPathOnTree, "utf8")
    : undefined;
  return {
    ...input, story: String(args.story), check: String(args.check), testFile,
    attempt, reply, ...(testText === undefined ? {} : { testText }),
  };
}

async function inspect(kit: Kit, raw: Args): Promise<Args> {
  const args = raw;
  const input = context(args);
  const reply = args.reply as { kind: string; verdict?: string; note?: string; reason?: string };
  if (reply.kind === "unavailable") return closedOutcome(args, "waiting", reply.reason ?? "Locksmith unavailable.");
  if (reply.kind !== "answer") return closedOutcome(args, "escaped", reply.reason ?? "Locksmith failed.");
  if (reply.verdict === "no_visible_effect") {
    return closedOutcome(args, "unprovable", reply.note ?? "No visible effect.");
  }
  if (reply.verdict === "original_looks_wrong") {
    return closedOutcome(args, "suspicious", reply.note ?? "Original looks wrong.");
  }
  await prepareTree(kit, input.job);
  restoreTest(kit, args);
  const verdict = await inspectLock({
    tree: kit.tree, room: input.room, mutant: input.mutant, testFile: String(args.testFile),
  });
  if (verdict.passed) return { ...args, done: true, state: "locked" };
  const attempt = Number(args.attempt);
  const rejected = kit.ledger.events.some((event) =>
    event.kind === "lock.rejected" && matches(event, input.job, input.mutant.id) &&
    event.data.try === input.try && event.data.attempt === attempt);
  if (!rejected) {
    kit.ledger.append("lock.rejected", {
      job: input.job, window: input.mutant.id, try: input.try,
      attempt, reason: verdict.reason,
    });
  }
  return { ...args, done: attempt + 1 >= 2, state: attempt + 1 >= 2 ? "escaped" : "open", note: verdict.reason };
}

async function evidence(kit: Kit, raw: Args): Promise<{ state: WindowState }> {
  const args = raw;
  const input = context(args);
  const state = String(args.state) as WindowState;
  const note = typeof args.note === "string" ? args.note : undefined;
  let testFile: string | undefined;
  if (state === "locked") {
    testFile = String(args.testFile);
    await prepareTree(kit, input.job);
    restoreTest(kit, args);
    const branch = branchFor(kit, input.job);
    if (!await fileOnBranch(kit.config.repo, branch, testFile)) {
      const message = `Test catches ${input.mutant.kind} bug in ${input.mutant.functionName}`;
      await kit.tree.commitFile(testFile, message, branch);
    }
  }
  appendClosed(kit, input.job, input.mutant.id, input.try, state, note, testFile);
  return { state };
}

function lockPrompt(
  kit: Kit,
  input: BreakInput,
  args: Args,
  testFile: string,
  attempt: number,
): string {
  const examples = readTestExample(kit, input.room);
  const prior = kit.ledger.events.filter((event) =>
    event.kind === "lock.rejected" && matches(event, input.job, input.mutant.id) &&
    event.data.try === input.try);
  const rejection = prior.at(-1)?.data.reason ?? "None.";
  return [
    "Write one test for the bug described below. The source in front of you is the correct, unchanged version.",
    "Do not run the test; the Inspector runs it and will return any failure.",
    `What this is: Cat Burglar plants one mutation and asks for a test that catches it. Attempt ${attempt + 1} of 2.`,
    `File: ${input.mutant.file}; function: ${input.mutant.functionName};`,
    `Before: ${input.mutant.before}; after: ${input.mutant.after}.`,
    `Dossier story: ${String(args.story)}; behaviour to pin down: ${String(args.check)}.`,
    `Write at exactly: ${testFile}.`,
    `Existing test style example:\n${examples}`,
    "Inspector rules: include an assertion; no skip, only or todo; do not read source text; no child_process,",
    "fetch or node:net. Only add the assigned test. It must pass three times on real code, fail by assertion",
    "on the mutant, and leave the suite green.",
    `Rejection from previous attempt: ${rejection}`,
    "Answer no_visible_effect only when the change cannot affect behaviour.",
    "Answer original_looks_wrong only if the unchanged source appears incorrect.",
    "Otherwise write the test and answer lock_fitted.",
  ].join("\n");
}

function isDossier(value: unknown): value is { story: string; check: string } {
  return Boolean(value && typeof value === "object" && "story" in value &&
    typeof value.story === "string" && value.story.trim() && "check" in value &&
    typeof value.check === "string" && value.check.trim());
}

export function surroundingLines(source: string, line: number): string {
  return source.split(/\r?\n/).slice(Math.max(0, line - 3), line + 2).join("\n");
}

function closedOutcome(args: Args, state: WindowState, note: string): Args {
  return { ...args, done: true, state, note };
}

function readTestExample(kit: Kit, room: Room): string {
  const folder = join(kit.tree.path, room.dir, room.tests);
  if (!existsSync(folder)) return "No existing test is available.";
  const file = readdirSync(folder).find((name) => name.endsWith(".test.ts") || name.endsWith(".test.js"));
  return file ? readFileSync(join(folder, file), "utf8").slice(0, 2000) : "No existing test is available.";
}

function testPath(room: Room, mutant: Mutant): string {
  const extension = extname(mutant.file) === ".ts" ? "ts" : "js";
  const prefix = room.dir === "." ? "" : `${room.dir}/`;
  const name = `${basename(mutant.file, extname(mutant.file))}.${mutant.id}.test.${extension}`;
  return `${prefix}${room.tests}/${name}`.replaceAll("\\", "/");
}

function rejectionCount(kit: Kit, job: string, id: string, tryNumber: number): number {
  return kit.ledger.events.filter((event) =>
    event.kind === "lock.rejected" && matches(event, job, id) && event.data.try === tryNumber).length;
}

function appendClosed(
  kit: Kit,
  job: string,
  window: string,
  tryNumber: number,
  state: WindowState,
  note?: string,
  testFile?: string,
): void {
  const closed = kit.ledger.events.some((event) =>
    event.kind === "window.closed" && matches(event, job, window) && event.data.try === tryNumber);
  if (closed) return;
  kit.ledger.append("window.closed", {
    job, window, try: tryNumber, state,
    ...(note ? { note } : {}), ...(testFile ? { testFile } : {}),
  });
}

async function prepareTree(kit: Kit, job: string): Promise<void> {
  const branch = branchFor(kit, job);
  const ref = await branchExists(kit.config.repo, branch) ? branch : kit.config.base;
  await kit.tree.checkout(ref);
  await kit.tree.reset();
}

function restoreTest(kit: Kit, args: Args): void {
  const testFile = String(args.testFile);
  const testText = args.testText;
  if (!existsSync(join(kit.tree.path, testFile)) && typeof testText === "string") {
    writeFileSync(join(kit.tree.path, testFile), testText);
  }
}

function matches(event: { data: Record<string, unknown> }, job: string, window: string): boolean {
  return event.data.job === job && event.data.window === window;
}

function branchFor(kit: Kit, job: string): string { return `nightshift/${kit.night}/${job}`; }

function extractState(args: Args): WindowState {
  const content = args.content as { state?: WindowState } | undefined;
  return content?.state ?? (args.state as WindowState | undefined) ?? "escaped";
}

