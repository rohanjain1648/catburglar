import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { platform } from "node:os";
import { runProgram } from "./proc.ts";

async function git(repo: string, args: string[], allowFailure = false): Promise<string> {
  const result = await runProgram("git", args, { cwd: repo, timeoutMs: 60_000 });
  if (!allowFailure && (result.code !== 0 || result.timedOut)) throw new Error(result.stderr || `git ${args[0]} failed`);
  return result.stdout;
}

function repoPath(value: string): string { return value.split(sep).join("/"); }

export class Worktree {
  readonly path: string;
  private readonly repo: string;
  private readonly links: string[];
  private readonly home: string;

  private constructor(repo: string, home: string, path: string, links: string[]) {
    this.repo = repo;
    this.home = home;
    this.path = path;
    this.links = links;
  }

  static async create(repo: string, home: string, baseRef: string, links: string[] = []): Promise<Worktree> {
    const root = resolve(repo);
    const resolvedHome = resolve(home);
    const hookFolder = join(resolvedHome, "no-hooks");
    mkdirSync(hookFolder, { recursive: true });
    const folder = join(resolvedHome, "wt", randomBytes(8).toString("hex"));
    mkdirSync(dirname(folder), { recursive: true });
    await git(root, ["worktree", "add", "--detach", folder, baseRef]);
    const targets = ["", ...links];
    const made: string[] = [];
    try {
      for (const item of targets) {
        const source = join(root, item, "node_modules");
        if (!existsSync(source)) continue;
        const destination = join(folder, item, "node_modules");
        mkdirSync(dirname(destination), { recursive: true });
        symlinkSync(source, destination, platform() === "win32" ? "junction" : "dir");
        made.push(destination);
      }
    } catch (error) {
      for (const link of made) unlinkSync(link);
      await git(root, ["worktree", "remove", "--force", folder], true);
      throw error;
    }
    return new Worktree(root, resolvedHome, folder, made);
  }

  async checkout(ref: string): Promise<void> {
    await git(this.path, ["checkout", "--detach", "--force", ref]);
    await git(this.path, ["reset", "--hard", ref]);
    await git(this.path, ["clean", "-fdx", "-e", "node_modules/"]);
  }

  async reset(): Promise<void> {
    await git(this.path, ["reset", "--hard", "HEAD"]);
    await git(this.path, ["clean", "-fdx", "-e", "node_modules/"]);
  }

  async changes(): Promise<{ path: string; status: string }[]> {
    const raw = await git(this.path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    const entries = raw.split("\0").filter(Boolean);
    const changes: { path: string; status: string }[] = [];
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index]!;
      const status = entry.slice(0, 2);
      const path = entry.slice(3);
      if (status.includes("R") || status.includes("C")) index++;
      const normalized = repoPath(path);
      if (!normalized.split("/").includes("node_modules")) changes.push({ path: normalized, status });
    }
    return changes;
  }

  async commitFile(path: string, message: string, branch: string): Promise<string> {
    const normalized = repoPath(path);
    const changes = await this.changes();
    if (changes.some((item) => item.path !== normalized)) {
      const changed = changes.filter((item) => item.path !== normalized).map((item) => item.path).join(", ");
      throw new Error(`Changed files it must not touch: ${changed}`);
    }
    if (!changes.some((item) => item.path === normalized)) throw new Error(`No changes to commit at ${normalized}`);
    const gitConfigArgs = ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", "-c", `core.hooksPath=${join(this.home, "no-hooks")}`];
    await git(this.path, [...gitConfigArgs, "add", "--", normalized]);
    const staged = await git(this.path, ["diff", "--cached", "--name-only", "-z"]);
    const stagedFiles = staged.split("\0").filter(Boolean);
    if (stagedFiles.length !== 1 || stagedFiles[0] !== normalized) throw new Error("Commit must contain exactly the requested file");
    const env = {
      GIT_AUTHOR_NAME: "Cat Burglar",
      GIT_AUTHOR_EMAIL: "night-shift@catburglar.invalid",
      GIT_COMMITTER_NAME: "Cat Burglar",
      GIT_COMMITTER_EMAIL: "night-shift@catburglar.invalid",
    };
    const result = await runProgram("git", [...gitConfigArgs, "commit", "-m", message], { cwd: this.path, env });
    if (result.code !== 0) throw new Error(result.stderr || "git commit failed");
    const head = (await git(this.path, ["rev-parse", "HEAD"])).trim();
    await git(this.path, ["branch", "-f", branch, "HEAD"]);
    return head;
  }

  async remove(): Promise<void> {
    for (const link of this.links) {
      if (lstatExists(link)) unlinkSync(link);
    }
    await git(this.repo, ["worktree", "remove", "--force", this.path]);
  }
}

function lstatExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function removeNodeModulesLinks(folder: string): void {
  if (!lstatExists(folder)) return;
  const info = lstatSync(folder);
  if (!info.isDirectory()) return;
  for (const name of readdirSync(folder)) {
    const child = join(folder, name);
    const childInfo = lstatSync(child);
    if (name === "node_modules" && childInfo.isSymbolicLink()) {
      unlinkSync(child);
      continue;
    }
    if (childInfo.isDirectory() && !childInfo.isSymbolicLink()) removeNodeModulesLinks(child);
  }
}

async function removeStaleFolder(repo: string, folder: string): Promise<void> {
  try {
    removeNodeModulesLinks(folder);
    const result = await runProgram("git", ["worktree", "remove", "--force", folder], { cwd: repo, timeoutMs: 60_000 });
    if (result.code !== 0) rmSync(folder, { recursive: true, force: true });
  } catch {
    // Best effort: a folder Windows still holds open is left for the next night.
    return;
  }
}

export async function branchExists(repo: string, branch: string): Promise<boolean> {
  const result = await runProgram("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: repo });
  return result.code === 0;
}
export async function fileOnBranch(repo: string, branch: string, path: string): Promise<boolean> {
  const result = await runProgram("git", ["cat-file", "-e", `${branch}:${repoPath(path)}`], { cwd: repo });
  return result.code === 0;
}
export async function removeStaleWorktrees(repo: string, home: string): Promise<void> {
  const root = join(home, "wt");
  if (!existsSync(root)) return;
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    await removeStaleFolder(repo, path);
  }
  await git(repo, ["worktree", "prune"], true);
}
export async function changedFiles(repo: string, from: string, to: string): Promise<string[]> {
  return (await git(repo, ["diff", "--name-only", "-z", from, to])).split("\0").filter(Boolean).map(repoPath);
}
// A fetch moves origin's copy of the base, never your branch, so the crew reads the base from there when it
// can. That is also what its pull requests will be compared with.
export async function baseRef(repo: string, base: string): Promise<string> {
  const remote = `refs/remotes/origin/${base}`;
  const result = await runProgram("git", ["show-ref", "--verify", "--quiet", remote], { cwd: repo });
  return result.code === 0 ? remote : base;
}
export async function fetchOrigin(repo: string): Promise<void> {
  const remote = await runProgram("git", ["remote", "get-url", "origin"], { cwd: repo });
  if (remote.code !== 0) return;
  // Nobody is there at night to answer a password prompt; a failed fetch leaves the last one in place.
  await runProgram("git", ["fetch", "origin"], { cwd: repo, timeoutMs: 60_000, env: { GIT_TERMINAL_PROMPT: "0" } });
}
export async function headOf(repo: string, ref: string): Promise<string> {
  return (await git(repo, ["rev-parse", ref])).trim();
}

