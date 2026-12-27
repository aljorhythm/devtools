import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SCRIPT = join(import.meta.dirname, "pull-base.sh");
const tmp = mkdtempSync(join(tmpdir(), "pull-base-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

// A stand-in gh: the default branch is main, and the branch's PR targets $PR_BASE (no PR when it's empty).
writeFileSync(join(tmp, "gh"), `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo main ;;
  "pr view") [ -n "$PR_BASE" ] && echo "$PR_BASE" || exit 1 ;;
  *) echo "fake gh: unexpected $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });

// git with a fixed identity and none of the machine's config.
const env = {
  ...process.env, PATH: `${tmp}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: "pipe" }).trim();
const commit = (cwd: string, file: string, text: string) => {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", `change ${file}`);
};

// A bare repo as origin, a clone on branch `feat` with one commit of its own, and `land`: someone else's commit
// pushed to a branch of origin, which the clone hasn't fetched.
let n = 0;
function world() {
  const dir = join(tmp, `world-${n++}`), origin = join(dir, "origin.git"), work = join(dir, "work"), other = join(dir, "other");
  git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  git(tmp, "clone", "-q", origin, other);
  commit(other, "app.txt", "one\n");
  git(other, "push", "-q", "origin", "HEAD:main", "HEAD:release");
  git(tmp, "clone", "-q", origin, work);
  git(work, "checkout", "-q", "-b", "feat");
  commit(work, "feature.txt", "mine\n");
  const land = (file: string, text: string, branch = "main") => {
    git(other, "checkout", "-q", "-B", branch, `origin/${branch}`);
    commit(other, file, text);
    git(other, "push", "-q", "origin", branch);
    return git(other, "rev-parse", "HEAD");
  };
  const pull = (prBase = "") => spawnSync("bash", [SCRIPT], { cwd: work, encoding: "utf8", env: { ...env, PR_BASE: prBase } });
  return { work, land, pull };
}

test("on the default branch: exit 2, nothing done", () => {
  const { work, pull } = world();
  git(work, "checkout", "-q", "main");
  const out = pull();
  assert.equal(out.status, 2);
  assert.equal(out.stderr, "✗ on 'main': switch to the branch you're editing\n");
});

test("nothing landed since the branch was based: says so and leaves the branch as it is", () => {
  const { work, pull } = world();
  const before = git(work, "rev-parse", "HEAD");
  const out = pull();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, "▸ already on the latest origin/main\n");
  assert.equal(git(work, "rev-parse", "HEAD"), before);
});

test("behind, with a skill change among the commits: lists both, rebases, keeps uncommitted work", () => {
  const { work, land, pull } = world();
  const old = git(work, "rev-parse", "--short=7", "main");
  const first = land("app.txt", "two\n"), second = land("skills/x/SKILL.md", "how\n");
  writeFileSync(join(work, "feature.txt"), "mine, edited\n");
  const out = pull();
  assert.equal(out.status, 0, out.stderr);
  const lines = out.stdout.split("\n");
  assert.deepEqual(lines.slice(0, 4), [
    "▸ 2 commit(s) landed on main since this branch was based:",
    `    ${git(work, "rev-parse", "--short", second)} change skills/x/SKILL.md`,
    `    ${git(work, "rev-parse", "--short", first)} change app.txt`,
    `▸ skills and docs that changed (read before editing: git diff ${old} origin/main -- <file>):`,
  ]);
  assert.match(lines[4] ?? "", /^ {5}skills\/x\/SKILL\.md \| 1 \+$/);
  assert.equal(lines.at(-2), "▸ rebased feat onto origin/main");
  assert.equal(git(work, "rev-parse", "HEAD~1"), second);
  assert.equal(git(work, "log", "-1", "--format=%s"), "change feature.txt");
  assert.equal(readFileSync(join(work, "feature.txt"), "utf8"), "mine, edited\n");
});

test("behind, with only code changes: says there's nothing to read first", () => {
  const { land, pull } = world();
  land("app.txt", "two\n");
  assert.match(pull().stdout, /^▸ 1 commit\(s\) landed on main [^\n]*\n {4}[0-9a-f]+ change app\.txt\n▸ no skill or doc changes among them\n▸ rebased feat onto origin\/main\n$/);
});

test("the PR targets another branch: rebases onto that one", () => {
  const { work, land, pull } = world();
  land("app.txt", "on main\n");
  const released = land("notes.md", "released\n", "release");
  const out = pull("release");
  assert.match(out.stdout, /^▸ 1 commit\(s\) landed on release /);
  assert.match(out.stdout, /▸ rebased feat onto origin\/release\n$/);
  assert.equal(git(work, "rev-parse", "HEAD~1"), released);
});

test("the same lines changed on both sides: exit 3, left mid-rebase to resolve", () => {
  const { work, land, pull } = world();
  land("feature.txt", "theirs\n");
  const out = pull();
  assert.equal(out.status, 3);
  assert.match(out.stderr, /✗ conflict rebasing onto origin\/main\n$/);
  assert.equal(git(work, "status", "--porcelain"), "AA feature.txt");
});
