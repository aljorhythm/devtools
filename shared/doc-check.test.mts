import { test } from "node:test";
import assert from "node:assert/strict";
import { workItemProblems, relativeLinks, mermaidProblems, check } from "./doc-check.mts";

test("a work item needs status frontmatter and a title", () => {
  assert.deepEqual(workItemProblems("---\nstatus: next\n---\n\n# Do it\n"), []);
  assert.deepEqual(workItemProblems("---\nstatus: later # someday\n---\n# T\n"), []);
  assert.deepEqual(workItemProblems("# T\n"), ["work item must start with --- frontmatter"]);
  assert.deepEqual(workItemProblems("---\nstatus: soon\n---\n# T\n"), ["frontmatter needs status: now, next or later"]);
  assert.deepEqual(workItemProblems("---\n---\nstatus: now\n"), ["frontmatter needs status: now, next or later", "work item needs a '# ' title line"]);
});

test("a work item's owner line, when there is one, says the ask on that line", () => {
  assert.deepEqual(workItemProblems("---\nstatus: next\nowner: Choose the domain\n---\n# T\n"), []);
  assert.deepEqual(workItemProblems("---\nstatus: next\nowner:\n---\n# T\n"), ["owner: says in one line what only the owner can do or decide, or isn't there"]);
  assert.deepEqual(workItemProblems("---\nstatus: next\nowner:   \n  - a list\n---\n# T\n"), ["owner: says in one line what only the owner can do or decide, or isn't there"]);
});

test("relative links only, outside code fences and comments, up to a title", () => {
  const md = [
    "[a](a.md) [w](https://x.y) [m](mailto:x@y) [h](#top) [t](b.md \"title\")",
    "```", "[in fence](nope.md)", "```",
    "<!-- [hidden](nope.md) --> [after](c.md)",
    "<!--", "[in comment](nope.md)", "--> [end](d.md#s)",
  ].join("\n");
  assert.deepEqual(relativeLinks(md), ["a.md", "b.md", "c.md", "d.md#s"]);
});

test("a broken link and a bad work item are reported; other files and missing ones are skipped", () => {
  const files: Record<string, string> = { "todo/x.md": "# no frontmatter\n[ok](../README.md) [bad](gone.md#a)", "README.md": "", "todo/README.md": "plain" };
  const exists = (p: string) => p in files || p === "todo/../README.md";
  const r = check(["todo/x.md", "todo/README.md", "script.sh", "deleted.md"], exists, (f) => f in files, (f) => files[f] ?? "");
  assert.equal(r.checked, 2);
  assert.deepEqual(r.errors.map((e) => e.message), ["work item must start with --- frontmatter", "broken link: gone.md#a"]);
});

test("a ';' in a mermaid block is reported by line; entity codes, comments and other blocks aren't", () => {
  const md = [
    "Prose; fine.", // 1
    "```mermaid", // 2
    "sequenceDiagram", // 3
    "  A-->>C: 200 (read-only write: 403; unknown token: 401)", // 4
    "  A-->>C: a real semicolon #59; and a #quot;quote#quot;", // 5
    "  %% a comment; fine", // 6
    "```", // 7
    "```ts", // 8
    "const x = 1;", // 9
    "```", // 10
  ].join("\n");
  assert.deepEqual(mermaidProblems(md), ["line 4: ';' ends a Mermaid statement and breaks the diagram: write ',' (or #59;)"]);
  const r = check(["body.md"], () => true, () => true, () => md);
  assert.deepEqual(r.errors.map((e) => e.message), mermaidProblems(md));
});
