let input = "";
for await (const chunk of process.stdin) input += chunk;
const mode = process.env.FAKE_TIRION_CASE ?? "good";
const cases = {
  good: { code: 0, value: { schema_version: 1, session_id: "sess-1", outcome: { status: "completed" }, exit_code: 0, final_text: "ok", usage: { session: { estimated_usd_micros: 1250000 } }, vortex: { phase: "unconfigured", available_tools: [] }, structured_output: { verdict: "lock_fitted", note: input } } },
  noise: { code: 0, noise: true, value: { schema_version: 1, session_id: "sess-noise", outcome: { status: "completed" }, exit_code: 0, final_text: "ok", vortex: { phase: "disabled", available_tools: [] }, structured_output: { verdict: "no_visible_effect", note: input } } },
  unavailable: { code: 75 },
  failed: { code: 1, stderr: "e".repeat(2000) },
  invalid: { code: 0, value: { structured_output: { verdict: "wrong", note: "bad" }, vortex: { phase: "configured", available_tools: [] } } },
  hang: { hang: true },
  unknown: { code: 0, value: { schema_version: 1, exit_code: 0, final_text: "ok", vortex: { phase: "configured", available_tools: [] }, structured_output: { verdict: "lock_fitted", note: input } } },
  env: { code: 0, value: { schema_version: 1, exit_code: 0, final_text: "ok", vortex: { phase: "configured", available_tools: ["vortex"] }, structured_output: { verdict: "lock_fitted", note: JSON.stringify({ env: process.env, input }) } } },
  ask: { code: 0, value: { schema_version: 1, exit_code: 0, final_text: input, usage: { tokens: 1 } } },
};
const selected = cases[mode] ?? cases.good;
if (selected.hang) setInterval(() => {}, 1000);
else {
  if (selected.noise) process.stdout.write("noise line\nnot json\n");
  if (selected.stderr) process.stderr.write(selected.stderr);
  if (selected.value) process.stdout.write(`${JSON.stringify(selected.value)}\n`);
  process.exitCode = selected.code;
}
