import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "audit.sh");
const tmp = mkdtempSync(join(tmpdir(), "github-audit-test-"));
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

type Route = [string, unknown, number?];
const on = { enabled: true }, off = { enabled: false };
const run = (name: string, over = {}) => ({ name, conclusion: "success", started_at: "2026-01-01T10:00:00Z", ...over });
// A repo that matches the style: rebase-only, protected default branch, one required check, CI on pull requests.
const onStyle: Route[] = [
  ["^api repos/o/r$", { visibility: "public", default_branch: "main", allow_merge_commit: false, allow_squash_merge: false,
    allow_rebase_merge: true, allow_update_branch: true, allow_auto_merge: true, delete_branch_on_merge: true }],
  ["/branches/main/protection$", { required_linear_history: on, allow_force_pushes: off, allow_deletions: off, enforce_admins: on,
    required_status_checks: { strict: false, contexts: ["test"], checks: [{ context: "test" }] }, required_pull_request_reviews: {} }],
  ["/actions/workflows$", { workflows: [{ path: ".github/workflows/ci.yml" }] }],
  ["/contents/.github/workflows/ci.yml$", { content: Buffer.from("on:\n  pull_request:\n  push:\n").toString("base64") }],
  ["/commits/main$", { sha: "abc1234def" }],
  ["/commits/abc1234def/check-runs$", { check_runs: [run("test")] }],
  ["/pulls\\?state=all", [{ state: "closed", merged_at: "2026-01-01T12:00:00Z", head: { sha: "p1" } }, { state: "closed", merged_at: null, head: { sha: "p2" } }]],
  ["/commits/p1/check-runs", { check_runs: [run("test")] }],
  ["/environments$", { environments: [] }],
  ["/commits\\?sha=main", [{ parents: [{}] }, { parents: [{}] }]],
];
// Runs the audit against the on-style repo with `first` routes taking precedence.
function audit(first: Route[] = [], args = ["o/r"]) {
  writeFileSync(join(tmp, "routes.json"), JSON.stringify([...first, ...onStyle]));
  const env = { ...process.env, PATH: `${tmp}:${process.env.PATH}`, GH_ROUTES: join(tmp, "routes.json") };
  const out = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env });
  return { status: out.status, lines: out.stdout.split("\n") };
}
const has = (lines: string[], ...wanted: string[]) => wanted.forEach((line) => assert.ok(lines.includes(line), `no line "${line}" in:\n${lines.join("\n")}`));

test("a repo that matches the style: every line passes, exit 0", () => {
  const { status, lines } = audit();
  assert.equal(status, 0);
  assert.equal(lines[0], "Repo o/r (public), default branch main");
  has(lines, "## Merge settings (linear history)", "PASS     allow_merge_commit = false", "PASS     allow_rebase_merge = true",
    "## Branch protection on main", "PASS     required_linear_history = true", "PASS     required status checks = test",
    "PASS     CI workflows: .github/workflows/ci.yml", "PASS     a workflow runs on pull_request", "PASS     checks on main tip: test=success",
    "PASS     every check run on the last 1 PR(s) is required", "PASS     no production environment",
    "PASS     no merge commits in the last 100 on main", "Result: matches the style.");
  assert.deepEqual(lines.filter((line) => /^(FAIL|WARN|BLOCKED)/.test(line)), []);
});

test("no repo named: audits the current directory's repo", () => {
  const { lines } = audit([["^repo view --json nameWithOwner$", { nameWithOwner: "o/r" }]], []);
  assert.equal(lines[0], "Repo o/r (public), default branch main");
});

test("merge commits allowed and no branch protection: FAIL lines, a count, exit 1", () => {
  const { status, lines } = audit([
    ["^api repos/o/r$", { visibility: "public", default_branch: "main", allow_merge_commit: true, allow_squash_merge: true,
      allow_rebase_merge: true, allow_update_branch: true, allow_auto_merge: false, delete_branch_on_merge: true }],
    ["/branches/main/protection$", '{"message":"Branch not protected","status":"404"}', 1],
    ["/commits\\?sha=main", [{ parents: [{}, {}] }]],
  ]);
  assert.equal(status, 1);
  has(lines, "FAIL     allow_merge_commit = true (want false) — merge commits break linear history",
    "FAIL     allow_squash_merge = true (want false) — rebase is the one merge method",
    "FAIL     allow_auto_merge = false (want true) — a PR merges itself once its checks pass",
    "FAIL     branch protection — none on main", "WARN     required checks unreadable or none (see above) — skipped",
    "WARN     1 merge commit(s) in the last 100 on main — past history is left as is; settings above prevent new ones",
    "Result: 4 check(s) off-style.");
});

test("a plan without branch protection: BLOCKED, and it counts", () => {
  const { status, lines } = audit([["/branches/main/protection$", "Upgrade to GitHub Pro or make this repository public to enable this feature.", 1]]);
  assert.equal(status, 1);
  assert.ok(lines.some((line) => line.startsWith("BLOCKED  branch protection — not available for public repos on this plan")));
  has(lines, "Result: 1 check(s) off-style.");
});

test("a check that runs on PRs but isn't required fails; skipped runs and runs after the merge don't count", () => {
  const { status, lines } = audit([["/commits/p1/check-runs", { check_runs: [
    run("test"), run("lint"), run("e2e", { conclusion: "skipped" }), run("teardown", { started_at: "2026-01-01T12:00:05Z" }),
  ] }]]);
  assert.equal(status, 1);
  has(lines, "FAIL     run on PRs but not required: lint — a failing non-required check still lets a PR merge");
});

test("no workflow on pull_request, and a production environment any branch can deploy to", () => {
  const { lines } = audit([
    ["/contents/.github/workflows/ci.yml$", { content: Buffer.from("on:\n  push:\n").toString("base64") }],
    ["/environments$", { environments: [{ name: "Production" }] }],
    ["/environments/Production$", { deployment_branch_policy: null }],
  ]);
  has(lines, "FAIL     no workflow runs on pull_request — PRs get no pipeline",
    "FAIL     Production environment deploys from any branch — a pushed branch's workflow can read production's secrets; limit it to main");
  const limited = audit([
    ["/environments$", { environments: [{ name: "production" }] }],
    ["/environments/production$", { deployment_branch_policy: { custom_branch_policies: true, protected_branches: false } }],
    ["/deployment-branch-policies$", { branch_policies: [{ name: "main" }] }],
  ]);
  has(limited.lines, "PASS     production environment deploys from = branch:main");
  assert.equal(limited.status, 0);
});
