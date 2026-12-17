import { toolStep } from "@future-agi/omega-core";
import type { JsonValue } from "@future-agi/omega-core";
import { tool } from "@future-agi/omega-sdk";
import type { Kit } from "./crew.ts";

export type WorkflowArgs = Record<string, unknown>;

export interface WorkflowProgress {
  [key: string]: unknown;
  key: string;
  workflow: string;
  step: string;
  stepNumber: number;
  steps: number;
}

export function durableOptions(kit: Kit) {
  return {
    dir: kit.config.runs,
    providers: kit.model.provider ? [kit.model.provider] : [],
    onStep: (step: WorkflowProgress) => kit.ledger.append("workflow.step", step),
    onResume: (step: WorkflowProgress) => kit.ledger.append("workflow.resumed", step),
    onCheckpoint: kit.onCheckpoint,
  };
}

export function workflowPhaseStep(
  id: string,
  name: string,
  execute: (args: WorkflowArgs) => Promise<unknown>,
  source: string,
) {
  return toolStep(id, makeWorkflowTool(name, execute), { arguments: { input: source } });
}

export function unwrapInput(args: WorkflowArgs): WorkflowArgs {
  return args.input as WorkflowArgs;
}

export function makeWorkflowTool(
  name: string,
  execute: (args: WorkflowArgs) => Promise<unknown>,
) {
  return tool({
    name,
    description: name,
    inputSchema: { type: "object", additionalProperties: true },
    execute: async (args: WorkflowArgs) => await execute(args) as JsonValue,
  });
}

