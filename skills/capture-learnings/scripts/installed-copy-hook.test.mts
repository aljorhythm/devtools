import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { main, skillOf, writesIn } from "./installed-copy-hook.mts";

test("skillOf names the skill for a path in an installed-skills folder", () => {
  assert.equal(skillOf("/r/.claude/skills/dev-loop/SKILL.md"), "dev-loop");
  assert.equal(skillOf(".agents/skills/check-prs/scripts/check-prs.sh"), "check-prs");
  assert.equal(skillOf("/home/u/.claude/skills/ship-changes/SKILL.md"), "ship-changes");
  assert.equal(skillOf("skills/dev-loop/SKILL.md"), null); // a source
  assert.equal(skillOf("/r/.claude/settings.json"), null);
  assert.equal(skillOf("/r/.claude/skills/"), null);
});

test("writesIn finds a redirect, tee and sed -i into an installed skill, not a read", () => {
  assert.deepEqual(writesIn("echo x >> .claude/skills/dev-loop/SKILL.md"), [".claude/skills/dev-loop/SKILL.md"]);
  assert.deepEqual(writesIn("cat a | tee -a '.agents/skills/x/SKILL.md'"), [".agents/skills/x/SKILL.md"]);
  assert.deepEqual(writesIn("cd r && sed -i 's/a/b/' .claude/skills/x/scripts/y.sh"), [".claude/skills/x/scripts/y.sh"]);
  assert.deepEqual(writesIn("cat .claude/skills/x/SKILL.md; node .claude/skills/x/scripts/y.mts > out.txt"), []);
  assert.deepEqual(writesIn("sed -n 1,5p .claude/skills/x/SKILL.md"), []);
  assert.deepEqual(writesIn("cat > body.md <<'E'\necho x > .claude/skills/x/SKILL.md\nE"), []);
});

// A hook's JSON answer, each field a string ("" when it isn't there).
const answer = (out: string) => {
  const field = (o: unknown, key: string): unknown => (typeof o === "object" && o !== null ? Reflect.get(o, key) : undefined);
  const text = (o: unknown, key: string) => {
    const v = field(o, key);
    return typeof v === "string" ? v : "";
  };
  const json: unknown = JSON.parse(out);
  const hook = field(json, "hookSpecificOutput");
  return {
    hookSpecificOutput: { permissionDecision: text(hook, "permissionDecision"), permissionDecisionReason: text(hook, "permissionDecisionReason") },
  };
};
const ask = (input: object, copy = true) => main(JSON.stringify(input), () => copy);

test("an edit to an installed copy is denied, with where the source is", () => {
  const out = answer(ask({ tool_name: "Edit", tool_input: { file_path: "/r/.claude/skills/dev-loop/SKILL.md" } }));
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /installed copy of the dev-loop skill/);
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /skills-lock\.json/);
  assert.match(ask({ tool_name: "Bash", tool_input: { command: "sed -i s/a/b/ .claude/skills/x/SKILL.md" }, cwd: "/r" }), /deny/);
});

test("a source, a tracked skill, and anything else pass", () => {
  assert.equal(ask({ tool_name: "Edit", tool_input: { file_path: "/r/skills/dev-loop/SKILL.md" } }), "");
  assert.equal(ask({ tool_name: "Write", tool_input: { file_path: "/r/.claude/skills/own/SKILL.md" } }, false), "");
  assert.equal(ask({ tool_name: "Bash", tool_input: { command: "npx skills install --frozen-lockfile" } }), "");
  assert.equal(main("not json"), "");
});

// In a real repo: .claude/skills/ ignored is a copy; the same folder tracked is a source.
test("as a hook, in a repo: an ignored copy is denied, a tracked skill passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "installed-copy-"));
  const hook = fileURLToPath(new URL("./installed-copy-hook.mts", import.meta.url));
  const run = (file_path: string) => spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path }, cwd: dir }), encoding: "utf8" }).stdout;
  try {
    spawnSync("git", ["init", "-q", dir]);
    mkdirSync(join(dir, ".claude/skills/x"), { recursive: true });
    writeFileSync(join(dir, ".claude/skills/x/SKILL.md"), "x\n");
    assert.equal(run(join(dir, ".claude/skills/x/SKILL.md")), ""); // not ignored: a source
    writeFileSync(join(dir, ".gitignore"), ".claude/skills/\n");
    assert.match(run(join(dir, ".claude/skills/x/SKILL.md")), /"deny"/);
    assert.match(run(join(dir, ".claude/skills/new/scripts/a.sh")), /"deny"/); // a new file in a folder that isn't there yet
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("as a hook, outside any repo: a user-level copy is denied", () => {
  const dir = mkdtempSync(join(tmpdir(), "installed-copy-home-"));
  const hook = fileURLToPath(new URL("./installed-copy-hook.mts", import.meta.url));
  try {
    mkdirSync(join(dir, ".claude/skills/x"), { recursive: true });
    const r = spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_input: { file_path: join(dir, ".claude/skills/x/SKILL.md") } }), encoding: "utf8", env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } });
    assert.match(r.stdout, /"deny"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
