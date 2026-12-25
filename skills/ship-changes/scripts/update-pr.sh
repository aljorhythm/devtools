#!/usr/bin/env bash
# Update an open single-commit PR deterministically: fold in your changes, rebase onto the target, push safely,
# and confirm the PR and its pipeline picked up exactly this commit. Requires git, gh (GitHub) and jq.
#
#   update-pr.sh                 amend with all working-tree changes, keep the commit message
#   update-pr.sh -m "<message>"  …and replace the commit message
#   update-pr.sh --wait          …and block until this commit's CI run finishes (only where nothing listens to the PR)
#
# It doesn't wait for CI by default: the PR's listener (dev-loop's pr-listen.mts) says when the checks finish.
#
# Exit codes (stop and read the message; nothing is pushed unless noted):
#   0  pushed, PR head is this commit (with --wait: and CI passed)
#   2  not in a state to update: default branch, no PR, PR not open, or not exactly one commit
#   3  rebase conflict: resolve, `git rebase --continue`, then run again (or `git rebase --abort`)
#   4  the PR was merged meanwhile: your change is on its own now; move it to a fresh branch from the target
#   5  pushed, but the PR head isn't this commit after waiting
#   6  with --wait: pushed, but CI failed or never started for this commit
set -euo pipefail

MESSAGE=""
WAIT=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -m) MESSAGE="$2"; shift 2 ;;
    --wait) WAIT=1; shift ;;
    --no-wait) WAIT=0; shift ;; # the default now; still accepted
    *) echo "usage: update-pr.sh [-m <message>] [--wait]" >&2; exit 2 ;;
  esac
done

say()  { printf '▸ %s\n' "$*"; }
stop() { local code=$1; shift; printf '✗ %s\n' "$*" >&2; exit "$code"; }

# 1. Refuse unsafe states ------------------------------------------------------------------------------------
BRANCH=$(git rev-parse --abbrev-ref HEAD)
DEFAULT=$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name)
[[ "$BRANCH" != "$DEFAULT" && "$BRANCH" != HEAD ]] || stop 2 "on '$BRANCH': switch to the PR's branch"

PR_JSON=$(gh pr view "$BRANCH" --json number,state,baseRefName 2>/dev/null) || stop 2 "no PR for branch '$BRANCH'"
PR=$(jq -r .number <<<"$PR_JSON"); STATE=$(jq -r .state <<<"$PR_JSON"); BASE=$(jq -r .baseRefName <<<"$PR_JSON")
[[ "$STATE" == OPEN ]] || stop 4 "PR #$PR is $STATE: start a fresh branch from origin/$BASE for this change"
say "PR #$PR ($BRANCH → $BASE) is open"

git fetch -q origin
AHEAD=$(git rev-list --count "$(git merge-base "origin/$BASE" HEAD)..HEAD")
[[ "$AHEAD" == 1 ]] || stop 2 "branch has $AHEAD commits on top of $BASE, expected 1: squash first (see ship-changes)"

# 2. Amend, then rebase onto the latest target -------------------------------------------------------------
git add -A
if [[ -n "$MESSAGE" ]]; then git commit -q --amend -m "$MESSAGE"; else git commit -q --amend --no-edit; fi
OLD_BASE=$(git merge-base "origin/$BASE" HEAD)
BEFORE=$(git diff "$OLD_BASE" HEAD | git patch-id --stable | cut -d' ' -f1)

if ! git rebase -q "origin/$BASE"; then
  stop 3 "conflict rebasing onto origin/$BASE"
fi
[[ "$(git rev-list --count "origin/$BASE..HEAD")" == 1 ]] \
  || stop 4 "nothing left after rebasing: the change is already on $BASE (PR merged?)"
AFTER=$(git diff "origin/$BASE" HEAD | git patch-id --stable | cut -d' ' -f1)
[[ "$BEFORE" == "$AFTER" ]] && say "rebased onto origin/$BASE, same change (patch-id ${AFTER:0:12})" \
  || say "rebased onto origin/$BASE with conflict resolution, so the change differs: review \`git diff origin/$BASE HEAD\`"

# 3. Push only if the PR is still open ---------------------------------------------------------------------
STATE=$(gh pr view "$PR" --json state -q .state)
[[ "$STATE" == OPEN ]] || stop 4 "PR #$PR became $STATE before the push: move this change to a fresh branch from origin/$BASE"
SHA=$(git rev-parse HEAD)
git push -q --force-with-lease origin "HEAD:$BRANCH"
say "pushed ${SHA:0:7}"

# 4. Confirm the PR and the pipeline have exactly this commit ----------------------------------------------
for _ in $(seq 1 10); do
  [[ "$(gh pr view "$PR" --json headRefOid -q .headRefOid)" == "$SHA" ]] && break
  sleep 3
done
if [[ "$(gh pr view "$PR" --json headRefOid -q .headRefOid)" != "$SHA" ]]; then
  stop 5 "PR #$PR head isn't ${SHA:0:7} ($(gh pr view "$PR" --json state,mergedAt -q '.state+" "+(.mergedAt//"")'))"
fi
say "PR #$PR head is ${SHA:0:7}"

[[ $WAIT == 1 ]] || { say "pushed ${SHA:0:7}; not waiting for CI: the PR's listener says when its checks finish (--wait blocks here instead)"; exit 0; }
WORKFLOWS=$(gh api "repos/{owner}/{repo}/actions/workflows" --jq '.total_count')
[[ "$WORKFLOWS" != 0 ]] || { say "no CI workflows in this repo: nothing to wait for"; exit 0; }

RUN=""
for _ in $(seq 1 30); do
  RUN=$(gh run list --commit "$SHA" --limit 1 --json databaseId -q '.[0].databaseId // empty')
  [[ -n "$RUN" ]] && break
  sleep 5
done
[[ -n "$RUN" ]] || stop 6 "no CI run started for ${SHA:0:7}"
say "waiting for CI run $RUN on ${SHA:0:7}"
gh run watch "$RUN" --exit-status --interval 10 >/dev/null || stop 6 "CI failed: gh run view $RUN --log-failed"
say "CI passed; PR #$PR is $(gh pr view "$PR" --json mergeStateStatus -q .mergeStateStatus)"
