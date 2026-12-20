import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, copyFileSync, chmodSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseApp, shouldInstall, withoutGitVars } from "./post-merge.mts";

test("needs --app and a plain prefix", () => {
  assert.equal(parseApp(["--app", "tack"]), "tack");
  assert.ok(typeof parseApp([]) !== "string");
  assert.ok(typeof parseApp(["--app", "x; rm -rf /"]) !== "string");
});

test("installs only when skills-lock.json changed, and only in the main checkout", () => {
  assert.equal(shouldInstall({ lockChanged: true, gitDir: "/r/.git", commonDir: "/r/.git" }), true);
  assert.equal(shouldInstall({ lockChanged: false, gitDir: "/r/.git", commonDir: "/r/.git" }), false);
  assert.equal(shouldInstall({ lockChanged: true, gitDir: "/r/.git/worktrees/w", commonDir: "/r/.git" }), false);
});

test("the installer gets no GIT_* variables", () => {
  assert.deepEqual(withoutGitVars({ GIT_DIR: "/x", PATH: "/bin" }, ["GIT_DIR"]), { PATH: "/bin" });
});

test("a real pull that changes skills-lock.json runs <app>-skills-install; one that doesn't, doesn't", () => {
  const dir = mkdtempSync(join(tmpdir(), "post-merge-"));
  const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });
  const origin = join(dir, "origin");
  mkdirSync(join(origin, "scripts"), { recursive: true });
  g(dir, "init", "-q", "-b", "main", origin);
  writeFileSync(join(origin, "commands.sh"), 'demo-skills-install() { echo "ran${GIT_DIR:+ with GIT_DIR}" >> installs.log; }\n');
  writeFileSync(join(origin, "skills-lock.json"), "{}\n");
  writeFileSync(join(origin, ".gitignore"), "installs.log\n");
  mkdirSync(join(origin, ".githooks"));
  writeFileSync(join(origin, ".githooks", "post-merge"), '#!/bin/sh\nexec node "$(git rev-parse --show-toplevel)/scripts/post-merge.mts" --app demo\n');
  chmodSync(join(origin, ".githooks", "post-merge"), 0o755);
  copyFileSync(new URL("./post-merge.mts", import.meta.url), join(origin, "scripts", "post-merge.mts"));
  g(origin, "add", "-A"); g(origin, "commit", "-qm", "init");
  const clone = join(dir, "clone");
  g(dir, "clone", "-q", origin, clone);
  g(clone, "config", "core.hooksPath", ".githooks");
  const log = join(clone, "installs.log");

  writeFileSync(join(origin, "README"), "x\n"); g(origin, "add", "-A"); g(origin, "commit", "-qm", "no lock change");
  g(clone, "pull", "-q");
  assert.equal(existsSync(log), false);

  writeFileSync(join(origin, "skills-lock.json"), '{"v":2}\n'); g(origin, "add", "-A"); g(origin, "commit", "-qm", "lock change");
  g(clone, "pull", "-q");
  assert.equal(readFileSync(log, "utf8"), "ran\n");
});
