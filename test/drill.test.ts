import assert from "node:assert/strict";
import test from "node:test";
import { runDrill } from "../src/drill.ts";

test("the keyless drill proves ledger recovery with a real shift child", async () => {
  const lines: string[] = [];
  assert.equal(await runDrill((line) => lines.push(line)), true, lines.join("\\n"));
  assert.ok(lines.some((line) => line.includes("ledger chain intact")));
  assert.ok(lines.some((line) => line.includes("lock fitted")));
  assert.ok(lines.some((line) => line.includes("stand-in locksmith")));
});
