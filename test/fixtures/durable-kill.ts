import { appendFileSync } from "node:fs";
import { defineWorkflow, toolStep } from "@future-agi/omega-core";
import { runDurable } from "../../src/durable.ts";

const dir = process.argv[2]!;
const side = process.argv[3]!;
const workflow = defineWorkflow({
  name: "kill-fixture",
  steps: [
    toolStep("finished", {
      name: "finished",
      description: "done",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => {
        appendFileSync(side, "finished\n");
        return { ok: true };
      },
    }),
    toolStep("blocked", {
      name: "blocked",
      description: "block",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => new Promise(() => {
        appendFileSync(side, "entered\n");
      }),
    }),
  ],
});

await runDurable("fixture", workflow, {}, { dir });
