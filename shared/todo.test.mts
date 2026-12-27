import { test } from "node:test";
import assert from "node:assert/strict";
import { byStatus, finished, item, waiting } from "./todo.mts";

const read = (name: string, text: string) => item(name, text);

test("item: a work item's status, title and what it asks of the owner, from its text", () => {
  assert.deepEqual(read("buy-domain", "---\nstatus: next # now | next | later\nowner: Choose the domain: which one?\n---\n\n# A domain of its own\n\n# Not this\n"), {
    name: "buy-domain",
    status: "next",
    owner: "Choose the domain: which one?",
    title: "A domain of its own",
  });
  // no owner line; a line that looks like one in the body isn't front matter
  assert.deepEqual(read("x", "---\nstatus: later\n---\n# X\nowner: not this\n"), { name: "x", status: "later", owner: undefined, title: "X" });
  // quotes round the ask are dropped; no front matter gives no status
  assert.equal(read("q", '---\nstatus: now\nowner: "Publish the app"\n---\n# Q\n').owner, "Publish the app");
  assert.deepEqual(read("bare", "# Bare\n"), { name: "bare", status: undefined, owner: undefined, title: "Bare" });
});

const items = [
  read("zebra", "---\nstatus: later\nowner: Decide the price\n---\n# Billing\n"),
  read("apple", "---\nstatus: now\n---\n# Fix the header\n"),
  read("mango", "---\nstatus: now\nowner: Approve the privacy page's wording\n---\n# A privacy page\n"),
  read("odd", "# No status\n"),
];

test("byStatus: now, next, later, each item with its title; one with no status is left out", () => {
  assert.equal(byStatus(items), ["now:", "  apple                                Fix the header", "  mango                                A privacy page", "next:", "later:", "  zebra                                Billing"].join("\n"));
});

test("waiting: what waits on the owner, most urgent first, each a link to its item", () => {
  assert.equal(waiting(items), ["- [mango](todo/mango.md ) (now): Approve the privacy page's wording", "- [zebra](todo/zebra.md ) (later): Decide the price"].join("\n"));
  // with a base address and a name for the app: links that work from anywhere
  assert.equal(waiting(items.slice(0, 1), { base: "https://github.com/o/app/blob/main", app: "app" }), "- [app: zebra](https://github.com/o/app/blob/main/todo/zebra.md ) (later): Decide the price");
  assert.equal(waiting(items.slice(1, 2)), "");
});

test("finished: the commits that deleted work items, from git's log", () => {
  const log = ["2026-12-20 abc1234 feat: the header", "", "todo/fix-header.md", "todo/README.md", "2026-12-19 def5678 docs: drop it", "", "todo/old-idea.md"].join("\n");
  assert.equal(finished(log), ["2026-12-20 abc1234 feat: the header  (fix-header)", "2026-12-20 abc1234 feat: the header  (README)", "2026-12-19 def5678 docs: drop it  (old-idea)"].join("\n"));
});
