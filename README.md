# Cat Burglar

[![CI](https://github.com/rohanjain1648/catburglar/actions/workflows/ci.yml/badge.svg)](https://github.com/rohanjain1648/catburglar/actions/workflows/ci.yml)
[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=rohanjain1648_catburglar&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=rohanjain1648_catburglar)

Every night Cat Burglar plants small bugs in your code, one at a time, and checks whether your tests
notice. For each bug that gets past them, Tirion writes a test that catches it, and the crew keeps that
test only after proving it works.

Line coverage tells you a line ran. It doesn't tell you a test would notice if that line were wrong. Cat
Burglar answers the second question and fixes what it finds, while you sleep. (The technique is mutation
testing. It is slow and noisy when people run it by hand, which makes it good night work.)

![The live skyline: one building per source file, one window per planted bug](docs/skyline.png)

*The live dashboard during a real shift on the demo shop. Each building is a source file and each window
is one planted bug: warm light means your tests caught it, red with the sash up means nobody noticed, blue
with a padlock means a new test now catches it. The torch marks the window the crew is working on. This run
used the stand-in locksmith the drill uses, not Tirion.*

## Contents

- [Try the drill](#try-the-drill-two-minutes-no-keys)
- [How a night works](#how-a-night-works)
- [The bugs it plants](#the-bugs-it-plants)
- [Why you can trust a lock](#why-you-can-trust-a-lock)
- [The crew](#the-crew)
- [Set it up for a real night](#set-it-up-for-a-real-night)
- [Configuration](#configuration)
- [Commands](#commands)
- [The morning report](#the-morning-report)
- [The live dashboard](#the-live-dashboard)
- [Surviving the plug](#surviving-the-plug)
- [What it writes](#what-it-writes)
- [What it won't do](#what-it-wont-do)
- [Troubleshooting](#troubleshooting)
- [Working on Cat Burglar](#working-on-cat-burglar)

## Try the drill: two minutes, no keys

You need Node 22.18 or later and git. You don't need Tirion, SonarQube, a GitHub sign-in or an API key.

```sh
git clone https://github.com/rohanjain1648/catburglar.git
cd catburglar
npm ci
node src/cli.ts drill
```

The drill copies the demo shop into a temporary git repository and starts a shift. While the locksmith is
writing a test, the drill kills the whole process tree, as if someone pulled the plug. Then it starts the
shift again, lets it finish, and checks the ledger:

```
Drill uses a stand-in locksmith; it proves recovery, not test writing.
PASS  ledger chain intact
PASS  at least one lock fitted
PASS  finished steps were not repeated
PASS  same workflow key resumed at the in-flight step
PASS  shift clocked out
```

It exits with code 0 only if all five pass, and deletes the temporary repository either way. Node may
first print an `ExperimentalWarning` about SQLite. The crew's memory uses Node's built-in SQLite, and the
warning is harmless.

The drill uses a stand-in locksmith that writes prepared tests, so it proves recovery, not test writing.
CI runs it on Linux and Windows on every push.

## How a night works

A night is a loop over your source files. If the repository has an `origin`, the crew works from
`origin/<base>`, fetched when the shift starts and at every patrol, because that is what its pull requests
are compared with. Otherwise it works from your local base branch. Either way your own branches and your
checkout are never moved.

1. **Choose the order.** With SonarQube set up, files with the lowest line coverage go first, and among
   those the most complex. Without SonarQube, files go in name order.

2. **Case each file** (the `casing` workflow). Parse the file with the TypeScript compiler and list every
   bug that could be planted in it. Drop any bug whose lock is already on the base branch: a lock's file
   name carries the bug's id, so a bug locked on an earlier night isn't planted again. Then choose up to
   `windowsPerFile` of them (default 25). With a model, the Burglar chooses, using SonarQube's numbers and
   its memory of earlier nights. Without one, house rules take the most telling kinds first (boundaries,
   then logic, comparisons, returns and so on) and spread them across every function in the file.

3. **Break in, one window at a time** (the `break-in` workflow).
   - *Plant.* Apply the bug in a scratch worktree and run the room's whole test suite. If a test fails or
     the suite times out, the alarm rang: the window is `caught`. The source goes back as it was either way.
   - *Dossier.* If nothing noticed, the window is `open`. The Burglar writes what a customer would have seen
     and what a test should pin down.
   - *Lock.* Tirion gets the bug, the dossier, the Inspector's rules and, if the room's tests folder has
     one, an existing test to copy the style of. It writes one test at a path it is given.
   - *Inspect.* The Inspector checks the test mechanically (see [below](#why-you-can-trust-a-lock)). A
     rejected test goes back to Tirion once, with the reason.
   - *Evidence.* A test that passes is committed on its own to the file's branch. The window is `locked`.

4. **Deliver** (the `delivery` workflow). When every file has been worked, each branch with at least one
   lock is pushed and gets a pull request. The crew waits for SonarQube to analyse it, then merges it if you
   chose `merge: "auto"` and the quality gate passed, or leaves it for you (the default).

5. **Patrol.** Every `patrolMinutes` (default 10) the crew fetches and checks the base for new commits. If
   there are any, it works through the files they changed.

6. **Clock out.** When `--hours` run out (default 8), or you press Ctrl+C, it writes the morning report and
   clocks out.

An example from the demo shop. `basketTotal` rejects bad quantities with `if (line.quantity < 0 || …)`.
The Burglar turns `<` into `<=`. Every existing test still passes, because none of them buys zero of
anything, so the window is open: a customer with a zero-quantity line would get an error instead of a
total. Tirion writes `demo/corner-shop/test/nightshift/pricing.9f49bbd94a.test.js`, which checks that such a
basket totals 0. The Inspector sees it pass three times on the real code, fail on the planted bug and leave
the suite green, so the window is locked.

### Window states

| State | Meaning |
| --- | --- |
| `dark` | Not tried yet. |
| `caught` | The alarm rang: an existing test failed, or the suite timed out. |
| `open` | Got in and nobody noticed. A lock is being fitted. |
| `locked` | A new test catches it, and the Inspector has proved that. |
| `unprovable` | Tirion says the change can't affect anything anyone could see. |
| `suspicious` | Tirion thinks the original code is wrong. A person must look. |
| `escaped` | No lock passed inspection in two tries, or Tirion failed. |
| `waiting` | Tirion was unavailable (it's tried again when Tirion is back), or the night's lock cap was reached. |

## The bugs it plants

Each planted bug is one small change in one place, found by walking the syntax tree of a `.js`, `.mjs`,
`.cjs`, `.jsx`, `.ts` or `.tsx` file.

| Kind | Change | Example |
| --- | --- | --- |
| boundary | `<` ↔ `<=`, `>` ↔ `>=` | `line.quantity >= 10` → `line.quantity > 10` |
| comparison | `===` ↔ `!==`, `==` ↔ `!=` | `status === "paid"` → `status !== "paid"` |
| arithmetic | `+` ↔ `-`, `*` ↔ `/`, `%` → `*`, `+=` ↔ `-=`, `*=` ↔ `/=`, `++` ↔ `--` | `price * quantity` → `price / quantity` |
| logic | `&&` ↔ `\|\|`, `??` → `&&` | `member && total >= 5000` → `member \|\| total >= 5000` |
| boolean | `true` ↔ `false` | `open: true` → `open: false` |
| number | `0` → `1`, `1` → `0`, any other `n` → `n + 1` | `Math.max(0, total)` → `Math.max(1, total)` |
| negation | remove a `!` | `!Number.isInteger(q)` → `Number.isInteger(q)` |
| return | `return x` → `return undefined` | `return Math.max(0, total)` → `return undefined` |
| statement | remove a call statement | `audit.record(sale);` → `;` |

The crew leaves type annotations, interfaces, type aliases, enums, computed property names, `console.*`
calls and string joins (`"a" + b`) alone.

A bug's id is a short hash of the file, function, kind, original and replacement text, and which occurrence
it is. The line number isn't part of it, so a bug keeps its id when code above it moves.

**Keeping the crew out.** Two comments mark code it must not touch:

```js
// catburglar:off
const RETRY_DELAYS = [100, 200, 400]; // tuning values, not logic
// catburglar:on

// catburglar:skip
function debugDump(state) { /* … */ }
```

Everything between `catburglar:off` and `catburglar:on` is skipped. An `off` with no `on` runs to the end
of the file. `catburglar:skip` directly above a statement skips that statement, and a whole function
counts as one statement.

## Why you can trust a lock

The crew keeps a new test only with mechanical proof, never on an agent's word:

1. it passes on the real code, three times in a row;
2. it fails on the sabotaged code;
3. the whole suite still passes;
4. the only change is one new test file, in the room's test folder. Source code is never changed;
5. the pull request's SonarQube quality gate passed. No verdict means no merge.

The Inspector that checks 1 to 4 has no model in it, on purpose, so it can't be talked round. It turns a
test down when:

- any file other than the one new test changed, or the test isn't at the path it was given;
- it has no assertion (`assert.…`, `assert(…)` or `expect(…)`);
- it uses `.skip`, `.only` or `.todo`, or the `skip:`, `only:` or `todo:` options;
- it uses `child_process`, `fetch(` or `node:net`;
- it reads the source file under test as text, because a test that searches the code for the bug proves
  nothing about behaviour;
- it fails or times out in any of the three runs on the real code. Three runs keep flaky tests out;
- it passes, or times out, on the sabotaged code;
- the room's whole suite fails with it in place.

The Inspector runs each new test with `node --test`, whatever the room's own test command is, so a lock is
always a test that Node's built-in runner can run.

## The crew

| Who | What it is | What it does |
| --- | --- | --- |
| Burglar | Omega agent | Reads SonarQube's numbers and its memory of past nights, picks where to break in, and writes a dossier on each break-in: what a customer would have seen. |
| Locksmith | Tirion, run by Omega as a supervised subagent | Writes the one test that catches the break-in. |
| Inspector | Omega tool steps, no model | Proves or rejects the lock. A rejected lock goes back to the Locksmith once, with the reason. |
| Night Watch | Omega agent | Writes the headline and closing line of the morning report. Every number in the report comes from the ledger; a line with a number that isn't in the facts is thrown away. |

The night runs as three Omega workflows, each saved to disk after every step: casing a file, breaking in
one window, and delivering a file's locks as a pull request.

The Burglar's memory is a SQLite file, `.catburglar/memory.sqlite`, that grows from night to night. The
Night Watch's two lines are checked as strictly as a lock: one line each, at most 120 characters, no links,
no markup, and no number that isn't in the night's facts. If any check fails, house rules write the lines
and the report says so.

Without a model, both the Burglar and the Night Watch follow plain house rules. Everything else works the
same.

## Set it up for a real night

Cat Burglar works on the git repository in the folder you run it from. It isn't published to npm: clone it
once, in a folder of its own, and run its CLI from your project.

```sh
git clone https://github.com/rohanjain1648/catburglar.git ~/catburglar
(cd ~/catburglar && npm ci)
alias catburglar="node ~/catburglar/src/cli.ts"      # PowerShell: function catburglar { node $HOME\catburglar\src\cli.ts @args }
cd ~/code/your-project
```

The rest of this README writes `catburglar` for `node <clone>/src/cli.ts`.

1. **Your project.** A git repository with a `main` branch (or set `base`), a test suite that passes, and
   its dependencies installed in your checkout. The crew's worktrees link to your `node_modules`.
2. **Tirion.** Install the Tirion CLI and sign it in to a model in your own terminal, for example
   `tirion auth login`. If `tirion` isn't on your PATH, set `TIRION_BIN`.
3. **GitHub.** The crew pushes one branch per source file and opens pull requests with the `gh` CLI, so run
   `gh auth login` and make sure the repository has an `origin`. Use gh's own sign-in rather than a
   `GH_TOKEN` variable: before running any program, the crew removes variables whose names end in `TOKEN`,
   `SECRET`, `PASSWORD` or `_KEY`.
4. **SonarQube.** Set `SONAR_HOST_URL` (default `https://sonarcloud.io`), `SONAR_PROJECT_KEY`,
   `SONAR_ORGANIZATION` (for SonarQube Cloud) and `SONAR_TOKEN`. The crew reads coverage and complexity to
   decide where to break in first, and waits for the quality gate on every pull request. Your CI must run a
   SonarQube analysis on pull requests (this repository's [ci.yml](.github/workflows/ci.yml) shows one way):
   the crew waits up to `gateMinutes` for an analysis of the pull request's exact commit, and holds it if
   none comes. With no SonarQube at all, the crew still breaks in and fits locks, but keeps every branch
   local and lists it in the report.
5. **Rooms.** List the packages to work on in `catburglar.config.json` at the repository root. Each room has
   a source folder, the folder new tests go in, and the command that runs its tests:

   ```json
   { "rooms": [{ "id": "shop", "dir": ".", "src": ["src"], "tests": "test/nightshift",
                 "test": { "command": "node", "args": ["--test"] }, "timeoutMs": 60000 }] }
   ```

   Make sure the room's test command also runs the tests folder, so new locks become part of your suite.
   `node --test` with no file arguments finds them on its own. All settings are listed under
   [Configuration](#configuration).
6. **A model (optional).** Set `OMEGA_MODEL` to give the Burglar and the Night Watch a model: `vendor:model`,
   such as `openai:gpt-4o-mini` or `anthropic:<model id>`, with that vendor's usual key variable
   (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and so on). Or set it to `tirion` to use Tirion itself. Without one
   they follow plain house rules, and the report says so.
7. **The environment.** Export the settings in your shell, or keep them in a `.env` file at the root of the
   repository you run the crew in. Every command reads that file when it starts:

   ```sh
   cp ~/catburglar/.env.example .env      # then fill in what you use
   ```

   Blank lines such as `TIRION_BIN=` are ignored, so the copied file is safe to leave half filled in. A
   variable already set in your shell wins over the file. Keep `.env` out of git.
8. **Check.** Run `catburglar doctor`. It checks Node, the config, git and the base branch, runs each room's
   suite on the base branch in a scratch worktree, checks Tirion's sign-in and looks for 2 GB of free disk.
   Any of those failing makes it exit 1. It also warns, without failing, about SonarQube, `SONAR_TOKEN`,
   Tirion's Vortex and GitHub. It never prints a secret.
9. **Go.** Run `catburglar night --hours 8`. This supervises the shift: if the shift dies, it starts it again
   with backoff and carries on where it stopped.
10. **Watch.** In another terminal, run `catburglar dashboard` and open http://127.0.0.1:4747. The dashboard
    only reads the ledger, so it keeps going when the crew stops. If nothing is written for 90 seconds, the
    whole street goes dark until the crew is back.
11. **Morning.** Read `runs/<night>/morning-report.md` or `.html`. Set `MORNING_WEBHOOK_URL` to have it
    posted to Discord or Slack too. `catburglar report` writes it again for the newest night. Merge or close
    the pull requests: a bug is skipped on later nights only once its lock is on the base branch.

Add `.catburglar/` to your `.gitignore`, and `runs/` too unless you want the ledgers in your history.

## Configuration

`catburglar.config.json` lives at the repository root. `rooms` is the only part you need; everything else
has a default.

```json
{
  "base": "main",
  "merge": "hold",
  "rooms": [
    {
      "id": "shop",
      "dir": ".",
      "src": ["src"],
      "tests": "test/nightshift",
      "test": { "command": "node", "args": ["--test"] },
      "timeoutMs": 60000
    }
  ],
  "limits": {
    "windowsPerFile": 25,
    "locksPerNight": 40,
    "locksmithMinutes": 12,
    "gateMinutes": 20,
    "patrolMinutes": 10
  }
}
```

### Rooms

| Field | Meaning |
| --- | --- |
| `id` | A short name. It appears in job names, branch names and pull request titles. |
| `dir` | The package folder, relative to the repository root. |
| `src` | Source folders to break into, relative to `dir`. Every `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts` and `.tsx` file in them, at any depth, is worked. Point it at source only, not at tests or build output. |
| `tests` | Folder for new tests, relative to `dir`. A lock is named `<source name>.<bug id>.test.ts` for a `.ts` source and `.test.js` otherwise. |
| `test` | The command and argument array that runs the room's whole suite, run in `dir`. It is never a shell string. Exit code 0 means green. |
| `timeoutMs` | Time limit for one suite run, in milliseconds. A run that goes over counts as a failure. |

### Everything else

| Field | Default | Meaning |
| --- | --- | --- |
| `base` | `"main"` | The branch the crew works from and patrols. With an `origin`, it reads `origin/<base>`. |
| `merge` | `"hold"` | `"hold"` opens the pull request and leaves it for you. `"auto"` squash-merges it once the quality gate passes. |
| `limits.windowsPerFile` | `25` | The most bugs planted in one file in a night. |
| `limits.locksPerNight` | `40` | The most lock orders (calls to Tirion) in a night. A retry after a rejection counts. When it's reached, the rest are left `waiting` and the report says so. |
| `limits.locksmithMinutes` | `12` | Time limit for one Tirion call. |
| `limits.gateMinutes` | `20` | How long to wait for SonarQube to analyse a pull request. |
| `limits.patrolMinutes` | `10` | Minutes between patrols for new commits. |
| `sonar.host`, `sonar.project`, `sonar.organization` | `https://sonarcloud.io`, none, none | The same as the `SONAR_*` variables, which win. The token only ever comes from `SONAR_TOKEN`. |
| `tirion.command` | `"tirion"` | The Tirion executable. `TIRION_BIN` wins. |
| `tirion.args` | `[]` | Extra arguments, put before the crew's own. |
| `tirion.env` | `{}` | Extra variables for Tirion. |
| `tirionEnv` | `[]` | Names of variables to copy from your environment to Tirion. |
| `model` | none | The crew's model. `OMEGA_MODEL` wins. |
| `webhook` | none | Where to post the morning report. `MORNING_WEBHOOK_URL` wins. The URL carries its own secret, so the variable is the better place for it. |

An invalid file stops the crew at start with a message that names the field, such as
`rooms[0].timeoutMs must be positive`.

### Environment variables

Set these in your shell or in `.env` at the repository root. The shell wins, and blank values are ignored.

| Variable | Used for |
| --- | --- |
| `SONAR_HOST_URL`, `SONAR_PROJECT_KEY`, `SONAR_ORGANIZATION`, `SONAR_TOKEN` | SonarQube. Without `SONAR_PROJECT_KEY` (or `sonar.project`), SonarQube is off. |
| `OMEGA_MODEL` | The crew's model, `vendor:model` or `tirion`, plus the vendor's own key variable. |
| `TIRION_BIN` | Path to Tirion, if it isn't on your PATH. |
| `TIRION_HOME`, `LOCALAPPDATA`, `APPDATA`, `XDG_*`, `TIRION_VORTEX_*` | Passed through to Tirion so it finds its sign-in and settings. |
| `MORNING_WEBHOOK_URL` | Post the morning report to Discord, or to any webhook that takes Slack-style `{"text": …}`. |

Tirion doesn't inherit your environment. It starts from a minimal base, and gets only the variables in the
row above, the names in `tirionEnv` and the values in `tirion.env`.

## Commands

Run every command from the root of the repository you want worked on. In this repository that's
`node src/cli.ts <command>`.

| Command | What it does |
| --- | --- |
| `night [--hours 8] [--once]` | Supervises shifts. It runs `shift` as a child process, and if that dies, starts it again after 5 seconds, doubling the wait each time up to 5 minutes. After 10 deaths in an hour it gives up. |
| `shift [--hours 8] [--once]` | Works one shift in this process, without the supervisor. |
| `dashboard [--port 4747]` | Serves the live dashboard on 127.0.0.1. |
| `report [night]` | Writes the morning report again for a night (the newest if you don't name one), and posts it if a webhook is set. |
| `verify [night]` | Checks a night's ledger hash chain. If the chain is broken, it names the first bad event and exits 1. |
| `drill` | The pull-the-plug drill. No keys needed. |
| `doctor` | Checks the setup. Exits 1 if anything required is missing. |
| `help` | Lists the commands. |

- `--hours` counts from when the night first clocked in, so restarts don't make the night longer.
- `--once` makes one pass over every file, delivers, writes the report and clocks out, with no patrol.
- Nights are named by date, like `2026-12-18`. A second night on the same day is `2026-12-18-2`. If a night
  never clocked out and began less than 24 hours ago, a new shift carries that night on.
- Ctrl+C asks the shift to stop. It finishes the window it's on, writes the morning report and clocks out.
  A second Ctrl+C stops it at once.

## The morning report

The shift writes `runs/<night>/morning-report.md` and `morning-report.html` as it clocks out. The report
opens with the night in one line, for example:

> I broke into your code 25 times last night. Your tests caught 19. Nobody noticed the other 6.

Then come four sections:

- **Needs you.** Pull requests waiting for your approval or held by a failed gate, branches that couldn't be
  delivered and why, windows where Tirion thinks your code is wrong, Tirion still down at clock-out, and a
  ledger that no longer verifies.
- **Locks fitted.** Each file's locks: the line, the change, what a customer would have seen and the test that
  now catches it, plus where the pull request went.
- **What went wrong.** Restarts (when the process stopped, and the step it picked up from), rejected locks
  with the reason, windows left `escaped`, `unprovable`, `waiting` or `open`, every trouble the crew logged,
  and any stretch over an hour when patrols found nothing new.
- **The small print.** Hours worked and hours down, the longest stretch unattended, boots, the ledger's size
  and whether its chain verifies, the crew's model and Tirion's version, and a tried, caught and locked score
  for each file.

The headline and closing line come from the Night Watch or house rules. Every other word is built from the
ledger. The HTML version needs no network, follows light and dark mode, prints cleanly, and has a "Read it
to me" button where the browser can speak.

With `MORNING_WEBHOOK_URL` set, the Markdown is posted too. A report over about 1,900 characters is cut
short with a pointer to the full file. Discord mentions are turned off, so a name in the report can't ping
anyone. If the post fails, the report says why, and never shows the URL.

## The live dashboard

Run `catburglar dashboard` and open http://127.0.0.1:4747.

- Each source file is a building and each planted bug is a window, lit by its state. The key is on the page.
- At the top, a tally: break-ins tried, got in, locks fitted. At the bottom, the newest lines of the shift
  log.
- Click a window, or Tab to the street and move with the arrow keys, Home and End. The panel shows the code
  before and after the change, the dossier, every step the crew took on that window, and the test that
  locked it. Escape closes it.
- Earlier nights are in the menu.
- If nothing is written for 90 seconds, the street goes dark: "The power went out at 02:14. Nothing is
  lost." When the crew comes back, it says which step it carried on from. At clock-out the sun comes up,
  with a link to the morning report.

It's a plain Node HTTP server with no build step, and it reads `runs/` and nothing else, so it keeps going
when the crew dies. It listens on 127.0.0.1, answers only requests addressed to a loopback name (so another
website can't reach it by pointing a hostname at your machine), answers GET only, and sets a strict Content
Security Policy. The page updates through server-sent events.

For scripts, the same data is at `/api/nights`, `/api/night/<night>`, `/api/night/<night>/stream` and
`/report/<night>`.

## Surviving the plug

- Everything that happens goes into `runs/<night>/events.jsonl`, one JSON event per line, flushed to disk
  as it's written. Each event carries the hash of the one before, so an edited ledger is caught. A
  half-written last line from a killed process is cut off on the next start.
- What's done and what's next is worked out from the ledger, never kept only in memory.
- Each workflow runs under a key, such as `<night>/breakin/<job>/<bug id>`, and saves a checkpoint to disk
  (temp file, then rename) before its next step starts. Run it again after a crash and it resumes at the
  step that was in flight. Finished steps never run again, and every step is safe to repeat.
- Work happens in a fresh git worktree for each process, under `.catburglar/wt/`, so your checkout is never
  touched. A Tirion left running by a killed process writes into an abandoned folder, and the next process
  clears out old worktrees when it starts.
- Only one shift runs at a time. `.catburglar/shift.lock` holds the shift's process id and is refreshed every
  30 seconds. A lock that's older than 90 seconds, or whose process has gone, is taken over.
- If Tirion answers "unavailable" three times in a row, the night pauses. Open windows are marked `waiting`,
  the ledger records the outage, and the crew tries Tirion again every 20 minutes. When it answers, the crew
  carries on where it stopped.

The drill proves this end to end by killing a real shift halfway through a lock.

## What it writes

In the repository it works on:

```
runs/
  2026-12-18/
    events.jsonl            the ledger
    shift.log               one readable line per event
    morning-report.md
    morning-report.html
  2026-12-18_breakin_…-1a2b3c4d.json     workflow checkpoints, one per workflow key
.catburglar/
  shift.lock                who's on shift
  wt/                       scratch worktrees, one per process
  memory.sqlite             the Burglar's memory of past nights
  sessions.json             Tirion sessions
  no-hooks/                 an empty hooks folder, so the crew's commits skip your git hooks
```

In git:

- one branch per source file with locks: `nightshift/<night>/<room id>/<path>`, for example
  `nightshift/2026-12-18/corner-shop/demo/corner-shop/src/pricing.js`;
- one commit per lock, holding only the new test file, written by
  `Cat Burglar <night-shift@catburglar.invalid>`, with a message like
  `Test catches boundary bug in basketTotal`;
- one pull request per branch, titled `Cat Burglar: <room id>/<path>`, with a table of its locks: line,
  change, what the user saw, and test.

A ledger line looks like this (hashes shortened):

```json
{"seq":42,"at":"2026-12-18T02:16:40.311Z","kind":"window.closed","data":{"job":"corner-shop/demo/corner-shop/src/pricing.js","window":"9f49bbd94a","try":1,"state":"locked","testFile":"demo/corner-shop/test/nightshift/pricing.9f49bbd94a.test.js"},"prev":"5c1e…","hash":"b07a…"}
```

`hash` is SHA-256 over `seq`, `at`, `kind`, `data` and `prev`. `prev` is the hash of the event before, or 64
zeros for the first. `catburglar verify` checks the chain.

| Event | Written when |
| --- | --- |
| `shift.clocked_in`, `shift.clocked_out` | A shift starts or ends. |
| `shift.heartbeat` | Every minute, and at each file and window, saying what the crew is doing. |
| `workflow.step`, `workflow.resumed` | A workflow step runs, or a workflow picks up after a crash. |
| `job.cased` | A file's windows are chosen. |
| `window.open` | A planted bug got past the tests. |
| `window.dossier` | The Burglar's story is written. |
| `lock.ordered` | Tirion is asked for a test. |
| `lock.rejected` | The Inspector turned a test down, with the reason. |
| `window.closed` | A window reaches its final state. |
| `job.delivered` | A branch was merged, held, or had nothing to deliver. |
| `patrol.idle` | A patrol found no new commits. |
| `locksmith.recovered` | Tirion answers again after an outage. |
| `trouble` | Anything went wrong. |
| `report.filed` | The morning report is written. |

`shift.log` is the same night in plain lines:

```
02:14:07  break-in  pricing.js:7 "<" became "<="
02:16:40  window.closed  corner-shop/demo/corner-shop/src/pricing.js 9f49bbd94a locked
```

## What it won't do

- Change your source code. A lock is one new test file, nothing else.
- Merge anything without a passing quality gate. With the default `merge: "hold"` it never merges: it
  opens the pull request and leaves it for you.
- Hide what went wrong. Escaped windows, outages, rejected locks and anything Tirion thinks is a real bug
  in your code are all in the morning report.
- Work on anything but JavaScript and TypeScript, or write a lock that Node's own test runner can't run.
- Write more locks than `locksPerNight` allows.
- Serve the dashboard beyond your own machine. It listens on 127.0.0.1, answers GET only, and reads
  nothing but `runs/`.
- Hand your secrets around. Programs it runs get your environment minus anything named like a token,
  secret, password or key. Tirion gets only a short list of variables. Tokens and the webhook URL are never
  logged.
- Run your git hooks or sign its commits. Its commits use an empty hooks folder and no signing.

## Troubleshooting

**"A shift is already running".** Another shift holds `.catburglar/shift.lock`. If none is running, wait 90
seconds: a lock that hasn't been refreshed, or whose process has gone, is taken over.

**`Suite (<room>): FAILED` from doctor.** The room's test command must pass on the base branch, in a clean
worktree, within `timeoutMs`. The worktree links your checkout's `node_modules`, so install dependencies
first. A suite that needs uncommitted files fails here too, and so does one that needs a variable whose
name ends in `TOKEN`, `SECRET`, `PASSWORD` or `_KEY`, because the crew removes those before it runs
anything.

**`Tirion: FAILED` from doctor.** `tirion auth status` failed. Sign Tirion in from your own terminal, and set
`TIRION_BIN` if it isn't on your PATH.

**No pull requests.** The crew keeps a branch local when `gh` isn't signed in, there's no `origin`, or
SonarQube isn't configured. It holds a pull request when SonarQube gives no verdict within `gateMinutes`,
which usually means CI doesn't analyse pull requests. "Needs you" in the morning report says which.

**Every window ends `waiting`.** Tirion was unavailable (signed out, or out of allowance) or the night reached
`locksPerNight`. "What went wrong" says which.

**The same bug is tried night after night.** A bug is skipped only once its lock is on the base branch.
Merge the pull request, or close it if you don't want the test.

**The report says house rules wrote it.** Either `OMEGA_MODEL` isn't set, or the Night Watch's lines broke a
rule. A trouble line in the report says which.

**The settings in `.env` aren't used.** The file must be at the root of the repository you run the command
in, and a variable already set in your shell wins over it.

## Working on Cat Burglar

```sh
npm ci
npm test            # every test under test/, with node:test
npm run typecheck   # tsc, no output files
npm run coverage    # lcov for the crew, in coverage/
```

TypeScript runs through Node's type stripping, so there's no build step. Tests use real temporary folders,
real git repositories and a real local HTTP server instead of mocks, and need no network or API key. Read
[AGENTS.md](AGENTS.md) before you change anything, and [docs/DESIGN.md](docs/DESIGN.md) for the reasoning
behind it.

CI ([ci.yml](.github/workflows/ci.yml)) runs on every push to `main` and every pull request: the typecheck,
the tests and the drill on Ubuntu and Windows, then coverage for the crew and the demo shop and a SonarQube
scan that fails the build if the quality gate fails. Every action is pinned to a commit SHA.

This repository's own `catburglar.config.json` has two rooms, the demo shop and Cat Burglar itself, so
`node src/cli.ts night` here breaks into both.

| Path | What's in it |
| --- | --- |
| `src/cli.ts` | The commands and the shift supervisor. |
| `src/shift.ts` | The night: clock-in, file order, patrol, outages, clock-out. |
| `src/casing.ts`, `src/breakin.ts`, `src/delivery.ts` | The three Omega workflows. |
| `src/durable.ts`, `src/steps.ts` | Checkpointed run, resume and replay of a workflow. |
| `src/ledger.ts`, `src/night.ts` | The hash-chained ledger, and the fold that turns it into state. |
| `src/mutants.ts` | Listing and planting bugs, from the TypeScript syntax tree. |
| `src/inspector.ts` | The mechanical checks. |
| `src/crew.ts`, `src/model.ts` | The Burglar and the Night Watch, house rules, and the choice of model. |
| `src/tirion.ts` | Running Tirion headless under Omega's subagent supervisor. |
| `src/sonar.ts` | The SonarQube Web API. |
| `src/worktree.ts`, `src/proc.ts` | Git worktrees and branches; running programs and killing process trees. |
| `src/report.ts` | The morning report. |
| `src/dashboard.ts`, `public/` | The live skyline. |
| `src/doctor.ts`, `src/drill.ts` | Setup checks and the pull-the-plug drill. |
| `src/config.ts` | Reading the config file and the environment. |
| `demo/corner-shop/` | The demo target: pricing, change, stock, refunds and opening hours, with 100% line coverage and tests that never check the edges. |
| `docs/DESIGN.md`, `docs/tasks/` | The design and the ten build tasks. |
| `test/` | One test file per module, plus fixtures. |

## How it was built

Tirion wrote the code for tasks 01 to 07 from `docs/tasks/`, and the first draft of task 08. Claude Code
planned, wrote those specs and reviewed. When Tirion's model allowance ran out, Claude Code finished
task 08 and wrote tasks 09 and 10.

## License

Apache 2.0. See [LICENSE](LICENSE).
