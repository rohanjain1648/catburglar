import { workShift } from "../../src/shift.ts";

try {
  await workShift({ repo: process.argv[2], hours: 8, locksmith: {
    order: async () => {
      process.stdout.write("order-started\n");
      await new Promise((resolve) => setTimeout(resolve, 500));
      return { kind: "answer", verdict: "no_visible_effect", note: "test", vortex: "off" };
    },
  } });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
