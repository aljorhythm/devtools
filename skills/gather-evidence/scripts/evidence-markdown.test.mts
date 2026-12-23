import { test } from "node:test";
import assert from "node:assert/strict";
import { evidenceMarkdown } from "./evidence-markdown.mts";

test("absolute and relative paths become ./ paths from the root, captions name each file", () => {
  const { markdown, command } = evidenceMarkdown(
    ["/repo/.screenshots/home.png", "prototype/screenshots/list-phone.png", ""],
    "app {name} (demo data)",
    "/repo",
  );
  assert.equal(
    markdown,
    "![app home (demo data)](./.screenshots/home.png)\n\n![app list-phone (demo data)](./prototype/screenshots/list-phone.png)",
  );
  assert.equal(
    command,
    "gh pr edit <n> --body-file <body.md> --attach ./.screenshots/home.png --attach ./prototype/screenshots/list-phone.png",
  );
});

test("a file outside the root is refused", () => {
  assert.throws(() => evidenceMarkdown(["/elsewhere/x.png"], "{name}", "/repo"), /outside/);
});
