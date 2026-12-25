import { test } from "node:test";
import assert from "node:assert/strict";
import { description, prose, report, scriptsNamed, skillsNamed, standingInstructions, testFor } from "./skill-audit.mts";

const text = `---
name: a
description: "Does a thing. Use when asked."
---

# A

Always run the check before every push. *(Source: it was skipped once.)*

\`\`\`bash
never-a-rule --always   # inside a fence: not prose
node scripts/run.mts
\`\`\`

See [b](../b/SKILL.md), \`c\` and [gone](../gone/SKILL.md). The helper is \`scripts/help.sh\`.
Nothing to see on this line.
`;

test("prose drops fenced lines and keeps line numbers", () => {
  const lines = prose(text);
  assert.equal(lines[10], "");
  assert.equal(lines[7], "Always run the check before every push. *(Source: it was skipped once.)*");
});

test("standingInstructions: lines that say every time, outside code", () => {
  assert.deepEqual(standingInstructions(text).map((t) => t.line), [8]);
});

test("scriptsNamed and skillsNamed", () => {
  assert.deepEqual(scriptsNamed(text), ["help.sh", "run.mts"]);
  assert.deepEqual(skillsNamed(text, ["a", "b", "c"], "a"), ["b", "c", "gone"]);
});

test("description and testFor", () => {
  assert.equal(description(text), "Does a thing. Use when asked.");
  assert.equal(testFor("x.sh"), "x.test.mts");
});

test("report: size, untested and missing scripts, a link to a skill that isn't here", () => {
  const out = report({ name: "a", text, scripts: ["run.mts", "run.test.mts", "extra.sh"] }, ["a", "b", "c"]).join("\n");
  assert.match(out, /^## a\n- \*\*Size:\*\* \d+ lines, 1 sources cited, description 29 characters/);
  assert.match(out, /\*\*Scripts:\*\* run\.mts, extra\.sh; no test: extra\.sh/);
  assert.match(out, /\*\*Names a script that isn't there:\*\* help\.sh/);
  assert.match(out, /\*\*Has a script it never names:\*\* extra\.sh/);
  assert.match(out, /\*\*Names other skills:\*\* b, c/);
  assert.match(out, /\*\*Links a skill that isn't here:\*\* gone/);
  assert.match(out, /\*\*Standing instructions \(1\)/);
  assert.match(out, / {2}- 8: Always run the check/);
  // a script another skill has isn't missing; a file that isn't a script isn't counted
  const again = report({ name: "a", text, scripts: ["run.mts", "run.test.mts", "unit.service"] }, ["a", "b", "c"], ["help.sh"]).join("\n");
  assert.doesNotMatch(again, /isn't there|no test|never names/);
});
