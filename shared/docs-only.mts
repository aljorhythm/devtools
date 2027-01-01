// Copied from aljorhythm/devtools shared/docs-only.mts. Don't edit a copy: change it in devtools, then copy it to each
// app. The playbook's agent-conform checks each copy's SHA-256 against devtools' at the playbook's pinned commit.
// Whether a change is documentation only, the same rule as the apps' CI Scope steps: every changed file is *.md, or
// under todo/ or docs/, or is skills-lock.json. A docs-only push then needs the documentation checks, not the app's
// tests and build. The lock counts because it only lists pins of skills kept elsewhere: no test, build or image reads
// it, and a pin update is the most frequent PR. The skills themselves (skills/, .claude/) can hold code, and don't.
//   node scripts/docs-only.mts --pre-push   stdin: a pre-push hook's own stdin (<local ref> <sha> <remote ref> <sha>)
//   node scripts/docs-only.mts --files      stdin: the changed files, one per line
// Exits 0 when only documentation changed (or nothing did), printing the changed files that still exist, for
// scripts/doc-check.mts; exits 1 otherwise, and when it can't tell, so the hook runs the full check.
// A pushed ref's changes are those since its merge base with origin's default branch: a PR's files, as CI sees them.
// A .githooks/pre-push uses it like this (a hook can't be a .mts file):
//   input=$(cat)
//   if docs=$(node scripts/docs-only.mts --pre-push <<<"$input"); then
//     echo "Only documentation changed: documentation checks, not <app>-check."
//     f=(); while IFS= read -r l; do f+=("$l"); done <<<"$docs"   # not mapfile: macOS's bash 3.2 lacks it
//     [ -z "$docs" ] || node scripts/doc-check.mts "${f[@]}"
//     exit
//   fi
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const DOCS = /(\.md$|^todo\/|^docs\/|^skills-lock\.json$)/;
const ZERO = /^0+$/;

export function docsOnly(files: string[]): boolean {
  return files.every((f) => DOCS.test(f));
}

/** The local commits a pre-push hook's stdin names; a deleted ref (all zeros) pushes nothing. */
export function pushedShas(stdin: string): string[] {
  return stdin
    .split("\n")
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length === 4 && !ZERO.test(p[1] ?? ""))
    .map((p) => p[1] ?? "");
}

/** The files changed since each sha's merge base with base; undefined when git can't say. */
export function changedFiles(shas: string[], base: string, git: (...a: string[]) => string | undefined): string[] | undefined {
  const files = new Set<string>();
  for (const sha of shas) {
    const mb = git("merge-base", base, sha);
    if (mb === undefined) return undefined;
    const out = git("diff", "--name-only", "--no-renames", mb, sha);
    if (out === undefined) return undefined;
    out.split("\n").filter(Boolean).forEach((f) => files.add(f));
  }
  return [...files];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mode = process.argv[2];
  const stdin = readFileSync(0, "utf8");
  const git = (...a: string[]) => {
    const r = spawnSync("git", a, { encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : undefined;
  };
  let files: string[] | undefined;
  if (mode === "--files") files = stdin.split("\n").map((f) => f.trim()).filter(Boolean);
  else if (mode === "--pre-push") {
    const head = git("symbolic-ref", "--short", "refs/remotes/origin/HEAD") ?? (git("rev-parse", "--verify", "-q", "origin/main") ? "origin/main" : undefined);
    files = head === undefined ? undefined : changedFiles(pushedShas(stdin), head, git);
  } else {
    console.error("usage: docs-only.mts --pre-push | --files   (input on stdin)");
    process.exit(2);
  }
  if (files === undefined || !docsOnly(files)) process.exit(1);
  const existing = files.filter((f) => existsSync(f));
  if (existing.length) console.log(existing.join("\n"));
}
