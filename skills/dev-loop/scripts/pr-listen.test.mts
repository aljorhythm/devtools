import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { again, done, EVENTS, named, NOT_PASSED, onlyReady, prUrl, status, subscriptionsOn, until } from "./pr-listen.mts";

test("subscriptionsOn picks this PR's subscriptions only", () => {
  const subs = [
    { id: "a", resourceUrl: "https://github.com/o/r/pull/1" },
    { id: "b", resourceUrl: "https://github.com/o/r/pull/12" },
    { id: "c", resourceUrl: "https://github.com/o/r/pull/1" },
  ];
  assert.deepEqual(subscriptionsOn(subs, "https://github.com/o/r/pull/1"), ["a", "c"]);
  assert.deepEqual(subscriptionsOn(subs, "https://github.com/o/r/pull/2"), []);
});

test("prUrl drops a trailing path and refuses what isn't a PR", () => {
  assert.equal(prUrl("https://github.com/o/r/pull/61/changes"), "https://github.com/o/r/pull/61");
  assert.equal(prUrl("https://github.com/o/r/issues/3"), null);
  assert.equal(prUrl(""), null);
});

test("one event set: merged or closed, checks done, conflict, review", () => {
  assert.equal(EVENTS.split(",").length, 4);
  assert.match(EVENTS, /state\.changed/);
  assert.match(EVENTS, /check_suite\.status\.changed/);
});

// An installed skill is reached through a symlink: run that way, the script still runs (here: refuses no PR, exit 2).
test("runs when started through a symlink to its folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-listen-link-"));
  try {
    symlinkSync(fileURLToPath(new URL(".", import.meta.url)), join(dir, "scripts"));
    const r = spawnSync(process.execPath, [join(dir, "scripts", "pr-listen.mts")], { encoding: "utf8" });
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /usage: pr-listen\.mts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("done: merged or closed, not open", () => {
  assert.equal(done("MERGED"), true);
  assert.equal(done("CLOSED"), true);
  assert.equal(done("OPEN"), false);
  assert.equal(done(""), false); // gh failed: listen anyway
});

// A stand-in gh: answers `pr view` with STATE, lists no subscriptions, and records every call.
const run = (state: string) => {
  const dir = mkdtempSync(join(tmpdir(), "pr-listen-gh-"));
  const log = join(dir, "calls");
  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env bash\necho "$*" >> "${log}"\ncase "$1 $2" in "pr view") echo "$STATE" ;; "event subscription") echo "[]" ;; "event listen") echo '{"type":"x"}' ;; esac\n`,
    { mode: 0o755 },
  );
  try {
    const script = fileURLToPath(new URL("./pr-listen.mts", import.meta.url));
    const r = spawnSync(process.execPath, [script, "https://github.com/o/r/pull/7"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, STATE: state },
    });
    return { status: r.status, out: r.stdout, calls: readFileSync(log, "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("a PR that already merged: says so and never listens", () => {
  const r = run("MERGED");
  assert.equal(r.status, 0);
  assert.match(r.out, /pull\/7 is already merged: nothing to listen for/);
  assert.doesNotMatch(r.calls, /event listen/);
});

test("an open PR: listens", () => {
  const r = run("OPEN");
  assert.equal(r.status, 0);
  assert.match(r.calls, /event listen --resource https:\/\/github\.com\/o\/r\/pull\/7 /);
});

const event = (type: string) => `Listening for events.\n{"specversion":"1.0","type":"${type}","subject":"pulls/7"}\nExited after the first event.`;
const STATE = "com.github.pull_request.state.changed.v1";
const CHECKS = "com.github.pull_request.check_suite.status.changed.v1";

test("onlyReady: a state change that leaves the PR open and not a draft", () => {
  assert.equal(onlyReady(event(STATE), { state: "OPEN", isDraft: false }), true);
  assert.equal(onlyReady(event(STATE), { state: "MERGED", isDraft: false }), false);
  assert.equal(onlyReady(event(STATE), { state: "CLOSED", isDraft: false }), false);
  assert.equal(onlyReady(event(STATE), { state: "OPEN", isDraft: true }), false); // back to draft
  assert.equal(onlyReady(event(CHECKS), { state: "OPEN", isDraft: false }), false);
  assert.equal(onlyReady("Listening for events.", { state: "OPEN", isDraft: false }), false);
  assert.equal(onlyReady("{not json", { state: "OPEN", isDraft: false }), false);
});

// A stand-in gh: each `event listen` prints the next line of EVENTS_FILE; `pr view` answers open and ready until
// the checks event has been delivered.
test("marked ready, then checks done: listens twice and exits on the second", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-listen-ready-"));
  const calls = join(dir, "calls");
  writeFileSync(join(dir, "events"), `{"type":"${STATE}"}\n{"type":"${CHECKS}"}\n`);
  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env bash
echo "$*" >> "${calls}"
case "$1 $2" in
"event listen") n=$(grep -c "^event listen" "${calls}"); sed -n "\${n}p" "${join(dir, "events")}" ;;
"pr view") case "$*" in *isDraft*) echo '{"state":"OPEN","isDraft":false}' ;; *) echo OPEN ;; esac ;;
"event subscription") echo "[]" ;;
esac
`,
    { mode: 0o755 },
  );
  try {
    const script = fileURLToPath(new URL("./pr-listen.mts", import.meta.url));
    const r = spawnSync(process.execPath, [script, "https://github.com/o/r/pull/7"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(calls, "utf8").match(/^event listen/gm)?.length, 2);
    assert.match(r.stdout, /marked ready for review: nothing to act on, listening again/);
    assert.match(r.stdout, /check_suite\.status\.changed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const runCheck = (status: string, conclusion = "") => ({ status, conclusion });
const passed = runCheck("COMPLETED", "SUCCESS");
const open = { state: "OPEN", mergeable: "MERGEABLE", reviewDecision: "", statusCheckRollup: [passed] };

test("until: the flag's value, taken out of what goes on to gh; anything else is refused", () => {
  assert.deepEqual(until(["--timeout", "30m"]), { until: "event", rest: ["--timeout", "30m"] });
  assert.deepEqual(until(["--until", "checks", "--timeout", "30m"]), { until: "checks", rest: ["--timeout", "30m"] });
  assert.deepEqual(until(["--until", "merged"]), { until: "merged", rest: [] });
  assert.equal(until(["--until", "green"]), null);
  assert.equal(until(["--until"]), null);
});

test("again, until checks: while a check hasn't finished, on an open PR", () => {
  assert.equal(again("checks", { ...open, statusCheckRollup: [passed, runCheck("IN_PROGRESS")] }), true);
  assert.equal(again("checks", { ...open, statusCheckRollup: [passed, { state: "PENDING" }] }), true);
  assert.equal(again("checks", open), false);
  assert.equal(again("checks", { ...open, statusCheckRollup: [runCheck("COMPLETED", "FAILURE"), { state: "SUCCESS" }] }), false);
  assert.equal(again("checks", { ...open, statusCheckRollup: [] }), true); // none reported yet
  assert.equal(again("checks", { ...open, state: "MERGED", statusCheckRollup: [runCheck("QUEUED")] }), false);
});

test("again, until merged: while the PR is open and nothing needs acting on", () => {
  assert.equal(again("merged", open), true);
  assert.equal(again("merged", { ...open, statusCheckRollup: [runCheck("IN_PROGRESS")] }), true);
  assert.equal(again("merged", { ...open, state: "MERGED" }), false);
  assert.equal(again("merged", { ...open, state: "CLOSED" }), false);
  assert.equal(again("merged", { ...open, statusCheckRollup: [passed, runCheck("COMPLETED", "TIMED_OUT")] }), false);
  assert.equal(again("merged", { ...open, statusCheckRollup: [{ state: "ERROR" }] }), false);
  assert.equal(again("merged", { ...open, mergeable: "CONFLICTING" }), false);
  assert.equal(again("merged", { ...open, reviewDecision: "CHANGES_REQUESTED" }), false);
});

test("again, until the next event: never", () => {
  assert.equal(again("event", { ...open, statusCheckRollup: [runCheck("IN_PROGRESS")] }), false);
});

// A stand-in gh: `pr view` answers the next line of VIEWS each time it's asked for the checks; `event listen` prints a checks event.
const listenUntil = (flag: string, views: object[]) => {
  const dir = mkdtempSync(join(tmpdir(), "pr-listen-until-"));
  const calls = join(dir, "calls");
  writeFileSync(join(dir, "views"), views.map((v) => JSON.stringify(v)).join("\n") + "\n");
  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env bash
echo "$*" >> "${calls}"
case "$1 $2" in
"event listen") echo '{"type":"${CHECKS}"}' ;;
"pr view") case "$*" in
  *statusCheckRollup*) n=$(grep -c "statusCheckRollup" "${calls}"); sed -n "\${n}p" "${join(dir, "views")}" ;;
  *) echo OPEN ;; esac ;;
"event subscription") echo "[]" ;;
esac
`,
    { mode: 0o755 },
  );
  try {
    const script = fileURLToPath(new URL("./pr-listen.mts", import.meta.url));
    const r = spawnSync(process.execPath, [script, "https://github.com/o/r/pull/7", "--until", flag, "--timeout", "1m"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    });
    const log = existsSync(calls) ? readFileSync(calls, "utf8") : ""; // no call at all when the flag is refused
    return { status: r.status, out: r.stdout, err: r.stderr, listens: log.match(/^event listen/gm)?.length ?? 0, log };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("--until checks: listens through an event that leaves a check running, and says how the checks ended", () => {
  const running = { ...open, isDraft: true, statusCheckRollup: [passed, runCheck("IN_PROGRESS")] };
  const r = listenUntil("checks", [running, running, { ...open, isDraft: true }]);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.listens, 2);
  assert.match(r.out, /pull\/7: checks passed/);
  assert.match(r.out, /\[r #7\]\(https:\/\/github\.com\/o\/r\/pull\/7 \)/); // how to name it to the user: a link they can press
  assert.doesNotMatch(r.log, /--until/); // not passed on to gh
  assert.match(r.log, /event listen .*--timeout 1m/);
});

test("--until checks, and they have already finished: says so and never listens", () => {
  const r = listenUntil("checks", [{ ...open, isDraft: true, statusCheckRollup: [runCheck("COMPLETED", "FAILURE")] }]);
  assert.equal(r.status, NOT_PASSED, r.err); // finished isn't passed: `&& gh pr ready` must not run
  assert.equal(r.listens, 0);
  assert.match(r.out, /pull\/7: checks failed/);
});

test("--until merged: listens through passing checks and stops at a failed one", () => {
  const r = listenUntil("merged", [open, open, { ...open, statusCheckRollup: [runCheck("COMPLETED", "FAILURE")] }].map((v) => ({ ...v, isDraft: false })));
  assert.equal(r.status, 0, r.err);
  assert.equal(r.listens, 2);
  assert.match(r.out, /pull\/7: checks failed/);
});

test("an unknown --until: usage, exit 2", () => {
  const r = listenUntil("green", []);
  assert.equal(r.status, 2);
  assert.match(r.err, /--until checks\|merged/);
  assert.equal(r.log, "");
});

test("named: a PR as the user can press it, with the space that ends the URL", () => {
  assert.equal(named("https://github.com/owner/app/pull/12"), "[app #12](https://github.com/owner/app/pull/12 )");
});

// A session marked PRs ready when their checks had finished, failed: "finished" has to be told from "passed".
test("--until checks exits 0 only for passed checks on an open PR", () => {
  const passed = { state: "OPEN", statusCheckRollup: [{ name: "Check", status: "COMPLETED", conclusion: "SUCCESS" }] };
  const failed = { state: "OPEN", statusCheckRollup: [{ name: "Check", status: "COMPLETED", conclusion: "FAILURE" }] };
  const never = { state: "OPEN", statusCheckRollup: [{ name: "Check", status: "COMPLETED", conclusion: "STARTUP_FAILURE" }] };
  const conflict = { ...passed, mergeable: "CONFLICTING" };
  assert.equal(status("checks", passed), 0);
  assert.equal(status("checks", failed), NOT_PASSED);
  assert.equal(status("checks", never), NOT_PASSED);
  assert.equal(status("checks", conflict), NOT_PASSED);
  // Only --until checks: the other waits end for reasons the caller reads, and a merged PR has nothing to mark ready.
  assert.equal(status("merged", failed), 0);
  assert.equal(status("event", failed), 0);
  assert.equal(status("checks", { ...failed, state: "MERGED" }), 0);
});
