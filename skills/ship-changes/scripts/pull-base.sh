#!/usr/bin/env bash
# Before editing a branch again (a fix, review feedback, a new change): pull the latest target branch into it and
# show what landed since the branch was last based, so the edit starts from current skills and docs.
# Not needed just to catch up: a PR that's behind but doesn't conflict can merge as it is.
#
#   pull-base.sh            rebase onto the PR's target (or the default branch), then list what landed
#
# Exit codes: 0 rebased (or already current), 2 on the default branch, 3 rebase conflict (resolve, then
# `git rebase --continue`, or `git rebase --abort`).
set -euo pipefail

say()  { printf '▸ %s\n' "$*"; }
stop() { local code=$1; shift; printf '✗ %s\n' "$*" >&2; exit "$code"; }

BRANCH=$(git rev-parse --abbrev-ref HEAD)
DEFAULT=$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name)
[[ "$BRANCH" != "$DEFAULT" && "$BRANCH" != HEAD ]] || stop 2 "on '$BRANCH': switch to the branch you're editing"
BASE=$(gh pr view "$BRANCH" --json baseRefName -q .baseRefName 2>/dev/null || echo "$DEFAULT")

git fetch -q origin
OLD_BASE=$(git merge-base "origin/$BASE" HEAD)
LANDED=$(git rev-list --count "$OLD_BASE..origin/$BASE")
if [[ "$LANDED" == 0 ]]; then say "already on the latest origin/$BASE"; exit 0; fi

say "$LANDED commit(s) landed on $BASE since this branch was based:"
git log --oneline --no-decorate "$OLD_BASE..origin/$BASE" | sed 's/^/    /'
# Skills, agent docs and docs change how to work: read these before editing.
GUIDES=(':(glob)**/*.md' 'skills' '.claude' '.agents' 'skills-lock.json')
if [[ -n "$(git diff --name-only "$OLD_BASE" "origin/$BASE" -- "${GUIDES[@]}")" ]]; then
  say "skills and docs that changed (read before editing: git diff ${OLD_BASE:0:7} origin/$BASE -- <file>):"
  git diff --stat=100 "$OLD_BASE" "origin/$BASE" -- "${GUIDES[@]}" | sed 's/^/    /'
else
  say "no skill or doc changes among them"
fi

git rebase -q --autostash "origin/$BASE" || stop 3 "conflict rebasing onto origin/$BASE"
say "rebased $BRANCH onto origin/$BASE"
