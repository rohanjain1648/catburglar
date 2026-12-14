# Task 07: the shift, the command line and the drill

Read `AGENTS.md`, `docs/DESIGN.md` and everything in `src/`. Create `src/shift.ts`, `src/cli.ts`, `src/drill.ts`, `src/doctor.ts`, `catburglar.config.json`, `.env.example` and tests.

## `src/shift.ts`: `workShift(options): Promise<NightView>`
1. **Clock in.** One shift per repo: `.catburglar/shift.lock` holds pid and time, touched every 30 s; a lock whose pid is dead, or that wasn't touched for 90 s, is stale. If the newest night has no `shift.clocked_out` and started less than 24 h ago, carry on with it, otherwise start `runs/<YYYY-MM-DD>`
   (local date; add `-2`, `-3` if taken). Open the ledger, append `shift.clocked_in`, remove stale worktrees, make a fresh one.
2. **Work.** For each room and source file, in order of SonarQube intel (least covered, then most complex, then path): case, break in window by window, deliver. All progress comes from the folded ledger, so after a restart finished jobs and windows are skipped without running anything.
3. **Stop hiring when Tirion is down.** After 3 `unavailable` in a row, stop ordering locks (open windows close as `waiting`), append `trouble`, and try one order again every 20 minutes. `locksPerNight` is a hard cap with its own `trouble`.
4. **Patrol.** When everything is done, look for new commits on base (`git fetch` when there is a remote) every `patrolMinutes`, retry `waiting` windows, and take on changed files as new jobs (`<job>@<short commit>`). Never invent work to fill time: an idle night says it was idle.
5. **Clock out** at `startedAt + hours`, after the step in hand, or on the first SIGINT/SIGTERM. A second SIGINT exits at once. `--once` clocks out when the work is done instead of patrolling. Then write the report (import `fileReport` from `src/report.ts`; that module comes in the next task, so accept it as an option here) and append `shift.clocked_out`.

Heartbeat every 60 s with what it's doing. Also write each event as one readable line to `runs/<night>/shift.log`, local time first:
`03:12:40  break-in  step 4 of 7 (lock)  pricing.js:14 ">=" became ">"`. One failing job never ends the night: append `trouble` and go on.

## `src/cli.ts` (shebang; `node:util` `parseArgs`)
- `night [--hours 8] [--once]`: a small parent that runs `shift` as a child and starts it again if it dies (wait 5 s, doubling to 5 min; give up after 10 deaths in an hour). For the demo, people kill it all and run the same command again.
- `shift [--hours 8] [--once]`, `dashboard [--port 4747]`, `report [night]`, `verify [night]` (check the ledger's chain), `drill`, `doctor`, `help`.
`dashboard` and `report` modules come later: load them with dynamic `import()`.

## `src/doctor.ts`
Checks with a fix for each failure: Node version; git repo with the base branch; clean config; each room's suite passes on base; Tirion starts and is signed in (`auth status`); Vortex ready (`vortex status`); SonarQube project readable and main's gate; `gh auth status` and an `origin` remote; 2 GB free disk. Exit 1 if a needed check fails; SonarQube, Vortex
and GitHub are warnings that say what the night can't do without them. Never print a secret.

## `src/drill.ts`: pull the plug, keyless
Copies `demo/corner-shop` to a temp git repo, starts a real `shift --once` child there with a stand-in locksmith (a script in `test/fixtures/` that writes prepared tests for the shop's functions), waits until a `workflow.step` for `plant` shows a lock being worked on, kills the process tree with SIGKILL, starts the same command again, and waits for clock-out.
Then it proves from the ledger: the chain is intact; at least one lock was fitted; no step that finished before the kill ran again; it resumed the same key at the step in flight. Print one short line per proof and exit 1 if any fails. The output says the locksmith is a stand-in: it proves the recovery, not the test writing.

`catburglar.config.json`: rooms `corner-shop` (`demo/corner-shop`, src `["src"]`, tests `test/nightshift`, `node --test`) and `catburglar` itself (`.`, src `["src"]`, tests `test/nightshift`, `node --test "test/**/*.test.ts"`).
`.env.example`: every variable from `src/config.ts`, each with a one-line comment, no values that look real.
