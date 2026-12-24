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
