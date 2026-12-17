import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { crewModel } from "../src/model.ts";
import type { Config } from "../src/config.ts";

const tirion = { command: process.execPath, args: [join(process.cwd(), "test", "fixtures", "fake-tirion.mjs")], env: { FAKE_TIRION_CASE: "ask" } };
const config = { model: "tirion", tirion } as Pick<Config, "model" | "tirion">;

test("selects house rules, a vendor provider, and Tirion", () => {
  assert.deepEqual(crewModel({ model: undefined, tirion }, {}), { name: "house rules (no model)" });
  assert.equal(crewModel({ model: "openai:gpt-4o-mini", tirion }, {}).name, "openai:gpt-4o-mini");
  const selected = crewModel(config, {});
  assert.equal(selected.name, "tirion");
  assert.equal(selected.provider?.id, "tirion");
  assert.deepEqual(selected.provider?.supports, ["text"]);
});

test("generate joins messages into prompt and returns CLI text", async () => {
  const provider = crewModel(config, {}).provider;
  assert.ok(provider);
  const response = await provider.generate({
    agent: {} as never,
    tools: [],
    modalities: ["text"],
    messages: [
      { role: "user", content: "first" },
      { role: "assistant", content: "second" },
    ],
  });
  assert.deepEqual(response.content, [{ type: "text", text: "user: first\n\nassistant: second" }]);
});

test("generate rejects an aborted signal while the CLI is running", async () => {
  const hangingConfig = { ...config, tirion: { ...tirion, env: { FAKE_TIRION_CASE: "hang" } } };
  const provider = crewModel(hangingConfig, {}).provider;
  assert.ok(provider);
  const controller = new AbortController();
  const running = provider.generate({
    agent: {} as never,
    tools: [],
    modalities: ["text"],
    messages: [{ role: "user", content: "prompt" }],
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(new Error("stopped")), 50);
  await assert.rejects(running, /stopped/);
});
