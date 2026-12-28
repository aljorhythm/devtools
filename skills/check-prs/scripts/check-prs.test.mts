import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "check-prs.sh");
const tmp = mkdtempSync(join(tmpdir(), "check-prs-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

// A stand-in gh: answers with the first route in $GH_ROUTES ([pattern, answer, exit code]) whose pattern matches
// its arguments, run through --jq as gh would. Anything without a route fails, so nothing reaches GitHub.
writeFileSync(join(tmp, "gh"), `#!/usr/bin/env bash
args=() q=
while [ $# -gt 0 ]; do case "$1" in --jq|-q) q=$2; shift 2 ;; *) args+=("$1"); shift ;; esac; done
hit=$(jq -c --arg a "\${args[*]}" 'first(.[] | select(.[0] as $re | $a | test($re)))' "$GH_ROUTES")
[ -n "$hit" ] || { echo "fake gh: no route for \${args[*]}" >&2; exit 1; }
code=$(jq -r '.[2] // 0' <<<"$hit")
[ "$code" = 0 ] || { jq -r '.[1]' <<<"$hit" >&2; exit "$code"; }
if [ -n "$q" ]; then jq -c '.[1]' <<<"$hit" | jq -r "$q"; else jq -c '.[1]' <<<"$hit"; fi
`, { mode: 0o755 });

type Pr = Record<string, unknown> & { number: number };
const passed = { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" };
const failed = { ...passed, conclusion: "FAILURE" };
// An open, mergeable PR with passing checks; `state`, `behind` and `baseFiles` are what gh says around it.
const pr = (number: number, over: Record<string, unknown> = {}): Pr => ({
  number, title: `Change ${number}`, url: `https://github.com/o/r/pull/${number}`, isDraft: false, mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN", reviewDecision: "", baseRefName: "main", headRefOid: `h${number}`,
  statusCheckRollup: [passed], files: [{ path: `f${number}.txt` }], ...over,
});

function checkPrs(args: string[], prs: Pr[], baseFailing: string[] = []) {
  const open = prs.filter((p) => (p.state ?? "OPEN") === "OPEN");
  const routes: unknown[] = prs.flatMap((p) => [
    [`^pr view ${p.number} --repo o/r --json state$`, { state: p.state ?? "OPEN" }],
    p.broken ? [`^pr view ${p.number} `, "could not resolve to a PullRequest", 1] : [`^pr view ${p.number} --repo o/r --json number,`, p],
    [`compare/h${p.number}\\.\\.\\.main`, { ahead_by: p.behind ?? 0, files: (Array.isArray(p.baseFiles) ? p.baseFiles : []).map((filename: unknown) => ({ filename })) }],
  ]);
  routes.push(["^pr list --repo o/r --state open", open.map(({ number }) => ({ number }))]);
  routes.push(["^search prs --author @me --state open", open.map(({ number }) => ({ number, repository: { nameWithOwner: "o/r" } }))]);
  routes.push(["commits/main/check-runs", { check_runs: baseFailing.map((name) => ({ name, conclusion: "failure" })) }]);
  routes.push(["commits/main/status", { statuses: [] }]);
  writeFileSync(join(tmp, "routes.json"), JSON.stringify(routes));
  const env = { ...process.env, PATH: `${tmp}:${process.env.PATH}`, GH_ROUTES: join(tmp, "routes.json") };
  return spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env });
}
const HEADER = ["| PR | Description | Rebased | Conflicts | CI | Next |", "| --- | --- | --- | --- | --- | --- |"];
const link = (n: number) => `[r #${n}](https://github.com/o/r/pull/${n} )`; // a space before the closing bracket

test("named PRs: a ready row, a failing-check row, and a merged PR left out and said so", () => {
  const out = checkPrs(["o/r#2", "https://github.com/o/r/pull/1", "o/r#3"], [
    pr(1),
    pr(2, { statusCheckRollup: [failed, { ...passed, name: "lint" }], behind: 2 }),
    pr(3, { state: "MERGED" }),
  ]);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(out.stdout.split("\n"), [
    ...HEADER,
    `| ${link(1)} | Change 1 | yes | none | passed | merge |`,
    `| ${link(2)} | Change 2 | 2 behind, fine | none | failed: test | fix the check |`,
    "",
    "- o/r#3 is merged, so it is left out.",
    "",
  ]);
});

test("a repo: every open PR in it; two that touch the same file say which merges first", () => {
  const files = [{ path: "shared.txt" }];
  const out = checkPrs(["o/r"], [pr(4, { files }), pr(5, { files, statusCheckRollup: [{ ...passed, status: "IN_PROGRESS" }] })]);
  assert.deepEqual(out.stdout.split("\n").slice(2, 4), [
    `| ${link(4)} | Change 4 | yes | #5 after this (shared.txt) | passed | merge |`,
    `| ${link(5)} | Change 5 | yes | after #4 merges (shared.txt) | running | wait on #4, then rebase; wait for CI |`,
  ]);
});

test("a conflicting draft, a required rebase, a check failing on the base too, and a title with a pipe", () => {
  const out = checkPrs(["o/r"], [
    pr(6, { title: "a | b", isDraft: true, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY", behind: 1, baseFiles: ["f6.txt", "other.txt"], statusCheckRollup: [] }),
    pr(7, { mergeStateStatus: "BEHIND", behind: 3, statusCheckRollup: [failed], reviewDecision: "REVIEW_REQUIRED" }),
  ], ["test"]);
  assert.deepEqual(out.stdout.split("\n").slice(2, 4), [
    `| ${link(6)} | a \\| b [draft] | 1 behind, fine | yes: f6.txt | none | mark ready; resolve conflicts |`,
    `| ${link(7)} | Change 7 | no: 3 behind, required | none | failed: test (also on main: pipeline?) | rebase; fix the check; get a review |`,
  ]);
});

test("no arguments: my open PRs across GitHub; none open says so", () => {
  assert.match(checkPrs([], [pr(8)]).stdout, /\| \[r #8\]\(https:\/\/github\.com\/o\/r\/pull\/8 \) \| Change 8 \| yes \| none \| passed \| merge \|/);
  const none = checkPrs(["o/r", "o/r#9"], [pr(9, { state: "CLOSED" })]);
  assert.equal(none.status, 0);
  assert.equal(none.stdout, "No open PRs.\n- o/r#9 is closed, so it is left out.\n");
});

test("a PR gh can't read: fails with gh's message instead of a partial table", () => {
  const out = checkPrs(["o/r#1", "o/r#10"], [pr(1), pr(10, { broken: true })]);
  assert.equal(out.status, 1);
  assert.equal(out.stdout, "");
  assert.match(out.stderr, /could not resolve to a PullRequest/);
});

test("a PR that changes documents gets a pocketdiff link: the one document, or the PR when there are several", () => {
  const out = checkPrs(["o/r"], [
    pr(11, { files: [{ path: "src/a.ts" }, { path: "docs/how to.md", additions: 3 }] }),
    pr(12, { files: [{ path: "README.md" }, { path: "site/Page.HTML" }] }),
    pr(13, { files: [{ path: "old.md", additions: 0 }, { path: "notes.mdx.ts" }] }),
  ]);
  assert.deepEqual(out.stdout.split("\n").slice(0, 5), [
    HEADER[0] + " pocketdiff |",
    HEADER[1] + " --- |",
    `| ${link(11)} | Change 11 | yes | none | passed | merge | [how to.md](https://pocketdiff.dev/github/o/r/pull/11/files/docs/how%20to.md ) |`,
    `| ${link(12)} | Change 12 | yes | none | passed | merge | [2 documents](https://pocketdiff.dev/github/o/r/pull/12 ) |`,
    `| ${link(13)} | Change 13 | yes | none | passed | merge |  |`,
  ]);
});
