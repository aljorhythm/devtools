import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const hook = fileURLToPath(new URL("./pr-listen-hook.sh", import.meta.url));
const afterBash = (command: string) =>
  spawnSync("bash", [hook, "opened"], { input: JSON.stringify({ tool_input: { command }, tool_response: { stdout: "" } }), encoding: "utf8" }).stdout;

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
