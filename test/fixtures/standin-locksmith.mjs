import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
const testFile = prompt.match(/^Write at exactly: ([^\r\n]+)$/m)?.[1]?.trim().replace(/\.$/, "");
const sourceFile = prompt.match(/^File: ([^;]+);/m)?.[1];
if (process.env.CATBURGLAR_STANDIN_MARKER) {
  writeFileSync(process.env.CATBURGLAR_STANDIN_MARKER, "locking");
}
const delay = Number(process.env.CATBURGLAR_STANDIN_DELAY_MS ?? 8000);
await new Promise((resolve) => setTimeout(resolve, delay));
const tests = new Map([
  ["hours.js", `import { isOpen } from "../../src/hours.js";
    test("Sunday opens at ten", () => assert.equal(
      isOpen(new Date("2024-03-03T10:00:00Z")), true));`],
  ["pricing.js", `import { basketTotal } from "../../src/pricing.js";
    test("zero quantity is valid", () => assert.equal(
      basketTotal([{ price: 20, quantity: 0 }], { member: false }), 0));`],
  ["stock.js", `import { reorderList } from "../../src/stock.js";
    test("reorder includes the threshold", () => assert.deepEqual(
      reorderList([{ name: "tea", onShelf: 2, reorderAt: 2, full: 10, onOrder: false }]),
      [{ name: "tea", quantity: 8 }]));`],
  ["refunds.js", `import { refundFor } from "../../src/refunds.js";
    test("refund includes day thirty", () => assert.equal(
      refundFor({ amount: 75, soldOn: "2024-01-01", openedFood: false },
        new Date("2024-01-31")).amount, 75));`],
  ["till.js", `import { changeFor } from "../../src/till.js";
    test("exact payment needs no change", () => assert.deepEqual(
      changeFor(100, 100), []));`],
]);
const sourceName = sourceFile?.split("/").at(-1);
const prepared = sourceName ? tests.get(sourceName) : undefined;
if (!testFile || !prepared) process.exit(2);
const absolute = join(process.cwd(), testFile);
mkdirSync(dirname(absolute), { recursive: true });
writeFileSync(absolute, [
  'import assert from "node:assert/strict";',
  'import test from "node:test";',
  prepared,
].join("\n"));
process.stdout.write("stand-in test written\n");
