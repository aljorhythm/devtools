import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "daily-audit-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
// The script finds github-audit next to its own skill folder, so it runs from a copy with nothing beside it.
const SCRIPT = join(tmp, "skills", "daily-audit", "scripts", "daily-audit.sh");
const bin = join(tmp, "bin"), remotes = join(tmp, "remotes");
[join(SCRIPT, ".."), bin, remotes].forEach((dir) => mkdirSync(dir, { recursive: true }));
copyFileSync(join(import.meta.dirname, "daily-audit.sh"), SCRIPT);

// A stand-in gh: answers with the first route in $GH_ROUTES ([pattern, answer]) whose pattern matches its
// arguments, run through --jq as gh would. Anything without a route fails, so nothing reaches GitHub.
writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash
args=() q=
while [ $# -gt 0 ]; do case "$1" in --jq|-q) q=$2; shift 2 ;; *) args+=("$1"); shift ;; esac; done
hit=$(jq -c --arg a "\${args[*]}" 'first(.[] | select(.[0] as $re | $a | test($re)))' "$GH_ROUTES")
[ -n "$hit" ] || { echo "fake gh: no route for \${args[*]}" >&2; exit 1; }
if [ -n "$q" ]; then jq -c '.[1]' <<<"$hit" | jq -r "$q"; else jq -r '.[1] | if type == "string" then . else tojson end' <<<"$hit"; fi
`, { mode: 0o755 });
// A stand-in npx: "re-adding the skills" writes $NPX_LOCK over the lock, when set.
writeFileSync(join(bin, "npx"), `#!/usr/bin/env bash\n[ -z "$NPX_LOCK" ] || printf '%s' "$NPX_LOCK" > skills-lock.json\n`, { mode: 0o755 });

const lock = (...own: string[]) => JSON.stringify({ skills: {
  "dev-loop": { source: "aljorhythm/devtools" }, ...Object.fromEntries(own.map((name) => [name, { source: "./skills" }])) } }, null, 2);
// What `git clone https://github.com/o/<name>` gets: a local repo, by way of url.insteadOf.
function remote(name: string, files: Record<string, string>) {
  const dir = join(remotes, "o", name);
  mkdirSync(join(dir, "skills"), { recursive: true });
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
}
remote("r", { "skills/own.md": "own", "skills-lock.json": lock("own") });
remote("bare", { "README.md": "no skills here" });

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString().slice(0, 19) + "Z";
const date = (d: string) => [{ commit: { committer: { date: d } } }];
const workflowRun = (workflowName: string, conclusion: string, headSha: string, at: string) =>
  ({ workflowName, conclusion, status: "completed", headSha, createdAt: `2026-01-${at}:00Z`, url: `https://example.com/${workflowName}` });
const routes = (repo: string, more: unknown[] = []) => [
  ...more,
  [`^repo view ${repo} `, { defaultBranchRef: { name: "main" } }],
  ["^run list ", [workflowRun("CI", "success", "aaaaaaa1111", "02T08:00"), workflowRun("CI", "failure", "bbbbbbb2222", "01T08:00"), workflowRun("Deploy", "failure", "aaaaaaa1111", "02T08:05")]],
  ["^pr list .*--state open", []],
  ["^pr list .*--state merged", []],
  [`^api repos/${repo}/commits\\?path=skills-lock.json`, date("2026-01-02T00:00:00Z")],
  ["^api repos/aljorhythm/devtools/commits\\?path=skills/dev-loop", date("2026-01-01T00:00:00Z")],
];
function audit(args: string[], gh: unknown[] = [], env: Record<string, string> = {}) {
  writeFileSync(join(tmp, "routes.json"), JSON.stringify(gh));
  return spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env: {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_ROUTES: join(tmp, "routes.json"), NPX_LOCK: "", ...env,
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.file://${remotes}/.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/",
  } });
}

test("no repo named: usage, exit 2", () => {
  const out = audit([]);
  assert.equal(out.status, 2);
  assert.equal(out.stderr, "usage: daily-audit.sh owner/repo [...]\n");
});

test("a quiet repo: each workflow's latest run with failures first, and every section in its fixed form", () => {
  const out = audit(["o/r"], routes("o/r"));
  assert.equal(out.status, 0);
  assert.deepEqual(out.stdout.replace(/since \S+Z:/, "since <then>:").split("\n"), [
    "## o/r", "- **main:**",
    "  - Deploy: failure on aaaaaaa (2026-01-02T08:05) https://example.com/Deploy",
    "  - CI: success on aaaaaaa (2026-01-02T08:00)",
    "- **Settings:**", "  - github-audit not installed next to this skill",
    "- **Open PRs:**", "  - none", "- **Merged since <then>:**", "  - none",
    "- **skills-lock.json:**", "  - matches skills/", "- **devtools pins:**", "  - current", "", "",
  ]);
});

test("open and merged PRs: age and checks; a merge with no evidence and a failed check is called out", () => {
  const out = audit(["o/r"], routes("o/r", [
    ["^pr list .*--state open", [
      { number: 3, title: "Slow one", createdAt: hoursAgo(73), mergeStateStatus: "BEHIND", statusCheckRollup: [{ conclusion: "FAILURE" }], isDraft: true, url: "https://example.com/pr/3" },
      { number: 4, title: "New one", createdAt: hoursAgo(5), mergeStateStatus: "CLEAN", statusCheckRollup: [{ conclusion: "SUCCESS" }], isDraft: false, url: "https://example.com/pr/4" },
    ]],
    ["^pr list .*--state merged", [
      { number: 1, title: "Restyle", url: "https://example.com/pr/1", headRefOid: "h1", body: "<!-- ![x](https://example.com/hidden.png) -->\n![after](https://example.com/a.png)" },
      { number: 2, title: "Refactor", url: "https://example.com/pr/2", headRefOid: "h2", body: "No UI change: internals only" },
    ]],
    ["^pr diff 1 ", "src/page.css\nsrc/page.ts"],
    ["commits/h1/check-runs", { check_runs: [{ name: "test", conclusion: "success" }] }],
    ["commits/h2/check-runs", { check_runs: [{ name: "e2e", conclusion: "timed_out" }, { name: "lint", conclusion: "failure" }] }],
  ]), { SINCE: "3d" });
  const lines = out.stdout.split("\n");
  const from = (title: string, n: number) => lines.slice(lines.findIndex((line) => line.startsWith(title)) + 1).slice(0, n);
  assert.deepEqual(from("- **Open PRs:**", 2), [
    "  - [#3](https://example.com/pr/3) Slow one: 3d old, checks failing, BEHIND, draft",
    "  - [#4](https://example.com/pr/4) New one: 5h old, checks pass, CLEAN",
  ]);
  const since = Date.parse(/Merged since (\S+):/.exec(out.stdout)?.[1] ?? "");
  assert.ok(Math.abs(Date.now() - 72 * 3600_000 - since) < 60_000, "SINCE=3d is 72 hours back");
  assert.deepEqual(from("- **Merged since", 5), [
    "  - [#1](https://example.com/pr/1) Restyle: images 1, says no UI change: no", "    files: src/page.css src/page.ts",
    "  - [#2](https://example.com/pr/2) Refactor: images 0, says no UI change: yes", "    files: ?",
    "    **merged with failing checks:** e2e, lint",
  ]);
});

test("an open PR's checks: a failed commit status and a timed-out or cancelled run are failing; a pending status and a run with no conclusion yet are running", () => {
  const pr = (number: number, ...statusCheckRollup: unknown[]) =>
    ({ number, title: "t", createdAt: hoursAgo(1), mergeStateStatus: "CLEAN", statusCheckRollup, isDraft: false, url: `https://example.com/pr/${number}` });
  const run = (status: string, conclusion: string) => ({ __typename: "CheckRun", status, conclusion });
  const status = (state: string) => ({ __typename: "StatusContext", state });
  const passed = run("COMPLETED", "SUCCESS");
  const out = audit(["o/r"], routes("o/r", [["^pr list .*--state open", [
    pr(1, passed, status("FAILURE")), pr(2, passed, status("ERROR")), pr(3, passed, run("COMPLETED", "TIMED_OUT")),
    pr(4, passed, run("COMPLETED", "CANCELLED")), pr(5, passed, run("COMPLETED", "STARTUP_FAILURE")), pr(6, passed, run("COMPLETED", "ACTION_REQUIRED")),
    pr(7, passed, status("PENDING")), pr(8, passed, run("IN_PROGRESS", "")), pr(9, passed, run("QUEUED", "")), pr(10, passed, status("EXPECTED")),
    pr(11, run("IN_PROGRESS", ""), status("FAILURE")),
    pr(12, passed, status("SUCCESS"), run("COMPLETED", "SKIPPED"), run("COMPLETED", "NEUTRAL")), pr(13),
  ]]]));
  const checks = Object.fromEntries([...out.stdout.matchAll(/pr\/(\d+)\) t: 1h old, checks (\w+),/g)].map((m): [string, string] => [m[1] ?? "", m[2] ?? ""]));
  assert.deepEqual(checks, {
    1: "failing", 2: "failing", 3: "failing", 4: "failing", 5: "failing", 6: "failing",
    7: "running", 8: "running", 9: "running", 10: "running", 11: "failing", 12: "pass", 13: "none",
  });
});

test("the lock differs from skills/, a devtools pin is behind, and github-audit's failures are listed", () => {
  mkdirSync(join(tmp, "skills", "github-audit", "scripts"), { recursive: true });
  writeFileSync(join(tmp, "skills", "github-audit", "scripts", "audit.sh"), "echo 'PASS     a = true'\necho 'FAIL     b = true (want false)'\necho 'BLOCKED  c'\n");
  const out = audit(["o/r"], routes("o/r", [["devtools/commits\\?path=skills/dev-loop", date("2026-01-03T00:00:00Z")]]), { NPX_LOCK: lock("own", "extra") });
  rmSync(join(tmp, "skills", "github-audit"), { recursive: true });
  const lines = out.stdout.split("\n");
  assert.deepEqual(lines.slice(lines.indexOf("- **Settings:**") + 1).slice(0, 2), ["  - b = true (want false)", "  - c"]);
  assert.ok(lines.includes("  - **differs** from skills/ (extra): run the repo's skills-own command and commit the lock"), out.stdout);
  assert.ok(lines.includes("  - behind: dev-loop (devtools changed after the lock did)"), out.stdout);
});

test("a repo gh can't read, one that can't be cloned, and one with no skills of its own: said, and the rest still reported", () => {
  const out = audit(["o/gone", "o/missing", "o/bare"], [...routes("o/missing"), ...routes("o/bare")]);
  assert.match(out.stdout, /^## o\/gone\n- can't read the repo\n\n## o\/missing\n/);
  assert.match(out.stdout, /## o\/missing\n[^#]*- \*\*skills-lock.json:\*\*\n {2}- can't clone\n\n## o\/bare\n/);
  assert.match(out.stdout, /## o\/bare\n[^#]*- \*\*skills-lock.json:\*\*\n {2}- no own skills\/\n- \*\*devtools pins:\*\*\n {2}- current\n\n$/);
});
