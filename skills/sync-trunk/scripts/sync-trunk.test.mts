import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buckets, collapse, commitTypes, decide, depsDiff, envNames, installCommand, list, shadowed, skillsDiff, type State } from "./sync-trunk.mts";

test("list caps and counts the rest", () => {
  assert.equal(list(["a", "b", "c"], 2), "a, b, +1 more");
  assert.equal(list(["a", "", "b"], 5), "a, b");
});

test("buckets sort changed files by path", () => {
  assert.deepEqual(buckets("package.json"), ["deps"]);
  assert.deepEqual(buckets("apps/web/package.json"), ["deps"]);
  assert.deepEqual(buckets("skills-lock.json"), ["skills"]);
  assert.deepEqual(buckets(".claude/skills/dev-loop/SKILL.md"), ["skills"]);
  assert.deepEqual(buckets("drizzle/0003_add.sql"), ["migrations"]);
  assert.deepEqual(buckets(".github/workflows/ci.yml"), ["ci"]);
  assert.deepEqual(buckets("CLAUDE.md"), ["agent"]);
  assert.deepEqual(buckets(".claude/settings.json"), ["agent"]);
  assert.deepEqual(buckets(".env.example"), ["secrets"]);
  assert.deepEqual(buckets("src/app.ts"), []);
});

test("depsDiff: added, removed, changed, with major bumps marked", () => {
  const before = JSON.stringify({ dependencies: { next: "15.1.0", zod: "3.0.0" }, devDependencies: { vitest: "2.0.0" } });
  const after = JSON.stringify({ dependencies: { next: "16.0.0", zod: "3.0.0", drizzle: "1.0.0" } });
  assert.deepEqual(depsDiff(before, after, "package.json"), ["+ drizzle 1.0.0", "- vitest", "next 15.1.0 → 16.0.0 (major)"]);
  assert.deepEqual(depsDiff("{}", after, "web/package.json")[0], "+ drizzle 1.0.0 (web/package.json)");
  assert.deepEqual(depsDiff("not json", "{}", "package.json"), []);
});

test("skillsDiff tells a content change from a pin-only move", () => {
  const before = JSON.stringify({ skills: { a: { computedHash: "1", ref: "x" }, b: { computedHash: "2", ref: "x" }, gone: { computedHash: "9" } } });
  const after = JSON.stringify({ skills: { a: { computedHash: "1b", ref: "y" }, b: { computedHash: "2", ref: "y" }, nu: { computedHash: "3" } } });
  assert.equal(skillsDiff(before, after), "added nu; removed gone; updated a; pin moved only b");
  assert.equal(skillsDiff("", after), "added a, b, nu");
});

test("commitTypes counts by type, most first", () => {
  assert.equal(commitTypes(["feat: a", "fix(x): b", "feat!: c", "Merge thing"]), "feat 2, fix 1, other 1");
  assert.equal(commitTypes(["no type"]), "other 1");
});

test("collapse folds identical subjects into the newest", () => {
  assert.deepEqual(
    collapse([{ hash: "c3", subject: "chore: bump" }, { hash: "b2", subject: "feat: x" }, { hash: "a1", subject: "chore: bump" }]),
    ["c3 chore: bump (×2)", "b2 feat: x"],
  );
});

const s = (over: Partial<State>): State => ({
  trunk: "main", branch: "main", head: "h", tip: "t", base: "h", dirty: 0, headOnTip: true, pr: "", trunkInOtherWorktree: false, ...over,
});

test("decide: never moves with uncommitted changes or local commits, never rebases", () => {
  assert.deepEqual(decide(s({ head: "t", base: "t" })), { kind: "current" });
  assert.deepEqual(decide(s({})), { kind: "ff" });
  assert.equal(decide(s({ dirty: 2 })).kind, "skip");
  assert.match((decide(s({ headOnTip: false })) as { why: string }).why, /local commits/);
  assert.match((decide(s({ branch: "" })) as { why: string }).why, /detached/);
  assert.deepEqual(decide(s({ branch: "feat/x", pr: "MERGED #12" })), { kind: "leave", detached: false, why: "PR #12 merged" });
  assert.deepEqual(decide(s({ branch: "feat/x", pr: "CLOSED #3", trunkInOtherWorktree: true })), { kind: "leave", detached: true, why: "PR #3 closed" });
  assert.match((decide(s({ branch: "feat/x", pr: "OPEN #4" })) as { why: string }).why, /PR #4 open/);
  assert.match((decide(s({ branch: "feat/x" })) as { why: string }).why, /on feat\/x\)/);
});

test("installCommand prefers the app's own install", () => {
  assert.equal(installCommand("tack-install() {\n  pnpm i\n}\n", () => true), "source commands.sh && tack-install");
  assert.equal(installCommand(null, (f) => f === "pnpm-lock.yaml"), "pnpm install --frozen-lockfile");
  assert.equal(installCommand("other() {}", () => false), null);
});

test("envNames: names on added lines only, never values", () => {
  assert.deepEqual(envNames("+++ b/.env.example\n+NEW_KEY=secret-value\n-OLD_KEY=x\n+API_URL=https://x"), ["API_URL", "NEW_KEY"]);
});

// End to end, on a real clone: a fast-forward of the trunk, then a skip with uncommitted changes.
test("syncs a clone that's behind, and only that repo", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-trunk-"));
  const sh = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const script = fileURLToPath(new URL("./sync-trunk.mts", import.meta.url));
  const run = (cwd: string) => spawnSync(process.execPath, [script, "--no-install"], { cwd, encoding: "utf8", env: { ...process.env, PATH: process.env.PATH, GH_TOKEN: "" } });
  try {
    const origin = join(dir, "origin.git");
    const up = join(dir, "up");
    const me = join(dir, "me");
    sh(dir, "init", "-q", "--bare", "-b", "main", origin);
    sh(dir, "clone", "-q", origin, up);
    writeFileSync(join(up, "a.txt"), "1\n");
    sh(up, "add", ".");
    sh(up, "commit", "-q", "-m", "feat: first");
    sh(up, "push", "-q", "origin", "HEAD:main");
    sh(dir, "clone", "-q", origin, me);

    writeFileSync(join(up, "package.json"), JSON.stringify({ dependencies: { zod: "4.0.0" } }));
    writeFileSync(join(up, "CLAUDE.md"), "rules\n");
    sh(up, "add", ".");
    sh(up, "commit", "-q", "-m", "feat: add zod");
    sh(up, "push", "-q", "origin", "HEAD:main");

    let r = run(me);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^## me: synced/);
    assert.match(r.stdout, /\*\*Commits:\*\* feat 1/);
    assert.match(r.stdout, /\+ zod 4\.0\.0/);
    assert.match(r.stdout, /agent docs\/workflow \(read them\): CLAUDE\.md/);
    assert.match(r.stdout, /fast-forwarded main; installs skipped/);
    assert.equal(sh(me, "rev-parse", "HEAD"), sh(up, "rev-parse", "HEAD"));

    r = run(me);
    assert.equal(r.stdout.trim(), "## me: already current");

    writeFileSync(join(up, "a.txt"), "2\n");
    sh(up, "commit", "-q", "-am", "fix: two");
    sh(up, "push", "-q", "origin", "HEAD:main");
    writeFileSync(join(me, "a.txt"), "mine\n");
    r = run(me);
    assert.match(r.stdout, /^## me: skipped \(1 uncommitted change/);
    assert.equal(spawnSync("git", ["diff", "--quiet"], { cwd: me }).status, 1, "the uncommitted change is still there");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// After a sync that installs, an ignored .agents/ (where the skills CLI installs; .claude/skills links into it) stays;
// one git doesn't ignore would dirty the checkout, so it goes.
test("keeps an ignored .agents/ after a sync, removes one that isn't ignored", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-trunk-agents-"));
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const sh = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env });
    assert.equal(r.status, 0, r.stderr);
  };
  const script = fileURLToPath(new URL("./sync-trunk.mts", import.meta.url));
  const skill = (me: string) => join(me, ".agents", "skills", "x", "SKILL.md");
  try {
    for (const [name, ignore] of [["ignored", ".agents/\n"], ["stray", ""]] as const) {
      const origin = join(dir, `${name}.git`);
      const up = join(dir, `${name}-up`);
      const me = join(dir, name);
      sh(dir, "init", "-q", "--bare", "-b", "main", origin);
      sh(dir, "clone", "-q", origin, up);
      writeFileSync(join(up, ".gitignore"), ignore);
      writeFileSync(join(up, "a.txt"), "1\n");
      sh(up, "add", ".");
      sh(up, "commit", "-q", "-m", "feat: first");
      sh(up, "push", "-q", "origin", "HEAD:main");
      sh(dir, "clone", "-q", origin, me);
      writeFileSync(join(up, "a.txt"), "2\n");
      sh(up, "commit", "-q", "-am", "fix: two");
      sh(up, "push", "-q", "origin", "HEAD:main");
      mkdirSync(join(me, ".agents", "skills", "x"), { recursive: true });
      writeFileSync(skill(me), "# x\n");

      // With installs on: nothing to install here (no dependency or skill changes), so nothing reaches the network.
      const r = spawnSync(process.execPath, [script], { cwd: me, encoding: "utf8", env: { ...env, GH_TOKEN: "" } });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, new RegExp(`^## ${name}: synced`));
      assert.equal(existsSync(skill(me)), name === "ignored", `${name}: .agents/ ${name === "ignored" ? "kept" : "removed"}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// An installed skill is reached through a symlink (.claude/skills/<name> -> ../../.agents/skills/<name>): run that way,
// the script still runs, rather than exiting 0 having done nothing.
test("runs when started through a symlink to its folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-trunk-link-"));
  try {
    symlinkSync(fileURLToPath(new URL(".", import.meta.url)), join(dir, "scripts"));
    const r = spawnSync(process.execPath, [join(dir, "scripts", "sync-trunk.mts"), "--no-install"], { cwd: dir, encoding: "utf8", env: { ...process.env, GH_TOKEN: "" } });
    assert.match(r.stdout, /^## /m, `no report: ${r.stdout}${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shadowed: pinned skills with a different copy in the user's own folder", () => {
  const files: Record<string, string> = {
    "repo/a/SKILL.md": "new", "user/a/SKILL.md": "old", // differs
    "repo/b/SKILL.md": "same", "user/b/SKILL.md": "same",
    "repo/c/SKILL.md": "only here",
    "user/d/SKILL.md": "not pinned",
  };
  const read = (path: string) => files[path] ?? null;
  assert.deepEqual(shadowed(JSON.stringify({ skills: { c: {}, b: {}, a: {} } }), "repo", "user", read), ["a"]);
  assert.deepEqual(shadowed("not json", "repo", "user", read), []);
});

// Nothing landed, but the installed skills aren't the lock's (a new worktree, a pull made by hand): installs them once,
// and names an old copy in the user's own folder. A stand-in npx records the call.
test("already current: installs the pinned skills when they weren't the last installed, once", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-trunk-skills-"));
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const sh = (cwd: string, ...args: string[]) => assert.equal(spawnSync("git", args, { cwd, encoding: "utf8", env }).status, 0);
  const script = fileURLToPath(new URL("./sync-trunk.mts", import.meta.url));
  try {
    const origin = join(dir, "origin.git"), me = join(dir, "me"), bin = join(dir, "bin"), home = join(dir, "home"), calls = join(dir, "calls");
    sh(dir, "init", "-q", "--bare", "-b", "main", origin);
    sh(dir, "clone", "-q", origin, me);
    writeFileSync(join(me, ".gitignore"), ".claude/\n");
    writeFileSync(join(me, "skills-lock.json"), JSON.stringify({ skills: { x: {} } }));
    sh(me, "add", ".");
    sh(me, "commit", "-q", "-m", "feat: first");
    sh(me, "push", "-q", "origin", "HEAD:main");
    sh(me, "fetch", "-q");
    for (const [root, text] of [[join(me, ".claude"), "new"], [home, "old"]] as const) {
      mkdirSync(join(root, "skills", "x"), { recursive: true });
      writeFileSync(join(root, "skills", "x", "SKILL.md"), text);
    }
    mkdirSync(bin);
    writeFileSync(join(bin, "npx"), `#!/usr/bin/env bash\necho "$*" >> "${calls}"\n`, { mode: 0o755 });
    const run = () => spawnSync(process.execPath, [script], { cwd: me, encoding: "utf8", env: { ...env, GH_TOKEN: "", PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: home } });

    let r = run();
    assert.match(r.stdout, /^## me: already current/);
    assert.match(r.stdout, /\*\*Old copies outside the repo:\*\* x in the user's own skills folder/);
    assert.match(r.stdout, /\*\*Actions:\*\* installed the skills skills-lock\.json pins/);
    assert.equal(readFileSync(calls, "utf8"), "-y skills install --frozen-lockfile --force\n");

    r = run();
    assert.doesNotMatch(r.stdout, /Actions/);
    assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 1, "not installed again");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
