# Task 06: the crew and the three workflows

Read `AGENTS.md`, `docs/DESIGN.md` and everything in `src/`. Create `src/crew.ts`, `src/casing.ts`, `src/breakin.ts`, `src/delivery.ts` and tests. Change other files only if a contract there makes this impossible, and say so.

All three take a shared `Kit`:
```ts
export interface Kit { config: Config; ledger: Ledger; tree: Worktree; locksmith: Pick<Locksmith, "order">; sonar?: Pick<Sonar, "intel" | "waitForGate">; model: { provider?: ModelProvider; name: string }; memory: CrewMemory; host: CodeHost; night: string }
```
Define agents and tools with `agent` and `tool` from `@future-agi/omega-sdk`; steps with Omega's `defineWorkflow`, `toolStep`, `agentStep`, `workflowEdge`. Run them only through `runDurable`, whose `onStep`/`onResume` write `workflow.step` / `workflow.resumed`.

## `src/crew.ts`
- `CrewMemory` over Omega's `SqliteMemoryStore.open(path)` (NOT `FileMemoryStore`: it needs symlink rights on Windows): `remember(text, tags)` and `recall(query, limit)`. After each break-in that got through, remember kind, function and file; the Burglar sees what worked before in this repo.
- The Burglar has two briefs. `choose`: given intel, memories and the catalogue (id, line, function, label, before, after), answer JSON `{ "why": string, "windows": string[] }`, most damaging believable bugs first. `dossier`: given the function source, the change and the
  surrounding lines, answer JSON `{ "story": string, "check": string }`: one sentence on what a user would have seen, one on the behaviour a test should pin down.
- Model answers are suggestions. Unknown ids are dropped, a short list is topped up by house rules, text is cut to 280 characters with control characters removed. If the model fails or answers nonsense, use house rules and append `trouble`. A model outage must never stop the night.
- House rules for choosing: boundary and logic first, then comparison, return, statement, arithmetic, negation, boolean, number; spread across functions (round-robin) so one function can't take every slot.

## `src/casing.ts`: `caseJob(kit, { job, room, file }): Promise<PlannedWindow[]>`
Steps `input, intel, catalogue, choose, plan, final`. `catalogue` reads the file from the worktree, lists mutants, drops those already closed in an earlier night with the same id (see `test/nightshift` files, whose names carry the id). `plan` appends `job.cased` once.
Key `${night}/casing/${job}`. With no SonarQube, `intel` is empty and `why` says so.

## `src/breakin.ts`: `breakIn(kit, { job, room, mutant }): Promise<WindowState>`
Steps `input, plant, dossier, lock, inspect, evidence, final`, edges as in the design. Key `${night}/breakin/${job}/${mutant.id}`. The worktree is checked out at the job branch if it exists, else at base.
- `plant`: reset, write the mutant, `soundAlarm`, restore. Rang → close `caught` and finish. Quiet → append `window.open`.
- `lock`: reset, then order a lock. The test path is fixed by us: `<room.dir>/<room.tests>/<basename>.<mutant.id>.test.<js|ts>` (extension follows the source: ts stays ts, the rest js). The prompt gives: what this is; file, function, before/after; the dossier; the exact path; one existing
  test from the room as a style example; the rules the Inspector applies, in plain words; any rejection reason from the last attempt; and when to answer `no_visible_effect` or `original_looks_wrong`. It tells Tirion the source in front of it is the correct, unchanged version, and to write the test without running it: Tirion's sandbox may refuse to start `node` in a worktree, and the
  Inspector runs the test and sends back any failure.
- `inspect`: only for `lock_fitted`. Output `{ done: boolean, ... }`; the loop edge goes back to `lock` until `done`, `maxPasses: 2`. Each rejection appends `lock.rejected`. `no_visible_effect`, `original_looks_wrong` and `unavailable` are done at once.
- `evidence`: passed → `commitFile` to `nightshift/<night>/<job>` with a message that says which bug it catches, then close `locked` with `testFile`. Already on the branch → don't commit again. Otherwise close `unprovable`, `suspicious`, `escaped` or `waiting` with the note.
- `waiting` windows can be tried again later in the night: the key then gets `#2`, `#3`.
- Never append the same closing event twice after a crash: check the folded night first. Same for `job.cased` and `job.delivered`.

## `src/delivery.ts`: `deliver(kit, job): Promise<Delivery>`
Steps `input, push, open_pr, quality_gate, merge_or_hold, final`. Key `${night}/delivery/${job}/${short commit of the branch}`.
```ts
export interface CodeHost { ready(): Promise<string | undefined> /* reason it isn't */; push(branch: string): Promise<void>; openPullRequest(branch: string, title: string, body: string): Promise<{ number: string; url: string }> /* finds an existing open one first */; merge(number: string, commit: string): Promise<void> }
```
`GitHubHost` uses `git push origin <branch>` and the `gh` CLI with argument arrays (`gh pr merge --squash --match-head-commit`). Nothing locked → `nothing`. Host not ready, no SonarQube, gate `none` or `failed` → `held` with the reason. Gate passed and `merge: "auto"` → merge. Gate passed and
`merge: "hold"` → `held`, reason `Ready. The gate passed; waiting for your approval.` There must be exactly one code path that merges, and a test proving it is unreachable for every gate status but `passed`.
The pull request body is a table of the bugs caught: line, what changed, what a user would have seen, the test.

Tests run the real thing end to end in a temp git repo with a tiny package: real worktree, real `node --test`, a fake `locksmith.order` that writes a test file, a fake host and a real local HTTP server for SonarQube. Cover: caught; locked first time; rejected then locked;
rejected twice; unprovable; suspicious; unavailable; a crash during `lock` in a child process, then a resume that doesn't plant again.
