import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const script = fileURLToPath(new URL("./open-pr.sh", import.meta.url));
const GOOD = "## Summary\n\nx\n\n## Problem, and if we don't do this\n\ny\n\n## Sequence\n\nNo flow change.\n";

// A repo on branch feat/x, pushed to a local bare remote, and a stand-in gh that records its calls. `pr list`
// answers OPEN_PR (a URL, or nothing); `pr create` prints a new PR's URL.
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "open-pr-"));
  const repo = join(dir, "repo");
  const env = { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  const git = (...a: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...a], { cwd: existsSync(repo) ? repo : dir, encoding: "utf8", env });
  git("init", "-q", "--bare", join(dir, "remote.git"));
  git("init", "-q", repo);
  git("remote", "add", "origin", join(dir, "remote.git"));
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("push", "-q", "origin", "main");
  git("checkout", "-q", "-b", "feat/x");
  git("commit", "-q", "--allow-empty", "-m", "feat: x");
  git("push", "-q", "origin", "feat/x");
  mkdirSync(join(dir, "bin"));
  writeFileSync(
    join(dir, "bin", "gh"),
    `#!/usr/bin/env bash\necho "$*" >> "${join(dir, "calls")}"\ncase "$1 $2" in\n"pr list") [ -n "$OPEN_PR" ] && echo "$OPEN_PR"; exit 0 ;;\n"pr create") [ -n "$CREATE_FAILS" ] && { echo "boom" >&2; exit 1; }; echo "https://github.com/o/r/pull/9" ;;\nesac\n`,
    { mode: 0o755 },
  );
  writeFileSync(join(dir, "body.md"), GOOD);
  const run = (args: string[], more: Record<string, string> = {}) => spawnSync("bash", [script, ...args], { cwd: repo, encoding: "utf8", env: { ...env, ...more } });
  const calls = () => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8") : "");
  return { dir, repo, git, run, calls, body: join(dir, "body.md"), done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("opens a draft, assigned, naming the branch; prints the URL and what's next", () => {
  const f = fixture();
  try {
    const r = f.run(["feat: x", f.body, "--base", "main", "--repo", "o/r"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(f.calls(), /^pr create --repo o\/r --base main --draft --assignee @me --head feat\/x --title feat: x --body-file .*body\.md$/m);
    assert.match(r.stdout, /^https:\/\/github\.com\/o\/r\/pull\/9$/m);
    assert.match(r.stdout, /dev-loop\/scripts\/pr-listen\.mts https:\/\/github\.com\/o\/r\/pull\/9/);
    assert.match(r.stdout, /gh pr ready https:\/\/github\.com\/o\/r\/pull\/9/);
  } finally {
    f.done();
  }
});

test("the branch already has an open PR: prints it and creates nothing", () => {
  const f = fixture();
  try {
    const r = f.run(["feat: x", f.body], { OPEN_PR: "https://github.com/o/r/pull/4" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /already has an open PR; nothing created/);
    assert.match(r.stdout, /^https:\/\/github\.com\/o\/r\/pull\/4$/m);
    assert.doesNotMatch(f.calls(), /pr create/);
  } finally {
    f.done();
  }
});

test("a body without its Problem or Sequence section, or failing the repo's doc-check: exit 3, nothing created", () => {
  const f = fixture();
  try {
    writeFileSync(f.body, "## Summary\n\nx\n");
    const r = f.run(["feat: x", f.body]);
    assert.equal(r.status, 3);
    assert.match(r.stderr, /no "## Problem, and if we don't do this" section/);
    assert.match(r.stderr, /no "## Sequence" section/);
    writeFileSync(f.body, GOOD);
    mkdirSync(join(f.repo, "scripts"));
    writeFileSync(join(f.repo, "scripts", "doc-check.mts"), `console.error("doc-check: " + process.argv[2] + ": a ; in a diagram"); process.exit(1);\n`);
    const d = f.run(["feat: x", f.body]);
    assert.equal(d.status, 3);
    assert.match(d.stderr, /body\.md: a ; in a diagram/);
    assert.doesNotMatch(f.calls(), /pr create/);
  } finally {
    f.done();
  }
});

test("not pushed, on the trunk, or no body file: exit 2, nothing created", () => {
  const f = fixture();
  try {
    f.git("commit", "-q", "--allow-empty", "-m", "more");
    const r = f.run(["feat: x", f.body]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Push first: git push -u origin feat\/x/);
    assert.equal(f.run(["feat: x", join(f.dir, "nope.md")]).status, 2);
    assert.equal(f.run(["feat: x"]).status, 2);
    f.git("checkout", "-q", "main");
    assert.match(f.run(["feat: x", f.body]).stderr, /on main\. A PR comes from a branch/);
    assert.equal(f.calls(), "");
  } finally {
    f.done();
  }
});

test("gh pr create fails: exit 1 with gh's message", () => {
  const f = fixture();
  try {
    const r = f.run(["feat: x", f.body], { CREATE_FAILS: "1" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /gh pr create failed/);
  } finally {
    f.done();
  }
});

// A handover is found by its label and read by its section: both are the script's to check, not the session's to remember.
test("--handover: needs a Handover section, and labels the PR; --local adds its label, implies it, and needs a word on screenshots", () => {
  const f = fixture();
  try {
    const none = f.run(["docs: x", f.body, "--handover"]);
    assert.equal(none.status, 3);
    assert.match(none.stderr, /no "## Handover" section/);
    assert.doesNotMatch(f.calls(), /pr create/);
    writeFileSync(f.body, GOOD + "\n## Handover\n\nFor this repo's session. Nothing is left.\n");
    const one = f.run(["docs: x", f.body, "--handover"]);
    assert.equal(one.status, 0, one.stderr);
    assert.match(f.calls(), /^pr create --label handover --draft --assignee @me --head feat\/x /m);
    const silent = f.run(["docs: x", f.body, "--local"]);
    assert.equal(silent.status, 3);
    assert.match(silent.stderr, /screenshot/);
    assert.doesNotMatch(f.calls(), /--label local/);
    writeFileSync(f.body, GOOD + "\n## Handover\n\nFor a local session. A screenshot of each step goes in this description.\n");
    const both = f.run(["docs: x", f.body, "--local"]);
    assert.equal(both.status, 0, both.stderr);
    assert.match(f.calls(), /^pr create --label handover --label local --draft /m);
  } finally {
    f.done();
  }
});

test("--handover, and gh refuses (a label that isn't there): exit 1, and how to make the labels", () => {
  const f = fixture();
  try {
    writeFileSync(f.body, GOOD + "\n## Handover\n\nx\n");
    const r = f.run(["docs: x", f.body, "--handover"], { CREATE_FAILS: "1" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /gh label create handover/);
    const plain = f.run(["docs: x", f.body], { CREATE_FAILS: "1" });
    assert.doesNotMatch(plain.stderr, /gh label create/);
  } finally {
    f.done();
  }
});

test("a big PR is opened all the same, with a word on splitting it; tests and lock files don't count", () => {
  const f = fixture();
  try {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n") + "\n";
    writeFileSync(join(f.repo, "app.test.ts"), lines(900));
    writeFileSync(join(f.repo, "package-lock.json"), lines(900));
    writeFileSync(join(f.repo, "app.ts"), lines(40));
    f.git("add", "-A");
    f.git("commit", "-q", "-m", "feat: small, with big tests");
    f.git("push", "-q", "origin", "feat/x");
    const small = f.run(["feat: x", f.body]);
    assert.equal(small.status, 0, small.stderr);
    assert.doesNotMatch(small.stderr, /split/);

    writeFileSync(join(f.repo, "app.ts"), lines(401));
    writeFileSync(join(f.repo, "other.ts"), lines(10));
    f.git("add", "-A");
    f.git("commit", "-q", "-m", "feat: big");
    f.git("push", "-q", "origin", "feat/x");
    const big = f.run(["feat: x", f.body]);
    assert.equal(big.status, 0, big.stderr);
    assert.match(big.stdout, /pull\/9/);
    assert.match(big.stderr, /411 lines in 2 files.*over 400/);
    assert.match(big.stderr, /split/);
    const raised = f.run(["feat: x", f.body], { OPEN_PR_MAX_LINES: "500" });
    assert.doesNotMatch(raised.stderr, /split/);
  } finally {
    f.done();
  }
});
