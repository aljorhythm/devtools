import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const hook = fileURLToPath(new URL("./pr-listen-hook.sh", import.meta.url));
// A stand-in pgrep: "listening" when the pattern it's asked for matches LISTENING (a listener's command line).
const withListener = (command: string, listening: string) => {
  const bin = mkdtempSync(join(tmpdir(), "pr-listen-hook-"));
  writeFileSync(join(bin, "pgrep"), `#!/usr/bin/env bash\n[ -n "$LISTENING" ] && grep -qE -- "\${@: -1}" <<<"$LISTENING"\n`, { mode: 0o755 });
  try {
    return spawnSync("bash", [hook, "opened"], {
      input: JSON.stringify({ tool_input: { command }, tool_response: { stdout: "" } }),
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LISTENING: listening },
    }).stdout;
  } finally {
    rmSync(bin, { recursive: true });
  }
};
const afterBash = (command: string) => withListener(command, ""); // no listener running
// A hook's JSON answer, each field a string ("" when it isn't there).
const answer = (out: string) => {
  const field = (o: unknown, key: string): unknown => (typeof o === "object" && o !== null ? Reflect.get(o, key) : undefined);
  const text = (o: unknown, key: string) => {
    const v = field(o, key);
    return typeof v === "string" ? v : "";
  };
  const json: unknown = JSON.parse(out);
  const hook = field(json, "hookSpecificOutput");
  return {
    hookSpecificOutput: { hookEventName: text(hook, "hookEventName"), additionalContext: text(hook, "additionalContext") },
    decision: text(json, "decision"),
    reason: text(json, "reason"),
  };
};

test("sleep, then a look at a PR's checks: says to listen instead", () => {
  for (const command of [
    "sleep 110; R=repos/o/r; gh api $R/commits/feat/x/check-runs --jq '.check_runs[].conclusion'",
    "sleep 60 && gh pr checks 12",
    "for i in 1 2 3; do gh api repos/o/r/pulls/3 --jq .mergeable_state; sleep 30; done",
  ]) {
    const out = answer(afterBash(command));
    assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
    assert.match(out.hookSpecificOutput.additionalContext, /polling/);
    assert.match(out.hookSpecificOutput.additionalContext, /pr-listen\.mts/);
  }
});

test("a sleep with no PR, or a PR look with no sleep, passes silently", () => {
  for (const command of ["sleep 5; curl -s localhost:3000/health", "gh pr checks 12", "gh api repos/o/r/pulls/3", "nosleep 5; gh pr view 1"])
    assert.equal(afterBash(command), "");
});

test("sleep, then a look at workflow runs: says to watch the run instead", () => {
  for (const command of [
    "git branch -D feat/x; sleep 240; gh run list --branch main --limit 3 --json status,conclusion; curl -s https://app.example/health",
    "sleep 60 && gh api repos/o/r/actions/runs?branch=main --jq '.workflow_runs[0].status'",
  ]) {
    const out = answer(afterBash(command));
    assert.match(out.hookSpecificOutput.additionalContext, /polling/);
    assert.match(out.hookSpecificOutput.additionalContext, /gh run watch <id> --exit-status/);
  }
  assert.equal(afterBash("gh run list --branch main --limit 3"), "");
});

test("watching a PR's checks: says to listen instead", () => {
  const out = answer(afterBash("cd /work/app && gh pr checks 318 --watch --interval 20 2>&1 | tail -5; curl -s https://app.example/health"));
  assert.match(out.hookSpecificOutput.additionalContext, /watched a PR's checks/);
  assert.match(out.hookSpecificOutput.additionalContext, /pr-listen\.mts/);
  assert.equal(afterBash("gh run watch 123 --exit-status"), ""); // a run with no PR has no events to listen to
});

const look = "cd /work/app && app-check > check.log 2>&1; gh api repos/o/r/commits/abc1234/check-runs --jq '.check_runs[].conclusion'";

test("a look at a PR's checks while its repo has a listener: says to wait for it", () => {
  const out = answer(withListener(look, "gh event listen --resource https://github.com/o/r/pull/7 --event x"));
  assert.match(out.hookSpecificOutput.additionalContext, /listener is running for a PR in o\/r/);
});

test("the same look with no listener, or one for another repo, passes silently", () => {
  assert.equal(withListener(look, ""), "");
  assert.equal(withListener(look, "gh event listen --resource https://github.com/o/other/pull/7 --event x"), "");
});

// The Stop hook, in a real checkout of a real origin; gh and pgrep are stand-ins (PRS: what `gh pr list` answers).
const checkout = () => {
  const root = mkdtempSync(join(tmpdir(), "pr-listen-stop-"));
  const git = (dir: string, ...args: string[]) => {
    const run = spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  const origin = join(root, "origin.git"), work = join(root, "work"), other = join(root, "other"), bin = join(root, "bin");
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  spawnSync("git", ["clone", "-q", origin, other]);
  git(other, "commit", "-q", "--allow-empty", "-m", "first");
  git(other, "push", "-q", "origin", "HEAD:main");
  spawnSync("git", ["clone", "-q", origin, work]);
  spawnSync("mkdir", [bin]);
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash\necho "\${PRS:-[]}"\n`, { mode: 0o755 });
  writeFileSync(join(bin, "pgrep"), `#!/usr/bin/env bash\n[ -n "$LISTENING" ] && grep -qE -- "\${@: -1}" <<<"$LISTENING"\n`, { mode: 0o755 });
  return {
    work: work,
    /** Someone else's commit lands on trunk. */
    lands: (message: string) => {
      git(other, "commit", "-q", "--allow-empty", "-m", message);
      git(other, "push", "-q", "origin", "HEAD:main");
    },
    git: (...args: string[]) => git(work, ...args),
    /** The user sends a message. CHECK stands in for check-prs: it prints its arguments as a table would. */
    prompt: (env: Record<string, string> = {}) => {
      const check = join(bin, "check-prs");
      writeFileSync(check, `#!/usr/bin/env bash\n[ -z "$CHECK_FAILS" ] || exit 1\necho "| PR |"; for u in "$@"; do echo "| $u |"; done\n`, { mode: 0o755 });
      return spawnSync("bash", [hook, "prompt"], { input: JSON.stringify({ cwd: work, prompt: "hello" }), encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DEV_LOOP_CHECK_PRS: check, CHECK_FAILS: "", ...env } }).stdout;
    },
    stop: (env: Record<string, string> = {}, input: object = {}) =>
      spawnSync("bash", [hook, "stop"], { input: JSON.stringify({ cwd: work, ...input }), encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LISTENING: "", ...env } }).stdout,
    done: () => rmSync(root, { recursive: true }),
  };
};

test("stopping when trunk has moved since the session last looked: says to sync, see to its PRs and work toward the north star, once", () => {
  const at = checkout();
  try {
    assert.equal(at.stop(), ""); // the first stop: nothing to compare with yet
    assert.equal(at.stop(), "");
    at.lands("feat: someone else's");
    at.lands("fix: and another");
    const out = answer(at.stop());
    assert.equal(out.decision, "block");
    assert.match(out.reason, /2 new commits on origin\/main/);
    assert.match(out.reason, /sync-trunk\.mts/);
    assert.match(out.reason, /No open PR of yours here/);
    assert.match(out.reason, /do what most moves this repo toward its north star/);
    assert.match(out.reason, /a work item, research, or anything else that points there/);
    assert.match(out.reason, /has no 'owner:' line/); // a work item it takes is one that needs no decision
    assert.match(out.reason, /Don't ask first/);
    assert.doesNotMatch(out.reason, /Don't start it unasked/);
    assert.match(out.reason, /spends money/); // what still waits for the owner
    assert.equal(at.stop(), ""); // told once per move
    at.lands("docs: a third");
    at.git("pull", "-q", "--ff-only");
    assert.equal(at.stop(), ""); // the session synced itself: nothing to tell
  } finally {
    at.done();
  }
});

test("the idle step names this checkout's open PRs, and which need a rebase", () => {
  const at = checkout();
  try {
    at.git("switch", "-q", "-c", "feat/x");
    const PRS = JSON.stringify([
      { url: "https://github.com/o/r/pull/7", headRefName: "feat/x", mergeStateStatus: "DIRTY" },
      { url: "https://github.com/o/r/pull/8", headRefName: "elsewhere", mergeStateStatus: "CLEAN" },
    ]);
    const LISTENING = "gh event listen --resource https://github.com/o/r/pull/7 --event x";
    assert.equal(at.stop({ PRS, LISTENING }), "");
    at.lands("feat: someone else's");
    const { reason } = answer(at.stop({ PRS, LISTENING }));
    assert.match(reason, /1 new commit on origin\/main/);
    assert.match(reason, /https:\/\/github\.com\/o\/r\/pull\/7 \(conflicts: rebase it\)/);
    assert.doesNotMatch(reason, /pull\/8/); // another session's branch
    assert.doesNotMatch(reason, /No open PR/);
  } finally {
    at.done();
  }
});

test("a PR without a listener comes first, and a stop already asked about passes", () => {
  const at = checkout();
  try {
    at.git("switch", "-q", "-c", "feat/x");
    const PRS = JSON.stringify([{ url: "https://github.com/o/r/pull/7", headRefName: "feat/x", mergeStateStatus: "CLEAN" }]);
    assert.equal(at.stop(), "");
    at.lands("feat: someone else's");
    assert.match(answer(at.stop({ PRS })).reason, /Open PRs without a listener/);
    assert.equal(at.stop({ PRS }, { stop_hook_active: true }), "");
    assert.match(answer(at.stop()).reason, /1 new commit/); // the move is still to be told
  } finally {
    at.done();
  }
});

// The user typed check-prs many times a day to see where their PRs stood. Each message now brings it.
test("a message from the user brings the state of this checkout's open PRs, and nothing when there are none", () => {
  const at = checkout();
  try {
    at.git("switch", "-q", "-c", "feat/x");
    const PRS = JSON.stringify([
      { url: "https://github.com/o/r/pull/7", headRefName: "feat/x", mergeStateStatus: "CLEAN" },
      { url: "https://github.com/o/r/pull/8", headRefName: "someone-elses-checkout", mergeStateStatus: "CLEAN" },
    ]);
    assert.equal(at.prompt(), ""); // no open PR
    const out = answer(at.prompt({ PRS }));
    assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
    assert.match(out.hookSpecificOutput.additionalContext, /\| https:\/\/github\.com\/o\/r\/pull\/7 \|/);
    assert.doesNotMatch(out.hookSpecificOutput.additionalContext, /pull\/8/); // not on a branch checked out here
    assert.match(out.hookSpecificOutput.additionalContext, /closing table/);
    assert.equal(at.prompt({ PRS, CHECK_FAILS: "1" }), ""); // check-prs failed: say nothing rather than something wrong
  } finally {
    at.done();
  }
});
