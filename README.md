# Cat Burglar

Every night Cat Burglar plants small bugs in your code, one at a time, and checks whether your tests
notice. For each bug that gets past them, Tirion writes a test that catches it, and the crew keeps that
test only after proving it works.

Line coverage tells you a line ran. It doesn't tell you a test would notice if that line were wrong. Cat
Burglar answers the second question and fixes what it finds, while you sleep.

![The live skyline: one building per source file, one window per planted bug](docs/skyline.png)

*The live dashboard during a real shift on the demo shop. Each building is a source file and each window
is one planted bug: warm light means your tests caught it, red with the sash up means nobody noticed, blue
with a padlock means a new test now catches it. The torch marks the window the crew is working on. This run
used the stand-in locksmith the drill uses, not Tirion.*

## Try the drill: one minute, no keys

You need Node 22.18 or later and git.

```sh
git clone https://github.com/rohanjain1648/catburglar.git
cd catburglar
npm ci
node src/cli.ts drill
```

The drill copies the demo shop into a temporary repository and starts a shift. While the locksmith is
writing a test, the drill kills the whole process tree, as if someone pulled the plug. Then it starts
the shift again and checks the ledger:

```
PASS  ledger chain intact
PASS  at least one lock fitted
PASS  finished steps were not repeated
PASS  same workflow key resumed at the in-flight step
PASS  shift clocked out
```

The drill uses a stand-in locksmith that writes prepared tests, so it proves recovery, not test writing.

## Set it up for a real night

1. **Tirion.** Install the Tirion CLI and sign it in to a model in your own terminal, for example
   `tirion auth login`. If `tirion` isn't on your PATH, set `TIRION_BIN`.
2. **GitHub.** The crew pushes one branch per source file and opens pull requests with the `gh` CLI, so
   run `gh auth login` and make sure the repository has an `origin`.
3. **SonarQube.** Copy `.env.example` to `.env` and fill in `SONAR_HOST_URL`, `SONAR_ORGANIZATION`,
   `SONAR_PROJECT_KEY` and `SONAR_TOKEN`. The crew reads coverage and complexity from SonarQube to decide
   where to break in first, and waits for the quality gate on every pull request.
4. **Rooms.** List the packages to work on in `catburglar.config.json`. Each room has a source folder, the
   folder new tests go in, and the command that runs its tests:

   ```json
   { "rooms": [{ "id": "shop", "dir": ".", "src": ["src"], "tests": "test/nightshift",
                 "test": { "command": "node", "args": ["--test"] }, "timeoutMs": 60000 }] }
   ```

   Optional settings: `limits` (`windowsPerFile`, `locksPerNight`, `locksmithMinutes`, `gateMinutes`,
   `patrolMinutes`), `merge` (`"hold"`, the default, or `"auto"`), and `base` (default `main`).
5. **Check.** Run `node src/cli.ts doctor`. It runs each room's suite on the base branch in a scratch
   worktree, checks Tirion, git, GitHub and SonarQube, and says what's missing. It never prints a secret.
6. **Go.** Run `node src/cli.ts night --hours 8`. This supervises the shift: if the shift dies, it starts
   it again with backoff and carries on where it stopped.
7. **Watch.** In another terminal, run `node src/cli.ts dashboard` and open http://127.0.0.1:4747. The
   dashboard only reads the ledger, so it keeps going when the crew stops. If nothing is written for 90
   seconds, the whole street goes dark until the crew is back.
8. **Morning.** Read `runs/<night>/morning-report.md` or `.html`. Set `MORNING_WEBHOOK_URL` to have it
   posted to Discord or Slack too. `node src/cli.ts report` writes it again for the newest night.

Other commands: `shift` works one shift without the supervisor, and `verify` checks a night's ledger chain.

Set `OMEGA_MODEL` to give the Burglar and the Night Watch a model (a provider model id, or `tirion` to
use Tirion itself). Without one they follow plain house rules, and the report says so.

## The crew

| Who | What it is | What it does |
| --- | --- | --- |
| Burglar | Omega agent | Reads SonarQube's numbers and its memory of past nights, picks where to break in, and writes a dossier on each break-in: what a customer would have seen. |
| Locksmith | Tirion, run by Omega as a supervised subagent | Writes the one test that catches the break-in. |
| Inspector | Omega tool steps, no model | Proves or rejects the lock. A rejected lock goes back to the Locksmith once, with the reason. |
| Night Watch | Omega agent | Writes the headline and closing line of the morning report. Every number in the report comes from the ledger; a line with a number that isn't in the facts is thrown away. |

The night runs as three Omega workflows, each saved to disk after every step: casing a file, breaking in
one window, and delivering a file's locks as a pull request.

## Why you can trust a lock

The crew keeps a new test only with mechanical proof, never on an agent's word:

1. it passes on the real code, three times in a row;
2. it fails on the sabotaged code;
3. the whole suite still passes;
4. the only change is one new test file, in the room's test folder. Source code is never changed;
5. the pull request's SonarQube quality gate passed. No verdict means no merge.

The Inspector that checks 1 to 4 has no model in it, on purpose, so it can't be talked round.

## How the plug test works

- Everything that happens goes into `runs/<night>/events.jsonl`, one JSON event per line. Each event
  carries the hash of the one before, so an edited ledger is caught. A half-written last line from a
  killed process is cut off on the next start.
- What's done and what's next is worked out from the ledger, never kept only in memory.
- Each workflow saves a checkpoint to disk before its next step starts. Run it again after a crash and it
  resumes at the step that was in flight. Finished steps never run again, and every step is safe to
  repeat.
- Work happens in a fresh git worktree for each process, so your checkout is never touched.

The drill proves this end to end by killing a real shift halfway through a lock.

## What it won't do

- Change your source code. A lock is one new test file, nothing else.
- Merge anything without a passing quality gate. With the default `merge: "hold"` it never merges: it
  opens the pull request and leaves it for you.
- Hide what went wrong. Escaped windows, outages, rejected locks and anything Tirion thinks is a real bug
  in your code are all in the morning report.
- Work on anything but JavaScript and TypeScript.
- Write more locks than `locksPerNight` allows.
- Serve the dashboard beyond your own machine. It listens on 127.0.0.1, answers GET only, and reads
  nothing but `runs/`.

## How it was built

Tirion wrote the code for tasks 01 to 07 from `docs/tasks/`, and the first draft of task 08. Claude Code
planned, wrote those specs and reviewed. When Tirion's model allowance ran out, Claude Code finished
task 08 and wrote tasks 09 and 10.

## License

Apache 2.0. See [LICENSE](LICENSE).
