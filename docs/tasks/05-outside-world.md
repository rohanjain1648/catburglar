# Task 05: SonarQube, Tirion and the crew's model

Read `AGENTS.md` and `docs/DESIGN.md`, then `src/proc.ts`. Create `src/config.ts`, `src/sonar.ts`, `src/tirion.ts`, `src/model.ts` and tests. Create nothing else.

## `src/config.ts`
`loadConfig(repo: string, env: Record<string, string | undefined>): Config` reads `catburglar.config.json` from the repo, checks it by hand with clear messages (name the bad field), and adds settings from `env`.
```ts
export interface Config {
  repo: string; home: string /* <repo>/.catburglar */; runs: string /* <repo>/runs */;
  base: string;                       // "main"
  rooms: Room[];                      // from src/inspector.ts
  limits: { windowsPerFile: number /* 25 */; locksPerNight: number /* 40 */; locksmithMinutes: number /* 12 */; gateMinutes: number /* 20 */; patrolMinutes: number /* 10 */ };
  merge: "hold" | "auto";             // default "hold"
  sonar?: { host: string /* https://sonarcloud.io */; project: string; organization?: string; token?: string };   // SONAR_HOST_URL, SONAR_PROJECT_KEY, SONAR_ORGANIZATION, SONAR_TOKEN
  tirion: { command: string /* TIRION_BIN or "tirion" */; args: string[] /* [] */; env: Record<string, string> };
  model?: string;                     // OMEGA_MODEL: "tirion", "<vendor>:<model>" or unset
  webhook?: string;                   // MORNING_WEBHOOK_URL
}
```
`tirion.env` is the only environment Tirion gets beyond Omega's minimal set: `TIRION_HOME`, `LOCALAPPDATA`, `APPDATA`, `XDG_*`, every `TIRION_VORTEX_*`, and the provider variables listed in the
config's optional `tirionEnv: string[]`. The GitHub token and `SONAR_TOKEN` are never in it, under any name: don't fill `TIRION_VORTEX_*` from the sonar settings. Vortex needs a paid
SonarQube plan; without it Tirion warns and carries on, so pass `TIRION_VORTEX_*` through only when the user set them.
Also export `loadEnvFile(path)`: use Node's `process.loadEnvFile` when the file exists.

## `src/sonar.ts`
```ts
export interface FileIntel { coverage?: number; complexity?: number; lines?: number; openIssues: number }
export type Gate = { status: "passed" | "failed"; conditions: string[]; url: string } | { status: "none"; reason: string; url: string }
export class Sonar {
  constructor(options: { host: string; project: string; token?: string; fetch?: typeof fetch; wait?: (ms: number) => Promise<void> })
  intel(): Promise<Map<string, FileIntel>>                    // api/measures/component_tree (metricKeys=coverage,complexity,ncloc; qualifiers=FIL; all pages) and api/issues/search?resolved=false with facets=files
  waitForGate(target: { pullRequest: string; commit: string }, timeoutMs: number): Promise<Gate>
  mainGate(): Promise<Gate>
}
```
`waitForGate` polls every 15 s. A verdict counts only when the analysis is for `commit`: read `api/project_pull_requests/list?project=`, match `key`, and compare `commit.sha`; then read
`api/qualitygates/project_status?projectKey=&pullRequest=`. `OK` is passed, `ERROR` is failed with each failing condition in words (`new_coverage 61.2, needs at least 80`). Timeout, `NONE`, 401, 403 and 404 are
`none` with a reason: never passed. Retry 429 and 5xx with backoff, three times. Bearer auth. Errors never contain the token. Test against a real local HTTP server.

## `src/tirion.ts`
```ts
export interface LockOrder { prompt: string; cwd: string; timeoutMs: number; label: string }
export type LockReply =
  | { kind: "answer"; verdict: "lock_fitted" | "no_visible_effect" | "original_looks_wrong"; note: string; session?: string; costUsd?: number; vortex: "checked" | "off" | "unknown" }
  | { kind: "unavailable"; reason: string }   // not signed in, quota, provider down (exit 75), can't start: says nothing about the window
  | { kind: "failed"; reason: string }        // ran, but gave no usable answer or ran out of time
export class Locksmith {
  constructor(options: { command: string; args?: string[]; env: Record<string, string>; sessions: string /* file */ })
  order(order: LockOrder): Promise<LockReply>
  dispose(): void
}
```
Runs Tirion through Omega: `SubagentSupervisor` with a `FileSubagentSessionStore(sessions)`, `createShellSubagentProfile`, and `new LocalSandbox({ mode: "local", root: cwd, inheritEnv: false })`. The prompt goes in as the task (stdin).
Arguments after `args`: `--prompt - --format result-json --output-schema <inline JSON> --access workspace --prompt-permission-mode fail-on-ask --no-subagents --no-memory-auto-save --max-model-requests 40`.
The schema has `verdict` (enum) and `note` (string), both required, no extras. Read `structured_output` from the result object; take the last JSON object on stdout if other lines are there. Keep `session_id` and cost when present (`usage.session.estimated_usd_micros` / 1e6).
`vortex` comes from the result's `vortex` object: `checked` when `available_tools` is non-empty, `off` when `phase` is `unconfigured` or `disabled`, otherwise `unknown`.
A real result object looks like this (trimmed): `{"schema_version":1,"session_id":"sess_…","outcome":{"status":"completed"},"exit_code":0,"exit_classification":"success","final_text":"ok",
"usage":{"session":{"estimated_usd_micros":720}},"vortex":{"phase":"unconfigured","available_tools":[]}}`, with `structured_output` added when `--output-schema` is given.
Test with a small fake CLI in `test/fixtures/` that prints canned result objects and exit codes, and check that `GH_TOKEN` in the parent is not visible to it.

## `src/model.ts`
`crewModel(config, locksmithEnv): { provider?: ModelProvider; name: string }`. Unset → no provider, name `house rules (no model)`. `<vendor>:<model>` → Omega's `createProviderFromModel`. `tirion` → a `ModelProvider` with id
`tirion`, `supports: ["text"]`, whose `generate` joins the messages into one prompt and runs the same command with `--prompt - --format result-json --mode ask --ephemeral --no-subagents --no-memory-auto-save` in an empty temp folder, returning
`final_text` and usage when reported. One sign-in then serves the whole crew. Honour `request.signal`.
