import { test } from "node:test";
import assert from "node:assert/strict";
import { ownList, scopeOf, sinceLive, type Git } from "./change-scope.mts";

const DOCS = { docsOnly: true, deploy: false };
const TOOLING = { docsOnly: false, deploy: false };
const DEPLOYS = { docsOnly: false, deploy: true };

test("what each kind of change needs", () => {
  const cases: [string[], typeof DOCS][] = [
    [["development.md"], DOCS],
    [["todo/a.md", "docs/ops/ci.md", "docs/design/shot.png", "CLAUDE.md"], DOCS],
    [["skills-lock.json"], DOCS],
    [["skills-lock.json", "todo/a.md"], DOCS],
    [["skills/app-ops/SKILL.md", "skills-lock.json", ".claude/settings.json"], TOOLING],
    [["scripts/todo.mts", ".githooks/pre-push", "scripts/doc-check.mts"], TOOLING],
    [["src/server/app.ts"], DEPLOYS],
    [["package-lock.json"], DEPLOYS],
    [["docs/a.md", "skills-lock.json", "src/index.html"], DEPLOYS],
  ];
  for (const [files, want] of cases) assert.deepEqual(scopeOf(files), want, files.join(" "));
});

test("a change to the rule, or to the deploy itself, deploys to prove it", () => {
  for (const file of ["scripts/change-scope.mts", "scripts/docs-only.mts", "scripts/not-deployed.txt", "scripts/deploy.sh", ".github/workflows/ci.yml", ".github/actions/deploy/action.yml"])
    assert.deepEqual(scopeOf([file]), DEPLOYS, file);
});

test("a file the rule has never heard of deploys, and so does an empty list", () => {
  assert.deepEqual(scopeOf(["Dockerfile"]), DEPLOYS);
  assert.deepEqual(scopeOf(["scripts/new-thing.mts"]), DEPLOYS);
  assert.deepEqual(scopeOf(["commands.sh"]), DEPLOYS); // an app's build may be a command in it: the app says if not
  assert.deepEqual(scopeOf(["skills-lock.json5", "scripts/todo.mts.bak"]), DEPLOYS); // a name that only starts like a known one
  assert.deepEqual(scopeOf([]), DEPLOYS);
});

test("an app's own list adds to the shared one; comments and blank lines are skipped; a bad line throws", () => {
  const own = ownList("# run by a developer\n^commands\\.sh$   # never by a deploy\n\n^scripts/cloud-setup/\n");
  assert.equal(own.length, 2);
  assert.deepEqual(scopeOf(["commands.sh", "scripts/cloud-setup/run.sh", "skills-lock.json"], own), TOOLING);
  assert.deepEqual(scopeOf(["commands.sh", "src/app.ts"], own), DEPLOYS);
  assert.throws(() => ownList("^(unclosed\n"));
});

const LIVE = "a".repeat(40);
/** A git where LIVE is an ancestor of HEAD, and `files` changed since. */
const git =
  (files: string[], ancestor = true): Git =>
  (...args) => {
    if (args[0] === "merge-base") return ancestor ? "" : undefined;
    assert.deepEqual(args, ["diff", "--name-only", "--no-renames", LIVE, "HEAD"]);
    return files.join("\n");
  };
const says = (body: unknown) => async () => body;

test("production: compares with the commit it runs now, reported as commit or sha", async () => {
  assert.deepEqual(await sinceLive(says({ commit: LIVE }), git(["skills-lock.json"])), { files: ["skills-lock.json"], why: undefined });
  assert.deepEqual(await sinceLive(says({ sha: LIVE }), git(["skills-lock.json"])), { files: ["skills-lock.json"], why: undefined });
});

test("production: code from a run that was replaced still deploys", async () => {
  // Pushes: code (its run was replaced while waiting), then a skill pin. Production runs neither.
  const { files } = await sinceLive(says({ commit: LIVE }), git(["src/server/app.ts", "skills-lock.json"]));
  assert.deepEqual(scopeOf(files), DEPLOYS);
});

test("production: when it cannot tell, it deploys and says why", async () => {
  const down = async () => {
    throw new Error("fetch failed");
  };
  const cases: [() => Promise<unknown>, Git, RegExp][] = [
    [down, git(["docs/a.md"]), /fetch failed/],
    [says({}), git(["docs/a.md"]), /no commit/],
    [says({ commit: "unknown" }), git(["docs/a.md"]), /no commit/],
    [says(null), git(["docs/a.md"]), /no commit/],
    [says({ commit: LIVE }), git(["docs/a.md"], false), /not an ancestor/],
    [says({ commit: LIVE }), (...a) => (a[0] === "merge-base" ? "" : undefined), /git can't compare/],
  ];
  for (const [live, g, why] of cases) {
    const got = await sinceLive(live, g);
    assert.deepEqual(scopeOf(got.files), DEPLOYS);
    assert.match(got.why ?? "", why);
  }
});

test("production: a push that production already runs changes nothing, and deploys as before", async () => {
  assert.deepEqual(scopeOf((await sinceLive(says({ commit: LIVE }), git([]))).files), DEPLOYS);
});
