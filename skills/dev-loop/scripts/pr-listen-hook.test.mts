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

test("sleep, then a look at a PR's checks: says to listen instead", () => {
  for (const command of [
    "sleep 110; R=repos/o/r; gh api $R/commits/feat/x/check-runs --jq '.check_runs[].conclusion'",
    "sleep 60 && gh pr checks 12",
    "for i in 1 2 3; do gh api repos/o/r/pulls/3 --jq .mergeable_state; sleep 30; done",
  ]) {
    const out = JSON.parse(afterBash(command));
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
    const out = JSON.parse(afterBash(command));
    assert.match(out.hookSpecificOutput.additionalContext, /polling/);
    assert.match(out.hookSpecificOutput.additionalContext, /gh run watch <id> --exit-status/);
  }
  assert.equal(afterBash("gh run list --branch main --limit 3"), "");
});

test("watching a PR's checks: says to listen instead", () => {
  const out = JSON.parse(afterBash("cd /work/app && gh pr checks 318 --watch --interval 20 2>&1 | tail -5; curl -s https://app.example/health"));
  assert.match(out.hookSpecificOutput.additionalContext, /watched a PR's checks/);
  assert.match(out.hookSpecificOutput.additionalContext, /pr-listen\.mts/);
  assert.equal(afterBash("gh run watch 123 --exit-status"), ""); // a run with no PR has no events to listen to
});

const look = "cd /work/app && app-check > check.log 2>&1; gh api repos/o/r/commits/abc1234/check-runs --jq '.check_runs[].conclusion'";

test("a look at a PR's checks while its repo has a listener: says to wait for it", () => {
  const out = JSON.parse(withListener(look, "gh event listen --resource https://github.com/o/r/pull/7 --event x"));
  assert.match(out.hookSpecificOutput.additionalContext, /listener is running for a PR in o\/r/);
});

test("the same look with no listener, or one for another repo, passes silently", () => {
  assert.equal(withListener(look, ""), "");
  assert.equal(withListener(look, "gh event listen --resource https://github.com/o/other/pull/7 --event x"), "");
});
