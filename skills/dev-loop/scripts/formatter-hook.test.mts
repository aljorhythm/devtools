import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { refusal } from "./formatter-hook.mts";

const here = () => true; // installed in node_modules
const absent = () => false;

test("@latest is refused by any runner, installed or not", () => {
  for (const c of ["npx prettier@latest --write .", "npx --yes prettier@latest --check a.md", "pnpm dlx @biomejs/biome@latest format .", "bunx eslint@next ."])
    assert.match(refusal(c, here) ?? "", /newest .* pins/, c);
});

test("dlx and bunx with no version are refused: they always download", () => {
  assert.match(refusal("pnpm dlx prettier --write .", here) ?? "", /downloads the newest prettier every time/);
  assert.match(refusal("yarn dlx eslint .", here) ?? "", /downloads the newest eslint/);
  assert.match(refusal("bunx @biomejs/biome check .", here) ?? "", /downloads the newest biome/);
});

test("npx with no version: fine when installed, refused when it would download", () => {
  assert.equal(refusal("npx prettier --check .", here), null);
  assert.match(refusal("npx prettier --check .", absent) ?? "", /isn't installed here/);
  assert.match(refusal("cd app && npx -y oxlint", absent) ?? "", /isn't installed here/);
});

test("a named version, other tools, and text that only mentions one pass", () => {
  assert.equal(refusal("npx prettier@3.6.2 --write a.md", absent), null);
  assert.equal(refusal("pnpm dlx @biomejs/biome@2.1.0 format .", absent), null);
  assert.equal(refusal("npx skills install --frozen-lockfile", absent), null);
  assert.equal(refusal("npx playwright@latest --version", absent), null);
  assert.equal(refusal("pnpm prettier --check . && pnpm exec eslint .", absent), null);
  assert.equal(refusal('git commit -m "never npx prettier@latest"', absent), null);
  assert.equal(refusal("cat > a.md <<'E'\nnpx prettier@latest\nE", absent), null);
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

test("as a hook: looks for the tool in the folder the command runs in", () => {
  const dir = mkdtempSync(join(tmpdir(), "formatter-hook-"));
  const hook = fileURLToPath(new URL("./formatter-hook.mts", import.meta.url));
  const run = (command: string) => spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_input: { command }, cwd: dir }), encoding: "utf8" }).stdout;
  try {
    const out = answer(run("npx prettier --write ."));
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /isn't installed here/);
    mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
    writeFileSync(join(dir, "node_modules/.bin/prettier"), "");
    assert.equal(run("npx prettier --write ."), "");
    assert.match(run("npx prettier@latest --write ."), /"deny"/);
    assert.equal(run("cd elsewhere && npx eslint ."), ""); // runs somewhere else: can't tell
    assert.equal(run("ls"), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
