import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { docsOnly, pushedShas, changedFiles } from "./docs-only.mts";

test("docs are *.md, todo/ and docs/; anything else but the skills lock is code", () => {
  assert.equal(docsOnly(["README.md", "todo/x.md", "docs/adr/1.md", "docs/diagram.svg", "skills/a/SKILL.md"]), true);
  assert.equal(docsOnly(["README.md", "src/app.ts"]), false);
  assert.equal(docsOnly([]), true);
});

// The lock only lists pins of skills kept elsewhere: no test, build or image reads it, and CI doesn't install from it.
test("the skills lock needs no code checks either, alone or with docs; the skills themselves do", () => {
  assert.equal(docsOnly(["skills-lock.json"]), true);
  assert.equal(docsOnly(["skills-lock.json", "README.md"]), true);
  assert.equal(docsOnly(["skills-lock.json", "skills/app-tdd/scripts/run.mts"]), false);
  assert.equal(docsOnly(["skills-lock.json", ".claude/settings.json"]), false);
  assert.equal(docsOnly(["apps/web/skills-lock.json", "skills-lock.json5"]), false);
});

test("a deleted ref pushes nothing; other lines name the local sha", () => {
  const z = "0".repeat(40);
  assert.deepEqual(pushedShas(`refs/heads/a ${"a".repeat(40)} refs/heads/a ${z}\n(delete) ${z} refs/heads/b ${"b".repeat(40)}\n`), ["a".repeat(40)]);
  assert.deepEqual(pushedShas(""), []);
});

test("can't tell when git can't find the merge base", () => {
  assert.equal(changedFiles(["abc"], "origin/main", () => undefined), undefined);
});

test("a real push: docs only exits 0 and lists them, a code change exits 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "docs-only-"));
  const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }).trim();
  const origin = join(dir, "origin");
  mkdirSync(join(origin, "scripts"), { recursive: true });
  g(dir, "init", "-q", "-b", "main", origin);
  writeFileSync(join(origin, "README.md"), "# r\n");
  writeFileSync(join(origin, "app.ts"), "export {};\n");
  copyFileSync(new URL("./docs-only.mts", import.meta.url), join(origin, "scripts", "docs-only.mts"));
  g(origin, "add", "-A"); g(origin, "commit", "-qm", "init");
  const clone = join(dir, "clone");
  g(dir, "clone", "-q", origin, clone);
  const run = (stdin: string) => spawnSync("node", ["scripts/docs-only.mts", "--pre-push"], { cwd: clone, input: stdin, encoding: "utf8" });
  const line = () => `refs/heads/b ${g(clone, "rev-parse", "HEAD")} refs/heads/b ${"0".repeat(40)}\n`;

  g(clone, "switch", "-qc", "b");
  writeFileSync(join(clone, "README.md"), "# r, more\n");
  mkdirSync(join(clone, "todo"));
  writeFileSync(join(clone, "todo", "gone.md"), "x\n");
  g(clone, "add", "-A"); g(clone, "commit", "-qm", "docs");
  rmSync(join(clone, "todo", "gone.md"));
  g(clone, "add", "-A"); g(clone, "commit", "-qm", "drop a todo");
  let r = run(line());
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "README.md"); // the deleted todo isn't listed for doc-check

  writeFileSync(join(clone, "app.ts"), "export const a = 1;\n");
  g(clone, "add", "-A"); g(clone, "commit", "-qm", "code");
  r = run(line());
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");

  r = run(`(delete) ${"0".repeat(40)} refs/heads/b ${"a".repeat(40)}\n`);
  assert.equal(r.status, 0); // deleting a branch pushes nothing to check
});
