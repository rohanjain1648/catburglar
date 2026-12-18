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
      // A real stuck step holds the process open on a socket or a child. Without a handle Node exits with
      // code 13 as soon as the marker is written, and on Linux that exit beats the test's kill.
      execute: () => new Promise(() => {
        appendFileSync(side, "entered\n");
        setInterval(() => {}, 60_000);
      }),
    }),
  ],
});

await runDurable("fixture", workflow, {}, { dir });
