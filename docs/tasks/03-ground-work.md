# Task 03: processes, git worktrees and the Inspector

Read `AGENTS.md` and `docs/DESIGN.md` first. Create `src/proc.ts`, `src/worktree.ts`, `src/inspector.ts` and their tests. Create nothing else.

## `src/proc.ts`
```ts
export interface ProcResult { code: number | null; stdout: string; stderr: string; timedOut: boolean; durationMs: number }
export function runProgram(command: string, args: readonly string[], options: { cwd: string; timeoutMs?: number; env?: Record<string, string>; input?: string; maxOutput?: number }): Promise<ProcResult>
```
Never rejects for a non-zero exit; rejects only when the program can't be started. `command: "node"` means `process.execPath`. Default timeout 60 s. On timeout kill the
whole tree (Windows: `taskkill /pid N /T /F`; elsewhere start detached and kill the process group). Keep only the last `maxOutput` characters of each stream (default 20,000).
`env` is merged over a copy of `process.env` with every variable whose name matches `/(TOKEN|SECRET|PASSWORD|API_KEY|_KEY)$/i` removed, plus `NODE_TEST_CONTEXT` removed
(otherwise `node --test` inside a test run reports to its parent). Planted bugs can loop forever and tests run unreviewed code, so the timeout and the missing secrets both matter.

## `src/worktree.ts`
```ts
export class Worktree {
  static create(repo: string, home: string, baseRef: string): Promise<Worktree>  // git worktree add --detach <home>/wt/<random> <baseRef>
  readonly path: string
  checkout(ref: string): Promise<void>              // detached, hard reset, clean -fdx but keep node_modules links
  reset(): Promise<void>                            // back to HEAD, untracked files gone
  changes(): Promise<{ path: string; status: string }[]>  // git status --porcelain=v1 -z --untracked-files=all; forward slashes
  commitFile(path: string, message: string, branch: string): Promise<string>  // commits exactly that file on top of HEAD, moves `branch` there, returns the commit id
  remove(): Promise<void>
}
export function branchExists(repo: string, branch: string): Promise<boolean>
export function fileOnBranch(repo: string, branch: string, path: string): Promise<boolean>
export function removeStaleWorktrees(repo: string, home: string): Promise<void>   // best effort; an undeletable folder is left alone
export function changedFiles(repo: string, from: string, to: string): Promise<string[]>
export function headOf(repo: string, ref: string): Promise<string>
```
- The user's own checkout, index and current branch are never touched. `commitFile` works on detached HEAD, then `git branch -f <branch> HEAD`. It refuses when anything but `path` is changed.
- For each `node_modules` folder in the repo root and in the rooms (argument `links: string[]` of repo-relative folders on `create`), link it into the worktree with a junction on Windows and a
  directory symlink elsewhere. Removing a worktree must unlink these first: never delete through a link. Test that explicitly.
- Pass `-c core.autocrlf=false -c commit.gpgsign=false -c core.hooksPath=` (an empty folder) on commits. Author: `Cat Burglar <night-shift@catburglar.invalid>`.

## `src/inspector.ts`
```ts
export interface Room { id: string; dir: string; src: string[]; tests: string; test: { command: string; args: string[] }; timeoutMs: number }  // tests: folder for new tests, relative to dir
export type Verdict = { passed: true } | { passed: false; reason: string }
export function soundAlarm(root: string, room: Room): Promise<{ rang: boolean; how: "failed" | "timeout" | "quiet"; output: string }>  // runs the room's whole suite
export function inspectLock(input: { tree: Worktree; room: Room; mutant: Mutant; testFile: string }): Promise<Verdict>   // testFile repo-relative
```
`inspectLock`, in this order, stopping at the first failure with a reason the Locksmith can act on (include the last 1,500 characters of output where a run failed):
1. The only change in the worktree is `testFile`, added. Otherwise: `Changed files it must not touch: ...`. Missing: `No test was written at ...`.
2. The file has at least one assertion and none of `.skip`, `.only`, `.todo`, `skip:`, `only:`, `todo:`. It doesn't read the source as text (`readFile*` together with the mutant's file name) and has no `child_process`, `fetch(` or `node:net`.
3. On the real code, the test file alone passes three times: `node --test <testFile>`.
4. With the bug planted, the test file alone fails by an assertion or a thrown error, not by a timeout. Put the original file back whatever happens.
5. On the real code, the room's whole suite passes.
After any outcome the source file is byte-identical to how it was. Tests use a real temp git repo with a small package and real `node --test` runs; cover every rejection reason.
