# Cat Burglar: design

**One line:** every night a crew of agents breaks into your codebase, and fits a lock on every window it got through.

## The chore

Writing the tests nobody wants to write, and knowing which ones are missing. Line coverage says a line
*ran*. It does not say a test would *notice* if the line were wrong. Mutation testing answers that, but it
is slow, noisy and hands you a list of chores, so few teams run it. It is ideal night work.

Meta runs this technique in production (ACH, FSE 2025, arXiv 2501.12862): engineers accepted 73% of the
tests it wrote.

## Why the result can be trusted

A new test is accepted only with mechanical proof, never on an agent's word:

1. it passes on the real code, three times in a row;
2. it fails on the sabotaged code;
3. the whole suite still passes;
4. the only change is one new test file, in one allowed folder. Source code is never changed;
5. Tirion checked it with SonarQube (Vortex) while writing, and the pull request's SonarQube quality
   gate passed. No verdict means no merge.

The Inspector that checks 1 to 4 has no model in it, on purpose: it can't be sweet-talked.

## The crew

| Role | What it is | What it does |
| --- | --- | --- |
| Burglar | Omega agent + model | Reads SonarQube's numbers and its own memory of past nights, picks where to break in, and writes a dossier on each break-in: what a customer would have seen. |
| Locksmith | Tirion, supervised by Omega as a CLI subagent | Writes the one test that catches the break-in. |
| Inspector | Omega tool steps, no model | Proves or rejects the lock. A rejection goes back to the Locksmith once, with the reason. |
| Night Watch | Omega agent + model | Writes the morning report. Every number comes from the ledger; text containing a number that isn't in the facts is thrown away. |

With no model configured, Burglar and Night Watch fall back to plain rules and the report says so.

## Vocabulary

- **room**: a package to work on: source folder, test folder, test command.
- **window**: one planted bug (a mutant). States: `dark` (untried), `caught` (alarm rang: existing tests
  noticed), `open` (nobody noticed), `locked` (new test proven), `unprovable` (Tirion says the change
  has no visible effect), `suspicious` (Tirion thinks the original code is wrong: a person must look),
  `escaped` (no acceptable lock), `waiting` (Tirion was unavailable).
- **job**: one source file's worth of windows. One job makes at most one branch and one pull request.
- **shift**: one night.

## Three Omega workflows, checkpointed after every step

```
casing     input -> intel (SonarQube) -> catalogue (AST) -> choose (Burglar) -> plan -> final
break-in   input -> plant -> dossier (Burglar) -> lock (Tirion) -> inspect -> evidence -> final
                      |                             ^              |
                      +-- alarm rang --> final      +-- rejected --+  (at most 2 passes)
delivery   input -> push -> open_pr -> quality_gate (SonarQube) -> merge_or_hold -> final
```

`src/durable.ts` runs any of them under a key. It saves each checkpoint to disk before the next step starts
(write temp file, then rename). Run the same key again and it returns the finished result, resumes from
the last saved step, or starts. Every tool is safe to run twice, because the step in flight at a crash
runs again.

## Surviving the plug

- `runs/<night>/events.jsonl` is the ledger: append-only, one JSON event per line, hash-chained so an
  edited log is detectable. A half-written last line (killed mid-write) is cut off on the next start.
- All state (which windows are done, what's next) is a fold over the ledger.
- Work happens in a throwaway git worktree made fresh by each process, so your checkout is never touched
  and an orphaned Tirion from a killed process writes into an abandoned folder.
- Finished work lives in git branches and the ledger, never only in memory.

## Pieces

| File | Responsibility |
| --- | --- |
| `src/ledger.ts` | Append, read, verify events. Fold events into state. |
| `src/durable.ts` | Checkpointed run / resume / replay of an Omega workflow. |
| `src/mutants.ts` | List the bugs that could be planted in a source file (TypeScript AST). Apply one. |
| `src/proc.ts` | Run a program with a timeout; kill its whole process tree. |
| `src/worktree.ts` | Git: worktree per process, job branches, one-file commits. |
| `src/sonar.ts` | SonarQube Web API: file measures, gate verdict, open issues. |
| `src/tirion.ts` | Run Tirion headless through Omega's SubagentSupervisor. |
| `src/model.ts` | Pick the crew's model: a vendor, Tirion itself (`tirion --mode ask`), or none. |
| `src/inspector.ts` | The mechanical checks. |
| `src/crew.ts` | Burglar and Night Watch agents, their prompts and fallbacks. |
| `src/casing.ts`, `src/breakin.ts`, `src/delivery.ts` | The three workflows. |
| `src/shift.ts` | The night: boot, heartbeats, jobs in order, patrol for new commits, clock-out. |
| `src/report.ts` | Morning report: facts, Markdown, HTML, webhook. |
| `src/dashboard.ts` + `public/` | The live skyline. Reads the ledger only, so it survives the crew dying. |
| `src/drill.ts` | Keyless pull-the-plug proof anyone can run in a minute. |
| `src/cli.ts` | Commands. |
| `demo/corner-shop/` | A small shop with 100% line coverage, a green gate, and windows left open. |

## Limits we state out loud

- JavaScript and TypeScript packages only.
- "Unprovable" is Tirion's opinion. Those windows are listed, not hidden.
- A killed process repeats the step it was in. Finished steps never run again.
