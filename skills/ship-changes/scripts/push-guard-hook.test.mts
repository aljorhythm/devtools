import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { code, refusal } from "./push-guard-hook.mts";

test("git push --force or -f with no lease is refused; a lease passes", () => {
  for (const c of ["git push --force", "git push -f origin feat/x", "cd a && git push -uf origin feat/x", "git -C ../r push --force origin x"])
    assert.match(refusal(c) ?? "", /force-with-lease/, c);
  for (const c of ["git push --force-with-lease", "git push --force-with-lease=feat/x:abc123 origin feat/x", "git push --force-if-includes --force-with-lease", "git push -u origin feat/x", "git push -q origin --delete feat/x"])
    assert.equal(refusal(c), null, c);
});

test("--no-verify passes: whether the conditions allow it is a judgement", () => {
  assert.equal(refusal("git commit --no-verify -m x"), null);
  assert.equal(refusal("git push --force-with-lease --no-verify"), null);
  assert.match(refusal("git push --force --no-verify") ?? "", /force-with-lease/); // the force is still refused
});

test("a push to main, master or develop is refused, however it's spelt", () => {
  for (const c of ["git push origin main", "git push origin HEAD:master", "git push -u origin feat/x:refs/heads/develop", "git push origin feat/x main"])
    assert.match(refusal(c) ?? "", /lands through a PR/, c);
  assert.match(refusal("git push", "main") ?? "", /pushes main/);
  assert.equal(refusal("git push", "feat/x"), null);
  assert.equal(refusal("git push origin feat/main-menu", "main"), null); // a branch that only contains the word
  assert.equal(refusal("cd ../other && git push", "main"), null); // runs somewhere else: the branch here says nothing
  assert.equal(refusal("git -C ../other push", "main"), null);
});

test("git reset --soft onto a remote branch is refused; onto the merge base passes", () => {
  assert.match(refusal("git reset --soft origin/main") ?? "", /merge base/);
  assert.equal(refusal('git reset --soft "$(git merge-base origin/main HEAD)"'), null);
  assert.equal(refusal("git reset --hard origin/main"), null);
});

test("text that only mentions a refused command passes", () => {
  assert.equal(refusal('git commit -m "docs: never git push --force; use a lease"'), null);
  assert.equal(refusal("cat > body.md <<'E'\nRun git push --force\nand git push origin main\nE\ngit status"), null);
  assert.equal(refusal("grep -rn 'git push --force' skills/"), null);
  assert.equal(code("echo 'a b' \"c \\\" d\" e"), "echo '' \"\" e");
});

test("SHIP_GUARD=off lets a command through", () => {
  assert.equal(refusal("SHIP_GUARD=off git push origin main"), null);
});

const hook = fileURLToPath(new URL("./push-guard-hook.mts", import.meta.url));
const run = (command: string) => spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_input: { command }, cwd: "/" }), encoding: "utf8" });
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
    hookSpecificOutput: { hookEventName: text(hook, "hookEventName"), permissionDecision: text(hook, "permissionDecision"), permissionDecisionReason: text(hook, "permissionDecisionReason") },
  };
};

test("as a hook: a deny answer for a refused command, nothing otherwise", () => {
  const out = answer(run("git push --force origin feat/x").stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /force-with-lease/);
  assert.equal(run("git push --force-with-lease").stdout, "");
  assert.equal(run("ls").stdout, "");
  const bad = spawnSync(process.execPath, [hook], { input: "not json", encoding: "utf8" });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, "");
});

test("gh pr create is refused: open-pr.sh opens a PR; other gh commands, and text that mentions it, pass", () => {
  for (const c of ["gh pr create --title x --body y", "cd ../r && gh pr create --draft --fill", "git push -u origin feat/x && gh pr create -t x -F body.md", "gh -R o/r pr create --fill"])
    assert.match(refusal(c) ?? "", /open-pr\.sh/, c);
  for (const c of ["gh pr list", "gh pr edit 3 --body-file b.md", "gh pr ready 3", "scripts/open-pr.sh 'feat: x' body.md", 'git commit -m "used gh pr create by hand"', "gh issue create --title x"])
    assert.equal(refusal(c), null, c);
  assert.equal(refusal("SHIP_GUARD=off gh pr create --fill"), null);
});

test("as a hook: gh pr create alone, with no git in the command, is still refused", () => {
  const hook = fileURLToPath(new URL("./push-guard-hook.mts", import.meta.url));
  const r = spawnSync("node", [hook], { input: JSON.stringify({ tool_input: { command: "gh pr create --fill" }, cwd: "/" }), encoding: "utf8" });
  assert.match(r.stdout, /"deny"/);
  assert.match(r.stdout, /open-pr\.sh/);
});
