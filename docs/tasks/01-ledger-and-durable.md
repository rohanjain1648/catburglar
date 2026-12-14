# Task 01: the ledger and the durable workflow runner

Read `AGENTS.md` and `docs/DESIGN.md` first. Create `src/ledger.ts`, `src/night.ts`, `src/durable.ts` and their
tests. Create nothing else.

## `src/ledger.ts`

```ts
export interface LedgerEvent { seq: number; at: string; kind: string; data: Record<string, unknown>; prev: string; hash: string }
export interface LedgerOptions { now?: () => Date; onEvent?: (event: LedgerEvent) => void }
export class Ledger {
  static open(file: string, options?: LedgerOptions): Ledger   // creates parent folders
  append(kind: string, data?: Record<string, unknown>): LedgerEvent
  get events(): readonly LedgerEvent[]
  readonly repaired: boolean   // true when a half-written last line was cut off on open
}
export function readLedger(file: string): LedgerEvent[]        // [] when missing; ignores a torn last line; never writes
export function verifyLedger(events: readonly LedgerEvent[]): { ok: true } | { ok: false; seq: number; reason: string }
```

- JSON Lines. `seq` starts at 1. `hash` is the SHA-256 hex of `JSON.stringify([seq, at, kind, data, prev])`; `prev` is the previous
  event's hash, or 64 zeros for the first.
- `append` writes with one synchronous call and fsyncs before it returns, then calls `onEvent`. `data` must round-trip through JSON
  before hashing, so `undefined` values disappear the same way on disk and in the hash.
- Opening a file whose last line has no newline or is not valid JSON truncates the file to the last good line and sets `repaired`.
  An invalid line in the middle is corruption: throw, naming the line number.
- Tests: chain holds across reopen; torn tail is repaired and the chain continues; edited, deleted and reordered lines are each detected by `verifyLedger`.

## `src/night.ts`

Pure fold of events into state. No I/O.

```ts
export type WindowState = "dark" | "caught" | "open" | "locked" | "unprovable" | "suspicious" | "escaped" | "waiting";
export interface PlannedWindow { id: string; line: number; label: string; before: string; after: string }
export interface WindowView extends PlannedWindow { state: WindowState; story?: string; note?: string; testFile?: string; at?: string }
export interface Delivery { outcome: "merged" | "held" | "nothing"; reason: string; branch?: string; url?: string; gate?: string }
export interface JobView { job: string; room: string; file: string; why: string; windows: WindowView[]; delivery?: Delivery }
export interface Outage { from: string; to: string; seconds: number; resumed?: { workflow: string; step: string; stepNumber: number; steps: number } }
export interface NightView {
  night?: string; repo?: string; hours?: number; crew?: Record<string, string>;
  startedAt?: string; endedAt?: string; lastEventAt?: string; doing?: string; boots: number;
  outages: Outage[]; jobs: JobView[]; troubles: { at: string; what: string }[];
  rejectedLocks: { at: string; job: string; window: string; reason: string }[];
  headline?: string; counts: Record<WindowState, number>;
}
export function foldNight(events: readonly LedgerEvent[]): NightView
```

Event kinds and their data (unknown kinds are ignored apart from `lastEventAt`):

| kind | data |
| --- | --- |
| `shift.clocked_in` | `night, repo, hours, pid, crew` |
| `shift.heartbeat` | `doing` |
| `shift.clocked_out` | `reason` |
| `workflow.resumed` | `key, workflow, step, stepNumber, steps` |
| `workflow.step` | `key, workflow, step, stepNumber, steps` |
| `job.cased` | `job, room, file, why, windows: PlannedWindow[]` |
| `window.open` | `job, window` |
| `window.dossier` | `job, window, story` |
| `lock.rejected` | `job, window, reason, attempt` |
| `window.closed` | `job, window, state, note?, testFile?` |
| `job.delivered` | `job` plus the `Delivery` fields |
| `trouble` | `what` |
| `report.filed` | `headline` |

- Every `shift.clocked_in` is a boot. When it is not the first and the previous event is not `shift.clocked_out`, it ends an outage that
  began at the previous event's `at`. The first `workflow.resumed` after that boot fills the outage's `resumed`.
- A second `job.cased` for the same job keeps the state of windows it already knows.
- `doing` follows heartbeats and workflow steps and is cleared by `shift.clocked_out`.

## `src/durable.ts`

```ts
import type { defineWorkflow, AgentSpec, ModelProvider, JsonValue } from "@future-agi/omega-core"; // use the package's real type names
export interface DurableOptions {
  dir: string;                       // checkpoints live here, one file per key
  providers?: readonly ModelProvider[];
  agents?: readonly AgentSpec[];
  onStep?: (step: { key: string; workflow: string; step: string; stepNumber: number; steps: number }) => void;
  onResume?: (step: { key: string; workflow: string; step: string; stepNumber: number; steps: number }) => void;
}
export async function runDurable(key: string, definition: ReturnType<typeof defineWorkflow>, input: JsonValue, options: DurableOptions): Promise<JsonValue>
```

Facts checked against the installed Omega 1.0.1:
- Build `new AgentWorkflowRunner({ runtime, agents, journal: false, onEvent })` with `new OmegaRuntime({ tools, providers })`; register every
  tool in `definition.tools` in a `ToolRegistry`, every provider in a `ProviderRegistry`. An `agent()` result's plain spec is its `.spec`.
- `onEvent` is awaited. Save `event.checkpoint` on `workflow.checkpointed`. `workflow.step.finished` carries `nodeId`.
- Resume with `runner.resume(definition.workflow, { input: checkpoint.state.input }, { checkpoint })`. `checkpoint.phase` is `finished`
  for a completed run and `failed` for a failed one; `checkpoint.nextNodeIds` names the steps to run next.

Behaviour:
- The file name is the key with every character outside `[A-Za-z0-9._-]` replaced by `_`, plus the first 8 hex digits of the key's SHA-256.
- Save atomically: write `<file>.tmp`, then rename over the file.
- Finished before: return the saved output, run nothing. Saved part-way: call `onResume` with the next step, then resume. A checkpoint file that
  can't be parsed is set aside as `<file>.corrupt` and the run starts again.
- A run that ends `failed` throws an `Error` with the workflow's own error message, and the next call with that key resumes from its failed step.
- `stepNumber` is the 1-based position of the step in `definition.workflow.nodes`; `steps` is how many nodes there are.
- Tests: use a real child process killed with SIGKILL in the middle of a step (a fixture script under `test/fixtures/`), then resume in the test
  process and prove by a side-effects file that finished steps ran exactly once. Also: finished runs replay without executing, a failed step resumes,
  two different keys don't collide, a corrupt checkpoint is set aside.
