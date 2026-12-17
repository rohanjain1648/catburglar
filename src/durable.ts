import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry } from "@future-agi/omega-core";
import type {
  AgentWorkflowCheckpoint,
  AgentWorkflowRunOutput,
  AgentWorkflowStreamEvent,
  ContentPart,
} from "@future-agi/omega-core";
import type { AgentSpec, JsonValue, ModelProvider, defineWorkflow } from "@future-agi/omega-core";

export interface DurableOptions {
  dir: string;
  providers?: readonly ModelProvider[];
  agents?: readonly AgentSpec[];
  onStep?: (step: { key: string; workflow: string; step: string; stepNumber: number; steps: number }) => void;
  onResume?: (step: { key: string; workflow: string; step: string; stepNumber: number; steps: number }) => void;
  onCheckpoint?: (checkpoint: AgentWorkflowCheckpoint) => void;
}

type SavedRun = { phase?: string; output?: JsonValue; error?: string; checkpoint?: AgentWorkflowCheckpoint };
type Workflow = ReturnType<typeof defineWorkflow>;
type RunnerState = { checkpoint?: AgentWorkflowCheckpoint; error?: string };

function fileNameForKey(key: string): string {
  const safeKey = key.replace(/[^A-Za-z0-9._-]/g, "_");
  const suffix = createHash("sha256").update(key).digest("hex").slice(0, 8);
  return `${safeKey}-${suffix}.json`;
}

function loadSavedRun(file: string): SavedRun | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as SavedRun;
  } catch {
    renameSync(file, `${file}.corrupt`);
    return undefined;
  }
}

function save(file: string, value: SavedRun): void {
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(value));
  renameSync(temporary, file);
}

function outputJson(output: JsonValue | ContentPart[]): JsonValue {
  return JSON.parse(JSON.stringify(output)) as JsonValue;
}

function getStep(key: string, workflow: Workflow, nodeId: string | undefined) {
  const index = workflow.workflow.nodes.findIndex((node) => node.id === nodeId);
  if (index < 0) return undefined;
  return {
    key,
    workflow: workflow.workflow.name,
    step: nodeId!,
    stepNumber: index + 1,
    steps: workflow.workflow.nodes.length,
  };
}

function resumeNode(checkpoint: AgentWorkflowCheckpoint): string | undefined {
  if (checkpoint.phase === "failed") {
    const steps = checkpoint.state.steps as Array<{ nodeId?: string; status?: string }> | undefined;
    return [...(steps ?? [])].reverse().find((step) => step.status === "failed")?.nodeId;
  }
  return checkpoint.nextNodeIds[0] ?? checkpoint.scheduledNodeIds[0];
}

function createRunner(
  key: string,
  file: string,
  definition: Workflow,
  options: DurableOptions,
  state: RunnerState,
): AgentWorkflowRunner {
  const tools = new ToolRegistry();
  for (const tool of definition.tools) tools.register(tool);
  const providers = new ProviderRegistry();
  for (const provider of options.providers ?? []) providers.register(provider);
  const runtime = new OmegaRuntime({ tools, providers });
  const agents = definition.agents.map((agent) => "spec" in agent ? agent.spec : agent);
  return new AgentWorkflowRunner({
    runtime,
    agents: [...agents, ...(options.agents ?? [])],
    journal: false,
    onEvent: async (event: AgentWorkflowStreamEvent) => {
      handleRunnerEvent(key, file, definition, options, state, event);
    },
  });
}

function handleRunnerEvent(
  key: string,
  file: string,
  definition: Workflow,
  options: DurableOptions,
  state: RunnerState,
  event: AgentWorkflowStreamEvent,
): void {
  if (event.kind === "workflow.checkpointed" && event.checkpoint) {
    state.checkpoint = event.checkpoint;
    save(file, { checkpoint: state.checkpoint });
    options.onCheckpoint?.(state.checkpoint);
  }
  if (event.kind === "workflow.step.finished") {
    const step = getStep(key, definition, event.nodeId);
    if (step) options.onStep?.(step);
  }
  if (event.kind === "workflow.failed") state.error = event.error;
}

function finishRun(file: string, result: AgentWorkflowRunOutput, error?: string): JsonValue {
  if (result.status === "failed") {
    const checkpoint = result.checkpoints.find((item) => item.phase === "failed") ?? result.checkpoints.at(-1);
    if (checkpoint) {
      save(file, {
        phase: "failed",
        error: error ?? result.statusReason ?? "Workflow failed",
        checkpoint,
      });
    }
    throw new Error(error ?? (typeof result.output === "string" ? result.output : "Workflow failed"));
  }
  const output = outputJson(result.output);
  const checkpoint = result.checkpoints.find((item) => item.phase === "finished") ?? result.checkpoints.at(-1);
  if (checkpoint) save(file, { phase: "finished", output, checkpoint });
  return output;
}

export async function runDurable(
  key: string,
  definition: Workflow,
  input: JsonValue,
  options: DurableOptions,
): Promise<JsonValue> {
  mkdirSync(options.dir, { recursive: true });
  const file = join(options.dir, fileNameForKey(key));
  const saved = loadSavedRun(file);
  if (saved?.phase === "finished") return saved.output!;

  const state: RunnerState = { checkpoint: saved?.checkpoint };
  const runner = createRunner(key, file, definition, options, state);
  if (state.checkpoint) {
    const step = getStep(key, definition, resumeNode(state.checkpoint));
    if (step) options.onResume?.(step);
    const result = await runner.resume(
      definition.workflow,
      { input: state.checkpoint.state.input as JsonValue },
      { checkpoint: state.checkpoint },
    );
    return finishRun(file, result, state.error);
  }
  const result = await runner.run(definition.workflow, { input });
  return finishRun(file, result, state.error);
}
