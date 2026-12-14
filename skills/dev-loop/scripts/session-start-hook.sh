#!/usr/bin/env bash
# Claude Code SessionStart hook for the dev loop's step 0 ("Sync first"): tells a new or resumed session when its
# checkout is stale, so it syncs before starting work. Wire it in a repo's .claude/settings.json (see SKILL.md).
#
# - On a branch whose PR has merged or closed: switch to the default branch and pull.
# - On the default branch, behind origin: pull.
# Either way, then the repo's skills install, so new or updated skills arrive. Says nothing when all is current.
# Reads the hook's JSON on stdin; prints the hook's JSON answer; never blocks the session.
set -uo pipefail

input=$(cat)
command -v jq >/dev/null || exit 0
dir=$(jq -r '.cwd // empty' <<<"$input"); dir=${dir:-$PWD}
git -C "$dir" rev-parse --git-dir >/dev/null 2>&1 || exit 0

git -C "$dir" fetch -q origin 2>/dev/null || exit 0
default=$(git -C "$dir" symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')
default=${default:-main}
branch=$(git -C "$dir" branch --show-current)
[ -n "$branch" ] || exit 0

sync="git switch $default && git pull --ff-only, then the repo's skills install (its <app>-install or npx skills install --frozen-lockfile)"
note=""
if [ "$branch" = "$default" ]; then
  behind=$(git -C "$dir" rev-list --count "HEAD..origin/$default" 2>/dev/null || echo 0)
  [ "$behind" -gt 0 ] && note="This checkout's $default is $behind commits behind origin. Before new work: git pull --ff-only, then the repo's skills install (its <app>-install or npx skills install --frozen-lockfile)."
elif command -v gh >/dev/null; then
  pr=$(cd "$dir" && gh pr view "$branch" --json number,state -q '"\(.state) #\(.number)"' 2>/dev/null || true)
  case "$pr" in
    MERGED*|CLOSED*) note="This checkout is on $branch, whose PR ${pr#* } is $(tr '[:upper:]' '[:lower:]' <<<"${pr%% *}"). Before new work: $sync." ;;
  esac
fi
[ -n "$note" ] || exit 0
jq -nc --arg t "$note (dev-loop step 0)" '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $t}}'
