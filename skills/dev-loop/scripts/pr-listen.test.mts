import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { done, EVENTS, prUrl, subscriptionsOn } from "./pr-listen.mts";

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
