import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  defineWorkflow, inputStep, outputStep, runAgent, workflowEdge,
} from "@future-agi/omega-core";
import type { JsonValue } from "@future-agi/omega-core";
import { runDurable } from "./durable.ts";
import {
  burglar, contentText, fallbackIds, houseRules, safeJson, safeText, trouble, validWindowIds,
} from "./crew.ts";
import type { Kit } from "./crew.ts";
import { listMutants } from "./mutants.ts";
import type { Mutant } from "./mutants.ts";
import type { PlannedWindow } from "./night.ts";
import { runProgram } from "./proc.ts";
import { durableOptions, unwrapInput, workflowPhaseStep } from "./steps.ts";
import type { WorkflowArgs } from "./steps.ts";

interface CaseInput {
  job: string;
  room: Kit["config"]["rooms"][number];
  file: string;
}
type Input = WorkflowArgs;

export async function caseJob(kit: Kit, input: CaseInput): Promise<PlannedWindow[]> {
  const workflow = defineWorkflow({
    name: "casing",
    steps: [
      inputStep("input"),
      workflowPhaseStep("intel", "casing_intel", (args) => casingIntel(kit, unwrapInput(args)), "{{input}}"),
      workflowPhaseStep(
        "catalogue", "casing_catalogue", (args) => catalogue(kit, unwrapInput(args)),
        "{{nodes.intel.content}}",
      ),
      workflowPhaseStep(
        "choose", "casing_choose", (args) => choose(kit, unwrapInput(args)),
        "{{nodes.catalogue.content}}",
      ),
      workflowPhaseStep("plan", "casing_plan", (args) => plan(kit, unwrapInput(args)), "{{nodes.choose.content}}"),
      outputStep("final", { inputFrom: "nodes.plan.content.windows" }),
    ],
    edges: [
      workflowEdge("input", "intel"),
      workflowEdge("intel", "catalogue"),
      workflowEdge("catalogue", "choose"),
      workflowEdge("choose", "plan"),
      workflowEdge("plan", "final"),
    ],
  });
  const result = await runDurable(
    `${kit.night}/casing/${input.job}`, workflow, input as unknown as JsonValue, durableOptions(kit),
  );
  return result as unknown as PlannedWindow[];
}


function sourceInput(input: Input): CaseInput {
  return { job: String(input.job), room: input.room as CaseInput["room"], file: String(input.file) };
}

async function casingIntel(kit: Kit, raw: Input): Promise<Input> {
  const input = sourceInput(raw);
  if (!kit.sonar) return { ...input, intel: [], why: "No SonarQube configured; selected by house rules." };
  try {
    const intel = await kit.sonar.intel();
    return { ...input, intel: [...intel.entries()], why: "Selected using SonarQube intel." };
  } catch (error) {
    kit.ledger.append("trouble", { what: trouble(error) });
    return { ...input, intel: [], why: "SonarQube intel failed; selected by house rules." };
  }
}

async function catalogue(kit: Kit, raw: Input): Promise<Input> {
  const input = sourceInput(raw);
  const source = readFileSync(join(kit.tree.path, input.file), "utf8");
  const mutants = listMutants(input.file, source);
  const previousIds = await testIdsOnBase(kit, input.room);
  const candidates = mutants.filter((mutant) => !previousIds.has(mutant.id));
  return { ...input, intel: raw.intel ?? [], why: String(raw.why), candidates };
}

async function testIdsOnBase(kit: Kit, room: CaseInput["room"]): Promise<Set<string>> {
  const folder = join(room.dir, room.tests).replaceAll("\\", "/");
  const result = await runProgram(
    "git", ["ls-tree", "-r", "--name-only", kit.config.base, "--", folder], { cwd: kit.config.repo },
  );
  if (result.code !== 0) return new Set();
  const matches = [...result.stdout.matchAll(/\.([a-f0-9]{10})\.test\./g)];
  return new Set(matches.map((match) => match[1]!));
}

async function choose(kit: Kit, raw: Input): Promise<Input> {
  const input = sourceInput(raw);
  const candidates = raw.candidates as Mutant[];
  const count = kit.config.limits.windowsPerFile;
  const fallback = houseRules(candidates, count);
  const memories = await kit.memory.recall(`${input.file} ${input.room.id}`, 10);
  if (!kit.model.provider) return { ...raw, why: String(raw.why), windows: fallback.map(planned), trouble: "" };
  try {
    const prompt = JSON.stringify({
      brief: "choose", intel: raw.intel, memories,
      catalogue: candidates.map(mutantBrief), count,
    });
    const response = await runAgent(burglar(kit.model, kit.memory), prompt, { providers: [kit.model.provider] });
    const answer = safeJson(contentText(response.content));
    if (!isChooseAnswer(answer)) throw new Error("Burglar returned no valid choose JSON.");
    const ids = fallbackIds(candidates, validWindowIds(answer, candidates), count);
    const byId = new Map(candidates.map((item) => [item.id, item]));
    const windows = ids.map((id) => byId.get(id)).filter((item): item is Mutant => item !== undefined).map(planned);
    const why = safeText(answer && typeof answer === "object" && "why" in answer ? answer.why : raw.why);
    return { ...raw, windows, why: why || String(raw.why), trouble: "" };
  } catch (error) {
    kit.ledger.append("trouble", { what: trouble(error) });
    return { ...raw, windows: fallback.map(planned), why: String(raw.why), trouble: trouble(error) };
  }
}

async function plan(kit: Kit, raw: Input): Promise<{ windows: PlannedWindow[] }> {
  const input = sourceInput(raw);
  const windows = raw.windows as PlannedWindow[];
  const existing = kit.ledger.events.find((event) => event.kind === "job.cased" && event.data.job === input.job);
  if (existing) return { windows: existing.data.windows as PlannedWindow[] };
  kit.ledger.append("job.cased", {
    job: input.job, room: input.room.id, file: input.file, why: String(raw.why), windows,
  });
  return { windows };
}

function isChooseAnswer(value: unknown): value is { why: string; windows: unknown[] } {
  return Boolean(value && typeof value === "object" && "why" in value &&
    typeof value.why === "string" && "windows" in value && Array.isArray(value.windows));
}

function planned(mutant: Mutant): PlannedWindow {
  return { id: mutant.id, line: mutant.line, label: mutant.label, before: mutant.before, after: mutant.after };
}

function mutantBrief(mutant: Mutant) {
  return {
    id: mutant.id, line: mutant.line, function: mutant.functionName,
    label: mutant.label, before: mutant.before, after: mutant.after,
  };
}

export { validWindowIds, fallbackIds, safeText };
