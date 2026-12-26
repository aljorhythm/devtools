import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "update-pr.sh");
const tmp = mkdtempSync(join(tmpdir(), "update-pr-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

// A stand-in gh: the default branch is main and the branch's PR is #5 into main, in state $PR_STATE (no PR when
// empty; $PR_STATE_LATER once it's asked for by number, after the rebase). Its head is what origin has, unless
// $PR_HEAD says otherwise. CI: $WORKFLOWS workflows, run 77, which ends with $CI_EXIT. And a sleep that doesn't.
writeFileSync(join(tmp, "gh"), `#!/usr/bin/env bash
args=() q=.
while [ $# -gt 0 ]; do case "$1" in --jq|-q) q=$2; shift 2 ;; *) args+=("$1"); shift ;; esac; done
case "\${args[0]} \${args[1]}" in
  "repo view") echo main ;;
  "pr view")
    state=$PR_STATE; [ "\${args[2]}" != 5 ] || state=\${PR_STATE_LATER:-$PR_STATE}
    [ -n "$state" ] || exit 1
    head=\${PR_HEAD:-$(git rev-parse "origin/$(git rev-parse --abbrev-ref HEAD)")}
    jq -n --arg s "$state" --arg h "$head" '{number: 5, state: $s, baseRefName: "main", headRefOid: $h, mergedAt: null, mergeStateStatus: "CLEAN"}' | jq -r "$q" ;;
  "api repos/{owner}/{repo}/actions/workflows") echo "\${WORKFLOWS:-1}" ;;
  "run list") echo 77 ;;
  "run watch") exit "\${CI_EXIT:-0}" ;;
  *) echo "fake gh: unexpected \${args[*]}" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
writeFileSync(join(tmp, "sleep"), "#!/usr/bin/env bash\n", { mode: 0o755 });

// git with a fixed identity and none of the machine's config.
const env = {
  ...process.env, PATH: `${tmp}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env, stdio: "pipe" }).trim();
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", `change ${file}`);
};

// A bare repo as origin; a clone on `feat`, one commit ahead of main and pushed, with an uncommitted edit; and
// `land`: someone else's commit pushed to origin's main. `pushed()` is what origin has for feat.
let n = 0;
function world() {
  const dir = join(tmp, `world-${n++}`), origin = join(dir, "origin.git"), work = join(dir, "work");
  git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  git(tmp, "clone", "-q", origin, work);
  commit(work, "app.txt", "one\n");
  git(work, "push", "-q", "origin", "HEAD:main");
  git(work, "checkout", "-q", "-b", "feat");
  commit(work, "feature.txt", "mine\n");
  git(work, "push", "-q", "origin", "feat");
  writeFileSync(join(work, "feature.txt"), "mine, edited\n");
  const land = (file: string, text: string) => {
    const other = join(dir, "other");
    git(tmp, "clone", "-q", origin, other);
    commit(other, file, text);
    git(other, "push", "-q", "origin", "main");
  };
  const pushed = () => git(origin, "rev-parse", "feat");
  const update = (args: string[] = [], gh: Record<string, string> = {}) =>
    spawnSync("bash", [SCRIPT, ...args], { cwd: work, encoding: "utf8", env: { ...env, PR_STATE: "OPEN", ...gh } });
  return { origin, work, land, pushed, update };
}

test("an open PR: folds the edit into its one commit, rebases onto the target, pushes, confirms the PR's head", () => {
  const { origin, land, pushed, update } = world();
  land("app.txt", "two\n");
  const out = update(["-m", "feat: the new message"]);
  assert.equal(out.status, 0, out.stderr);
  const sha = pushed().slice(0, 7);
  assert.deepEqual(out.stdout.replace(/patch-id \w+/, "patch-id <id>").split("\n"), [
    "▸ PR #5 (feat → main) is open", "▸ rebased onto origin/main, same change (patch-id <id>)", `▸ pushed ${sha}`, `▸ PR #5 head is ${sha}`,
    `▸ pushed ${sha}; not waiting for CI: the PR's listener says when its checks finish (--wait blocks here instead)`, "",
  ]);
  assert.equal(git(origin, "log", "--format=%s", "main..feat"), "feat: the new message"); // still one commit, on the new main
  assert.equal(git(origin, "show", "feat:feature.txt"), "mine, edited");
  assert.equal(git(origin, "show", "feat:app.txt"), "two");
});

test("not in a state to update: exit 2 and nothing pushed", () => {
  const { work, pushed, update } = world();
  const before = pushed();
  assert.equal(update(["--force"]).stderr, "usage: update-pr.sh [-m <message>] [--wait]\n");
  assert.equal(update([], { PR_STATE: "" }).stderr, "✗ no PR for branch 'feat'\n");
  git(work, "commit", "-q", "-am", "a second commit");
  const two = update();
  assert.equal(two.stderr, "✗ branch has 2 commits on top of main, expected 1: squash first (see ship-changes)\n");
  git(work, "checkout", "-q", "main");
  const onMain = update();
  assert.equal(onMain.stderr, "✗ on 'main': switch to the PR's branch\n");
  assert.deepEqual([update(["--force"]).status, two.status, onMain.status], [2, 2, 2]);
  assert.equal(pushed(), before);
});

test("a merged PR, at the start or just before the push: exit 4, nothing pushed", () => {
  const { work, pushed, update } = world();
  const before = pushed(), head = git(work, "rev-parse", "HEAD");
  const merged = update([], { PR_STATE: "MERGED" });
  assert.equal(merged.status, 4);
  assert.equal(merged.stderr, "✗ PR #5 is MERGED: start a fresh branch from origin/main for this change\n");
  assert.equal(git(work, "rev-parse", "HEAD"), head); // the edit isn't even committed
  const meanwhile = update([], { PR_STATE_LATER: "MERGED" });
  assert.equal(meanwhile.status, 4);
  assert.equal(meanwhile.stderr, "✗ PR #5 became MERGED before the push: move this change to a fresh branch from origin/main\n");
  assert.equal(pushed(), before);
});

test("a conflict with the target: exit 3, nothing pushed; a PR whose head isn't the pushed commit: exit 5", () => {
  const { land, pushed, update } = world();
  const before = pushed();
  assert.match(update([], { PR_HEAD: "0000000" }).stderr, /^✗ PR #5 head isn't [0-9a-f]{7} \(OPEN \)\n$/);
  assert.equal(update([], { PR_HEAD: "0000000" }).status, 5);
  const amended = pushed();
  assert.notEqual(amended, before);
  land("feature.txt", "theirs\n");
  const out = update();
  assert.equal(out.status, 3);
  assert.match(out.stderr, /✗ conflict rebasing onto origin\/main\n$/);
  assert.equal(pushed(), amended);
});

test("--wait: blocks on this commit's CI run; exit 6 when it fails; nothing to wait for without workflows", () => {
  const { update } = world();
  assert.match(update(["--wait"]).stdout, /▸ waiting for CI run 77 on [0-9a-f]{7}\n▸ CI passed; PR #5 is CLEAN\n$/);
  const failed = update(["--wait"], { CI_EXIT: "1" });
  assert.equal(failed.status, 6);
  assert.match(failed.stderr, /^✗ CI failed: gh run view 77 --log-failed\n$/);
  const none = update(["--wait"], { WORKFLOWS: "0" });
  assert.equal(none.status, 0);
  assert.match(none.stdout, /▸ no CI workflows in this repo: nothing to wait for\n$/);
});
