import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "clean-up.sh");
const made: string[] = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
const commit = (cwd: string, file: string) => {
  writeFileSync(join(cwd, file), file);
  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "-m", file);
};

// A repo with: a branch rebase-merged into main, a branch with work not in main, and a worktree of each kind.
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "clean-up-test-"));
  made.push(dir);
  const root = join(dir, "repo");
  git(dir, "init", "-q", "-b", "main", "repo");
  commit(root, "a");
  git(root, "checkout", "-q", "-b", "merged");
  commit(root, "b");
  git(root, "checkout", "-q", "main");
  commit(root, "c");
  git(root, "cherry-pick", "merged"); // the same patch under another commit id, as a rebase-merge leaves it
  git(root, "checkout", "-q", "-b", "unmerged");
  commit(root, "d");
  git(root, "checkout", "-q", "main");
  git(root, "worktree", "add", "-q", "-b", "wt-merged", join(dir, "wt-merged"), "main");
  git(root, "worktree", "add", "-q", "-b", "wt-dirty", join(dir, "wt-dirty"), "main");
  writeFileSync(join(dir, "wt-dirty", "x"), "x");
  return root;
}

test("says done only for what's all in the default branch and clean", () => {
  const root = repo();
  const out = spawnSync("bash", [SCRIPT, root], { encoding: "utf8", env: { ...process.env, CLEAN_UP_REMOTE: "0", PATH: process.env.PATH ?? "" } }).stdout;
  assert.match(out, /- done: `merged`: all in `main`/);
  assert.match(out, /- keep: `unmerged`: has commits not in `main`/);
  assert.match(out, /- done: `.*wt-merged` \(wt-merged\): clean, all in `main`/);
  assert.match(out, /- keep: `.*wt-dirty` \(wt-dirty\): 1 uncommitted change/);
});

test("changes nothing", () => {
  const root = repo();
  const before = git(root, "for-each-ref") + git(root, "worktree", "list");
  spawnSync("bash", [SCRIPT, root], { env: { ...process.env, CLEAN_UP_REMOTE: "0" } });
  assert.equal(git(root, "for-each-ref") + git(root, "worktree", "list"), before);
});

test("asks GitHub for the repo's pull requests once, not once per branch, and reads a squash-merged branch from it", () => {
  const root = repo();
  git(root, "checkout", "-q", "-b", "squashed");
  commit(root, "e");
  git(root, "checkout", "-q", "main");
  const bin = mkdtempSync(join(tmpdir(), "clean-up-gh-"));
  made.push(bin);
  const log = join(bin, "calls");
  // A fake gh: logs each call and answers every pull request's state and branch, as the script asks for them.
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$*" >> "${log}"\nprintf 'MERGED squashed\\nOPEN unmerged\\n'\n`, { mode: 0o755 });
  const out = spawnSync("bash", [SCRIPT, root], { encoding: "utf8", env: { ...process.env, CLEAN_UP_REMOTE: "0", PATH: `${bin}:${process.env.PATH}` } }).stdout;
  assert.match(out, /- done: `squashed`: all in `main`/);
  assert.match(out, /- keep: `unmerged`: has commits not in `main`/);
  const calls = execFileSync("cat", [log], { encoding: "utf8" }).trim().split("\n").filter((l) => l.startsWith("pr list"));
  assert.equal(calls.length, 1);
});

test("a worktree of a repo with submodules is removed with --force, which git needs there", () => {
  const root = repo();
  // A submodule entry in the index is enough for git to refuse a plain `worktree remove`.
  git(root, "update-index", "--add", "--cacheinfo", `160000,${git(root, "rev-parse", "HEAD").trim()},sub`);
  git(root, "commit", "-q", "-m", "sub");
  const wt = join(root, "..", "wt-sub");
  git(root, "worktree", "add", "-q", "-b", "wt-sub", wt, "main");
  const out = spawnSync("bash", [SCRIPT, root], { encoding: "utf8", env: { ...process.env, CLEAN_UP_REMOTE: "0", PATH: process.env.PATH ?? "" } }).stdout;
  const line = out.split("\n").find((l) => l.includes("(wt-sub)")) ?? "";
  assert.match(line, /worktree remove --force /);
  const command = line.match(/: `(git [^`]*)`$/)?.[1] ?? "";
  assert.equal(spawnSync("bash", ["-c", command], { encoding: "utf8" }).status, 0, `the printed command fails: ${command}`);
  assert.doesNotMatch(out.split("\n").find((l) => l.includes("(wt-merged)")) ?? "", /--force/);
});
