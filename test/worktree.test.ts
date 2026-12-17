import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { Worktree, branchExists, changedFiles, fileOnBranch, headOf, removeStaleWorktrees } from "../src/worktree.ts";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function repository(): string {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  git(root, "init");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "user.name", "Test");
  writeFileSync(join(root, "source.txt"), "original\n");
  git(root, "add", "source.txt");
  git(root, "commit", "-m", "initial");
  return root;
}

test("creates, commits one file, reports paths, and removes links before worktree", async () => {
  const repo = repository();
  const home = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    mkdirSync(join(repo, "node_modules"));
    writeFileSync(join(repo, "node_modules", "keep.txt"), "safe");
    git(repo, "config", "core.autocrlf", "true");
    const tree = await Worktree.create(repo, home, "HEAD");
    assert.equal(readFileSync(join(tree.path, "node_modules", "keep.txt"), "utf8"), "safe");
    writeFileSync(join(tree.path, "new.test.ts"), "test\n");
    assert.deepEqual(await tree.changes(), [{ path: "new.test.ts", status: "??" }]);
    const id = await tree.commitFile("new.test.ts", "lock", "job-branch");
    assert.equal(await headOf(repo, "job-branch"), id);
    assert.equal(await fileOnBranch(repo, "job-branch", "new.test.ts"), true);
    assert.equal(execFileSync("git", ["show", "job-branch:new.test.ts"], { cwd: repo, encoding: "utf8" }), "test\n");
    assert.equal(await branchExists(repo, "job-branch"), true);
    await tree.remove();
    assert.equal(existsSync(join(repo, "node_modules", "keep.txt")), true);
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});

test("reports the new path of a rename and skips the old path field", async () => {
  const repo = repository(); const home = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const tree = await Worktree.create(repo, home, "HEAD");
    git(tree.path, "mv", "source.txt", "renamed.txt");
    assert.deepEqual(await tree.changes(), [{ path: "renamed.txt", status: "R " }]);
    await tree.remove();
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});

test("removes a still-registered stale worktree without following its node_modules link", async () => {
  const repo = repository(); const home = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    mkdirSync(join(repo, "node_modules"));
    writeFileSync(join(repo, "node_modules", "keep.txt"), "safe");
    const tree = await Worktree.create(repo, home, "HEAD");
    const stalePath = tree.path;
    await removeStaleWorktrees(repo, home);
    assert.equal(existsSync(stalePath), false);
    assert.equal(git(repo, "worktree", "list", "--porcelain").includes(stalePath), false);
    assert.equal(readFileSync(join(repo, "node_modules", "keep.txt"), "utf8"), "safe");
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});

test("refuses unrelated changes and supports reset and diff helpers", async () => {
  const repo = repository();
  const home = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const tree = await Worktree.create(repo, home, "HEAD");
    writeFileSync(join(tree.path, "source.txt"), "changed\n");
    await assert.rejects(tree.commitFile("other.txt", "bad", "bad-branch"), /Changed files it must not touch/);
    await tree.reset();
    assert.equal((await tree.changes()).length, 0);
    writeFileSync(join(tree.path, "new.txt"), "new\n");
    git(tree.path, "add", "new.txt"); git(tree.path, "commit", "-m", "new");
    assert.deepEqual(await changedFiles(repo, "HEAD", "HEAD"), []);
    await tree.remove();
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});
