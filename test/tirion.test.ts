import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Locksmith } from "../src/tirion.ts";

const fixture = join(process.cwd(), "test", "fixtures", "fake-tirion.mjs");
function root(): string { return mkdtempSync(join(tmpdir(), "catburglar-")); }
function locksmith(cwd: string, mode: string, command = process.execPath) { return new Locksmith({ command, args: command === process.execPath ? [fixture] : [], env: { FAKE_TIRION_CASE: mode }, sessions: join(cwd, `${mode}.jsonl`) }); }
// Starting a Node child can take seconds on a loaded Windows machine; only the hang case needs a short timeout.
async function order(tool: Locksmith, cwd: string, prompt = "prompt", timeoutMs = 15_000) {
  return tool.order({ prompt, cwd, timeoutMs, label: "case" });
}

test("parses a valid answer and noise before JSON", async () => {
  const cwd = root();
  const good = locksmith(cwd, "good");
  const noise = locksmith(cwd, "noise");
  try {
    assert.deepEqual(await order(good, cwd), { kind: "answer", verdict: "lock_fitted", note: "prompt", session: "sess-1", costUsd: 1.25, vortex: "off" });
    const noisyReply = await order(noise, cwd);
    assert.equal(noisyReply.kind, "answer");
    if (noisyReply.kind === "answer") assert.equal(noisyReply.vortex, "off");
  } finally { good.dispose(); noise.dispose(); rmSync(cwd, { recursive: true, force: true }); }
});

test("unavailable and unusable CLI outcomes do not become answers", async () => {
  const cwd = root();
  const tools = ["unavailable", "failed", "invalid", "hang"].map((mode) => locksmith(cwd, mode));
  try {
    assert.equal((await order(tools[0]!, cwd)).kind, "unavailable");
    const failed = await order(tools[1]!, cwd);
    assert.equal(failed.kind, "failed");
    if (failed.kind === "failed") assert.equal(failed.reason.length, 1500);
    assert.equal((await order(tools[2]!, cwd)).kind, "failed");
    assert.equal((await order(tools[3]!, cwd, "prompt", 350)).kind, "failed");
  } finally { for (const tool of tools) tool.dispose(); rmSync(cwd, { recursive: true, force: true }); }
});

test("child sees neither GH_TOKEN nor other inherited variables and reads the prompt", async () => {
  const cwd = root();
  const tool = locksmith(cwd, "env");
  process.env.GH_TOKEN = "parent-secret";
  try {
    const reply = await order(tool, cwd, "stdin prompt");
    assert.equal(reply.kind, "answer");
    if (reply.kind !== "answer") return;
    const note = JSON.parse(reply.note) as { env: Record<string, string | undefined>; input: string };
    assert.equal(note.env.GH_TOKEN, undefined);
    assert.equal(note.input, "stdin prompt");
    assert.equal(reply.vortex, "checked");
  } finally { delete process.env.GH_TOKEN; tool.dispose(); rmSync(cwd, { recursive: true, force: true }); }
});

test("vortex state is unknown when configured tools are absent", async () => {
  const cwd = root();
  const tool = locksmith(cwd, "unknown");
  try {
    const reply = await order(tool, cwd);
    assert.equal(reply.kind, "answer");
    if (reply.kind === "answer") assert.equal(reply.vortex, "unknown");
  } finally { tool.dispose(); rmSync(cwd, { recursive: true, force: true }); }
});

test("startup failure is unavailable", async () => {
  const cwd = root();
  const tool = locksmith(cwd, "good", "no-such-catburglar-executable");
  try { assert.equal((await order(tool, cwd)).kind, "unavailable"); }
  finally { tool.dispose(); rmSync(cwd, { recursive: true, force: true }); }
});
