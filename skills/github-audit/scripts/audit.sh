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
REQUIRED="" # required check names, one per line; set only when protection is readable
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
  expect "status checks strict (up to date)" "$STRICT" true "strict: a PR is up to date with $BRANCH before it merges, so two green PRs can't break it together"
  REQUIRED=$(gh api "repos/$REPO/branches/$BRANCH/protection" --jq \
    '[(.required_status_checks.contexts // [])[], (.required_status_checks.checks // [])[].context] | unique | .[]')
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
    # Not grep -q: it exits at the first match, base64 then dies of SIGPIPE, and pipefail fails the whole line.
    gh api "repos/$REPO/contents/$wf" --jq .content 2>/dev/null | base64 -d 2>/dev/null | grep -E '^\s*pull_request(_target)?\s*:|^\s*-\s*pull_request\b|on:.*pull_request' >/dev/null && PR_TRIGGERED=1
  done
  [[ $PR_TRIGGERED == 1 ]] && pass "a workflow runs on pull_request" || fail "no workflow runs on pull_request — PRs get no pipeline"
  LAST_SHA=$(gh api "repos/$REPO/commits/$BRANCH" --jq .sha)
  CHECKS=$(gh api "repos/$REPO/commits/$LAST_SHA/check-runs" --jq '[.check_runs[] | "\(.name)=\(.conclusion // .status)"] | join(", ")')
  [[ -n "$CHECKS" ]] && pass "checks on $BRANCH tip: $CHECKS" || warn "no check runs on $BRANCH tip ${LAST_SHA:0:7}"
fi
echo

echo "## Every check that runs on PRs is required"
# Sample the last 5 open or merged PRs. On each, count only check runs that started while the PR was open (a
# teardown run on close doesn't count), and ignore names that were skipped on every sampled PR.
PRS=$(gh api "repos/$REPO/pulls?state=all&per_page=20" --jq \
  '[.[] | select(.state == "open" or .merged_at != null)][:5][] | "\(.head.sha) \(.merged_at // .closed_at // "9999")"')
if [[ -z "$PRS" ]]; then
  warn "no open or merged PRs to sample — skipped"
elif [[ -z "$REQUIRED" ]]; then
  warn "required checks unreadable or none (see above) — skipped"
else
  RAN=$(while read -r sha closed; do
    gh api "repos/$REPO/commits/$sha/check-runs?per_page=100" --jq \
      ".check_runs[] | select((.started_at // \"\") < \"$closed\") | select(.conclusion != \"skipped\") | .name"
  done <<<"$PRS" | sort -u)
  MISSING=$(comm -23 <(echo "$RAN") <(echo "$REQUIRED" | sort -u) | grep -v '^$' | paste -sd ',' - | sed 's/,/, /g')
  if [[ -z "$RAN" ]]; then warn "no check runs on the last PRs — skipped"
  elif [[ -z "$MISSING" ]]; then pass "every check run on the last $(wc -l <<<"$PRS" | tr -d ' ') PR(s) is required"
  else fail "run on PRs but not required: $MISSING — a failing non-required check still lets a PR merge"; fi
fi
echo

echo "## Production environment"
PROD=$(gh api "repos/$REPO/environments" --jq '.environments[]? | select(.name | ascii_downcase == "production") | .name' 2>/dev/null | head -1)
if [[ -z "$PROD" ]]; then
  pass "no production environment"
else
  IFS=$'\t' read -r CUSTOM PROTECTED < <(gh api "repos/$REPO/environments/$PROD" --jq \
    '[(.deployment_branch_policy.custom_branch_policies // "none"), (.deployment_branch_policy.protected_branches // "none")] | @tsv')
  if [[ "$CUSTOM" == true ]]; then
    ALLOWED=$(gh api "repos/$REPO/environments/$PROD/deployment-branch-policies" --jq '[.branch_policies[] | "\(.type // "branch"):\(.name)"] | join(",")')
    expect "$PROD environment deploys from" "$ALLOWED" "branch:$BRANCH" "only $BRANCH may use production's secrets"
  elif [[ "$PROTECTED" == true ]]; then
    pass "$PROD environment deploys from protected branches only"
  else
    fail "$PROD environment deploys from any branch — a pushed branch's workflow can read production's secrets; limit it to $BRANCH"
  fi
fi
echo

echo "## History"
MERGES=$(gh api "repos/$REPO/commits?sha=$BRANCH&per_page=100" --jq '[.[] | select(.parents | length > 1)] | length')
[[ "$MERGES" == 0 ]] && pass "no merge commits in the last 100 on $BRANCH" \
  || warn "$MERGES merge commit(s) in the last 100 on $BRANCH — past history is left as is; settings above prevent new ones"
echo

[[ $FAILS == 0 ]] && echo "Result: matches the style." || echo "Result: $FAILS check(s) off-style."
exit $(( FAILS > 0 ))
