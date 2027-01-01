#!/usr/bin/env bash
# Open this branch's PR the way every PR here is opened: the description checked first, a draft, assigned to you.
#
#   open-pr.sh <title> <body-file> [--base <branch>] [--repo <owner/repo>] [--handover] [--local]
#
# --handover  the PR hands work to this repo from another session: the body must have a "## Handover" section (who
#             it is for, what was checked, what is left, how to tell it is done), and the PR gets the `handover` label
# --local     a handover with a step that needs a browser or a sign-in, so it can't be done from a remote session:
#             the `local` label too. Implies --handover. The body must say where the steps' screenshots go (this
#             PR's description, not the repo), so whoever takes it needn't be reminded.
#
# In order, stopping at the first that fails:
#   1. not on the trunk; the body file exists and has "## Problem, and if we don't do this" and "## Sequence"
#   2. the repo's scripts/doc-check.mts passes on the body, where the repo has one (links, a ";" in a diagram)
#   3. the branch is on the remote, at this commit
#      then a word on size, if the change is over 400 lines with tests and lock files aside: it still opens
#   4. the branch already has an open PR: prints it and stops, so running this twice opens one PR
#   5. gh pr create --draft --assignee @me, naming the branch (a shallow clone needs that)
# Then prints the PR's URL and what comes next: listen to it, and mark it ready when its checks pass.
#
# Exit: 0 opened or already open, 2 usage or not in a state to open, 3 the body failed its check, 1 gh failed.
# Why: these were five separate instructions, and each has been missed at least once: a PR opened ready with its
# checks still running, one unassigned, one whose diagram didn't render.
set -uo pipefail

title=${1:-}; body=${2:-}; base=""; repo=""; handover=""; local_too=""
[ $# -ge 2 ] && shift 2
while [ $# -gt 0 ]; do
  case $1 in
    --base) base=${2:-}; shift 2 ;;
    --repo) repo=${2:-}; shift 2 ;;
    --handover) handover=1; shift ;;
    --local) handover=1; local_too=1; shift ;;
    *) echo "open-pr: unknown argument $1" >&2; exit 2 ;;
  esac
done
if [ -z "$title" ] || [ -z "$body" ]; then
  echo "usage: open-pr.sh <title> <body-file> [--base <branch>] [--repo <owner/repo>] [--handover] [--local]" >&2; exit 2
fi
[ -f "$body" ] || { echo "open-pr: no body file at $body" >&2; exit 2; }
root=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "open-pr: not in a git repo" >&2; exit 2; }
branch=$(git branch --show-current)
case $branch in
  "") echo "open-pr: no branch checked out" >&2; exit 2 ;;
  main|master|develop) echo "open-pr: on $branch. A PR comes from a branch." >&2; exit 2 ;;
esac

# 1 and 2: the description
missing=()
grep -q '^## Problem, and if we don.t do this' "$body" || missing+=("## Problem, and if we don't do this")
grep -q '^## Sequence' "$body" || missing+=("## Sequence")
[ -z "$handover" ] || grep -q '^## Handover' "$body" || missing+=("## Handover")
if [ ${#missing[@]} -gt 0 ]; then
  printf 'open-pr: the body has no "%s" section\n' "${missing[@]}" >&2; exit 3
fi
if [ -n "$local_too" ] && ! grep -qi 'screenshot' "$body"; then
  echo "open-pr: a --local handover says where its screenshots go: one of each browser step, in this PR's description (gh pr edit --attach), not in the repo" >&2; exit 3
fi
if [ -f "$root/scripts/doc-check.mts" ]; then
  (cd "$root" && node scripts/doc-check.mts "$(realpath "$body")") >&2 || { echo "open-pr: the body failed doc-check; fix it and run this again" >&2; exit 3; }
fi

# 3: pushed, at this commit
remote=$(git ls-remote --heads origin "$branch" 2>/dev/null | cut -f1)
if [ "$remote" != "$(git rev-parse HEAD)" ]; then
  echo "open-pr: origin/$branch is ${remote:-not there}, and HEAD is $(git rev-parse --short HEAD). Push first: git push -u origin $branch" >&2; exit 2
fi

# A word on size, never a refusal: what a reviewer reads, so tests, snapshots and lock files don't count.
# OPEN_PR_MAX_LINES sets the line (400).
onto=$base
[ -n "$onto" ] || onto=$(git symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')
[ -n "$onto" ] || for b in main master; do git rev-parse -q --verify "refs/remotes/origin/$b" >/dev/null && { onto=$b; break; }; done
if [ -n "$onto" ] && git rev-parse -q --verify "refs/remotes/origin/$onto" >/dev/null; then
  read -r changed files < <(git diff --numstat "origin/$onto...HEAD" 2>/dev/null | awk -F'\t' '
    $1 == "-" || $3 ~ /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|skills-lock\.json)$/ || $3 ~ /\.(test|spec)\.[a-z]+$/ || $3 ~ /__snapshots__\// { next }
    { n += $1 + $2; f++ } END { print n + 0, f + 0 }')
  max=${OPEN_PR_MAX_LINES:-400}
  if [ "${changed:-0}" -gt "$max" ]; then
    echo "open-pr: this PR changes $changed lines in $files files, tests and lock files aside (over $max): hard to review. If it holds more than one behaviour, split it before asking for review: one behaviour per PR." >&2
  fi
fi

next() {
  local here; here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  echo "$1"
  echo "It's a draft. Next: listen to it in the background, then read it once:"
  echo "  node ${here%/ship-changes/scripts}/dev-loop/scripts/pr-listen.mts $1"
  echo "When its checks pass and the evidence is in: gh pr ready $1"
}

# 4: already open
args=(); [ -n "$repo" ] && args+=(--repo "$repo")
open=$(gh pr list ${args[@]+"${args[@]}"} --head "$branch" --state open --json url --jq '.[0].url // empty') || { echo "open-pr: gh couldn't list PRs" >&2; exit 1; }
if [ -n "$open" ]; then
  echo "open-pr: $branch already has an open PR; nothing created."
  next "$open"; exit 0
fi

# 5: open it
[ -n "$base" ] && args+=(--base "$base")
[ -n "$handover" ] && args+=(--label handover)
[ -n "$local_too" ] && args+=(--label local)
out=$(gh pr create ${args[@]+"${args[@]}"} --draft --assignee @me --head "$branch" --title "$title" --body-file "$body" 2>&1) || {
  echo "$out" >&2; echo "open-pr: gh pr create failed" >&2
  [ -z "$handover" ] || echo "open-pr: if a label is missing, make it once in this repo: gh label create handover; gh label create local" >&2
  exit 1
}
url=$(grep -oE 'https://github\.com/[^/ ]+/[^/ ]+/pull/[0-9]+' <<<"$out" | tail -n 1)
[ -n "$url" ] || { echo "$out" >&2; echo "open-pr: gh pr create printed no PR URL" >&2; exit 1; }
next "$url"
