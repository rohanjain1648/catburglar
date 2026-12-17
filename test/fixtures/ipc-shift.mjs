import { workShift } from "../../src/shift.ts";

await workShift({ repo: process.argv[2], hours: 8, runWork: async ({ ledger, shouldStop }) => ({
  run: async () => {
    process.stdout.write("ready\n");
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (shouldStop()) process.stdout.write("stopped-before-next-window\n");
    else ledger.append("window.open", { job: "next", window: "next" });
  },
}) });
