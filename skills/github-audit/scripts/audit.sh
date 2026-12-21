#!/usr/bin/env bash
# Read-only audit of a GitHub repo against the "only linear history, pipeline must pass" style.
# Changes nothing. Usage: audit.sh <owner/repo>   (defaults to the current directory's repo)
# Output: one line per check — PASS / FAIL / WARN / BLOCKED — then a summary. Exit 1 if anything FAILs.
# Requires: gh (authenticated).
set -uo pipefail

REPO="${1:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"
FAILS=0

pass()    { printf 'PASS     %s\n' "$*"; }
fail()    { printf 'FAIL     %s\n' "$*"; FAILS=$((FAILS + 1)); }
warn()    { printf 'WARN     %s\n' "$*"; }
blocked() { printf 'BLOCKED  %s\n' "$*"; FAILS=$((FAILS + 1)); }

expect() { # expect <name> <actual> <wanted> <fix hint>
  if [[ "$2" == "$3" ]]; then pass "$1 = $2"; else fail "$1 = $2 (want $3) — $4"; fi
}

IFS=$'\t' read -r VISIBILITY BRANCH MERGE SQUASH REBASE UPDATE AUTO DELETE < <(gh api "repos/$REPO" --jq \
  '[.visibility, .default_branch, .allow_merge_commit, .allow_squash_merge, .allow_rebase_merge, .allow_update_branch, .allow_auto_merge, .delete_branch_on_merge] | @tsv')
echo "Repo $REPO ($VISIBILITY), default branch $BRANCH"
echo

echo "## Merge settings (linear history)"
expect "allow_merge_commit"  "$MERGE"  false "merge commits break linear history"
expect "allow_squash_merge"  "$SQUASH" false "rebase is the one merge method"
expect "allow_rebase_merge"  "$REBASE" true  "rebase is the one merge method"
expect "allow_update_branch" "$UPDATE" true  "lets a PR catch up with the default branch when wanted"
expect "allow_auto_merge"    "$AUTO"   true  "a PR merges itself once its checks pass"
expect "delete_branch_on_merge" "$DELETE" true "a merged PR's branch goes, and PRs stacked on it retarget to the default branch"
echo

echo "## Branch protection on $BRANCH"
PROTECTION=$(gh api "repos/$REPO/branches/$BRANCH/protection" 2>&1)
if grep -q "Upgrade to GitHub Pro" <<<"$PROTECTION"; then
  blocked "branch protection — not available for $VISIBILITY repos on this plan (make public, upgrade, or move to an org with a paid plan). Merge settings + a CI rebase check are the fallback."
elif grep -q "Branch not protected" <<<"$PROTECTION"; then
  fail "branch protection — none on $BRANCH"
else
  IFS=$'\t' read -r LINEAR FORCE DELETE ADMINS STRICT CONTEXTS PR_REQUIRED < <(gh api "repos/$REPO/branches/$BRANCH/protection" --jq \
    '[.required_linear_history.enabled, .allow_force_pushes.enabled, .allow_deletions.enabled, .enforce_admins.enabled,
      (.required_status_checks.strict // false), ((.required_status_checks.contexts // []) | join(",") | if . == "" then "-" else . end),
      (.required_pull_request_reviews != null)] | @tsv')
  expect "required_linear_history" "$LINEAR" true  "no merge commits on $BRANCH"
  expect "allow_force_pushes"      "$FORCE"  false "history on $BRANCH is never rewritten"
  expect "allow_deletions"         "$DELETE" false "protect $BRANCH from deletion"
  expect "enforce_admins"          "$ADMINS" true  "rules apply to admins too"
  expect "pull request required"   "$PR_REQUIRED" true "changes land via PRs, so checks run"
  [[ "$CONTEXTS" != "-" ]] && pass "required status checks = $CONTEXTS" || fail "required status checks = none — the pipeline isn't required to pass"
  expect "status checks strict (up to date)" "$STRICT" false "not strict: merging needn't wait for a rebase; CI on $BRANCH catches combined breakage"
fi
echo

echo "## CI pipeline"
WORKFLOWS=$(gh api "repos/$REPO/actions/workflows" --jq '[.workflows[] | select(.path | startswith(".github/workflows/")) | .path] | join(" ")')
if [[ -z "$WORKFLOWS" ]]; then
  fail "CI workflow — none in .github/workflows (nothing to pass)"
else
  pass "CI workflows: $WORKFLOWS"
  PR_TRIGGERED=0
  for wf in $WORKFLOWS; do
    gh api "repos/$REPO/contents/$wf" --jq .content 2>/dev/null | base64 -d 2>/dev/null | grep -qE '^\s*pull_request(_target)?\s*:|^\s*-\s*pull_request\b|on:.*pull_request' && PR_TRIGGERED=1
  done
  [[ $PR_TRIGGERED == 1 ]] && pass "a workflow runs on pull_request" || fail "no workflow runs on pull_request — PRs get no pipeline"
  LAST_SHA=$(gh api "repos/$REPO/commits/$BRANCH" --jq .sha)
  CHECKS=$(gh api "repos/$REPO/commits/$LAST_SHA/check-runs" --jq '[.check_runs[] | "\(.name)=\(.conclusion // .status)"] | join(", ")')
  [[ -n "$CHECKS" ]] && pass "checks on $BRANCH tip: $CHECKS" || warn "no check runs on $BRANCH tip ${LAST_SHA:0:7}"
fi
echo

echo "## History"
MERGES=$(gh api "repos/$REPO/commits?sha=$BRANCH&per_page=100" --jq '[.[] | select(.parents | length > 1)] | length')
[[ "$MERGES" == 0 ]] && pass "no merge commits in the last 100 on $BRANCH" \
  || warn "$MERGES merge commit(s) in the last 100 on $BRANCH — past history is left as is; settings above prevent new ones"
echo

[[ $FAILS == 0 ]] && echo "Result: matches the style." || echo "Result: $FAILS check(s) off-style."
exit $(( FAILS > 0 ))
