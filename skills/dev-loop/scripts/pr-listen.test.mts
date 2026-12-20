import { test } from "node:test";
import assert from "node:assert/strict";
import { EVENTS, prUrl, subscriptionsOn } from "./pr-listen.mts";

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
