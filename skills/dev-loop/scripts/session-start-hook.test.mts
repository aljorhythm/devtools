import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const hook = fileURLToPath(new URL("./session-start-hook.sh", import.meta.url));
const sh = (cwd: string, command: string) => spawnSync("bash", ["-c", command], { cwd, encoding: "utf8" });

// A repo with a skills-lock.json and no remote, and a stand-in npx that writes each call's folder to a log.
const setUp = (npxExit = 0) => {
  const tmp = mkdtempSync(join(tmpdir(), "session-start-hook-"));
  const repo = join(tmp, "repo"), bin = join(tmp, "bin"), calls = join(tmp, "calls");
  mkdirSync(repo);
  mkdirSync(bin);
  writeFileSync(join(bin, "npx"), `#!/usr/bin/env bash\necho "$PWD: $*" >> "${calls}"\nexit ${npxExit}\n`, { mode: 0o755 });
  writeFileSync(join(repo, "skills-lock.json"), '{"skills":{}}\n');
  sh(repo, "git init -q -b main && git add -A && git -c user.name=t -c user.email=t@example.com commit -qm first");
  const start = (cwd = repo) =>
    spawnSync("bash", [hook], { input: JSON.stringify({ cwd }), encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: join(tmp, "home") } }).stdout;
  const installs = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
  return { tmp, repo, start, installs };
};
// Every session is told the routine; what the hook found to say about this checkout comes before it.
const ROUTINE = /\n*How a session works in this repo[\s\S]*$/;
const all = (out: string) => {
  const field = (o: unknown, key: string): unknown => (typeof o === "object" && o !== null ? Reflect.get(o, key) : undefined);
  const context = field(field(JSON.parse(out), "hookSpecificOutput"), "additionalContext");
  return typeof context === "string" ? context : "";
};
const said = (out: string) => all(out).replace(ROUTINE, "");

test("every session is told the routine, whether or not there is anything else to say", () => {
  const { tmp, start } = setUp();
  try {
    start(); // installs, and says so
    const second = all(start()); // nothing about the checkout this time
    assert.match(second, /^How a session works in this repo/);
    assert.match(second, /Before any code change, load this app's test-first skill/);
    assert.match(second, /One behaviour per PR/);
    assert.match(second, /check-prs/);
    assert.match(second, /Needs you:/);
    assert.match(second, /Question:/);
    assert.match(second, /a plain 'yes' means your recommendation/);
    assert.match(second, /never have to type/);
  } finally {
    rmSync(tmp, { recursive: true });
  }
});

test("a repo with a northstar.md: every session is told to read it first, and to work toward it in small steps", () => {
  const { tmp, repo, start } = setUp();
  try {
    assert.doesNotMatch(all(start()), /northstar\.md/); // none yet: nothing said about one
    writeFileSync(join(repo, "northstar.md"), "# North star\n");
    const told = all(start());
    assert.match(told, /Read northstar\.md first/);
    assert.match(told, /small, lean steps/);
    assert.ok(told.indexOf("northstar.md") < told.indexOf("Before any code change"), "before the other lines");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("skills never installed from this lock: installs them, then says nothing while the lock is the same", () => {
  const { tmp, repo, start, installs } = setUp();
  try {
    assert.match(said(start()), /^Installed the skills .*skills-lock\.json pins/);
    assert.deepEqual(installs(), [`${repo}: skills install --frozen-lockfile --force`]);
    assert.equal(said(start()), "");
    assert.equal(installs().length, 1);
  } finally {
    rmSync(tmp, { recursive: true });
  }
});

test("the lock changed since the last install: installs again", () => {
  const { tmp, repo, start, installs } = setUp();
  try {
    start();
    writeFileSync(join(repo, "skills-lock.json"), '{"skills":{"a":{}}}\n');
    assert.match(said(start()), /Installed the skills/);
    assert.equal(installs().length, 2);
  } finally {
    rmSync(tmp, { recursive: true });
  }
});

test("a linked worktree: its own skills and the main checkout's", () => {
  const { tmp, repo, start, installs } = setUp();
  try {
    const tree = join(tmp, "tree");
    sh(repo, `git worktree add -q ${tree} -b work`);
    start(tree);
    assert.deepEqual(installs().map((line) => line.split(":")[0]).sort(), [repo, tree].sort());
    assert.equal(said(start(tree)), "");
  } finally {
    rmSync(tmp, { recursive: true });
  }
});

test("the install fails: says how to do it by hand, and tries again next time", () => {
  const { tmp, start, installs } = setUp(1);
  try {
    assert.match(said(start()), /^Couldn't install the skills .*npx skills install --frozen-lockfile --force/);
    start();
    assert.equal(installs().length, 2);
  } finally {
    rmSync(tmp, { recursive: true });
  }
});

test("no skills-lock.json: nothing to do", () => {
  const { tmp, repo, start, installs } = setUp();
  try {
    sh(repo, "git rm -q skills-lock.json && git -c user.name=t -c user.email=t@example.com commit -qm none");
    assert.equal(said(start()), "");
    assert.deepEqual(installs(), []);
  } finally {
    rmSync(tmp, { recursive: true });
  }
});

test("a pinned skill with a different copy in the user's own folder: names it, every time", () => {
  const { tmp, repo, start } = setUp();
  try {
    writeFileSync(join(repo, "skills-lock.json"), '{"skills":{"x":{},"y":{}}}\n');
    for (const [root, x, y] of [[join(repo, ".claude"), "new", "same"], [join(tmp, "home"), "old", "same"]] as const) {
      for (const [name, text] of [["x", x], ["y", y]] as const) {
        mkdirSync(join(root, "skills", name), { recursive: true });
        writeFileSync(join(root, "skills", name, "SKILL.md"), text);
      }
    }
    start();
    assert.match(said(start()), /^Old copies in the user's own skills folder .* differ from this repo's: x\. .*npx skills remove x -g -y/);
  } finally {
    rmSync(tmp, { recursive: true });
  }
});
