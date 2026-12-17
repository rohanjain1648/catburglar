import assert from "node:assert/strict";
import test from "node:test";
import { runProgram } from "../src/proc.ts";

test("runs node, captures input and bounds output", async () => {
  const result = await runProgram("node", ["-e", "process.stdin.on('data', x => process.stdout.write(x)); process.stderr.write('e'.repeat(20))"], {
    cwd: process.cwd(), input: "hello", maxOutput: 5,
  });
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "hello");
  assert.equal(result.stderr, "eeeee");
  assert.equal(result.timedOut, false);
});

test("cleans inherited secrets but preserves explicitly passed variables", async () => {
  process.env.CATBURGLAR_PARENT_TOKEN = "inherited-secret";
  try {
    const result = await runProgram("node", ["-e", "process.stdout.write(JSON.stringify([process.env.API_TOKEN,process.env.CATBURGLAR_PARENT_TOKEN,process.env.NODE_TEST_CONTEXT,process.env.CATBURGLAR_TEST]))"], {
      cwd: process.cwd(), env: { CATBURGLAR_TEST: "yes", API_TOKEN: "explicit-token" },
    });
    assert.equal(result.stdout, '["explicit-token",null,null,"yes"]');
  } finally {
    delete process.env.CATBURGLAR_PARENT_TOKEN;
  }
});

test("preserves UTF-8 when output chunks split a multibyte character", async () => {
  const result = await runProgram("node", ["-e", "const b=Buffer.from('🌙'); process.stdout.write(b.subarray(0,2)); setTimeout(()=>process.stdout.write(b.subarray(2)),10)"], { cwd: process.cwd() });
  assert.equal(result.stdout, "🌙");
});

test("handles stdin EPIPE when the child does not read input", async () => {
  const result = await runProgram("node", ["-e", "process.exit(0)"], { cwd: process.cwd(), input: "x".repeat(2_000_000) });
  assert.equal(result.code, 0);
});

test("aborting a running process kills it and reports cancellation", async () => {
  const controller = new AbortController();
  const running = runProgram("node", ["-e", "setInterval(() => {}, 1000)"], {
    cwd: process.cwd(),
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(new Error("cancelled")), 30);
  const result = await running;
  assert.equal(result.timedOut, false);
  assert.equal(result.code, null);
});

test("times out and rejects only when startup fails", async () => {
  const result = await runProgram("node", ["-e", "setInterval(() => {}, 1000)"], { cwd: process.cwd(), timeoutMs: 50 });
  assert.equal(result.timedOut, true);
  assert.equal(result.code, null);
  await assert.rejects(runProgram("catburglar-no-such-executable", [], { cwd: process.cwd() }));
});

