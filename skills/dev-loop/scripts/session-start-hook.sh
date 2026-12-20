#!/usr/bin/env bash
# Claude Code SessionStart hook for the dev loop's step 0 ("Sync first"): brings a new or resumed session up to
# trunk before it starts work. Wire it in a repo's .claude/settings.json (see SKILL.md).
#
# - No commits of its own and nothing uncommitted (the default branch, or a new session's worktree branch), behind
#   origin: fast-forwards it to origin's default branch, since nothing can be lost, and says what to do about what
#   changed (skills, dependencies, agent docs).
# - On a branch whose PR has merged or closed: says to switch to the default branch and pull.
# Says nothing when all is current. Never stashes, resets or discards.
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

sync="run the sync-trunk skill (or: git switch $default && git pull --ff-only, then the repo's skills install: its <app>-install or npx skills install --frozen-lockfile)"
note=""
head=$(git -C "$dir" rev-parse HEAD)
behind=$(git -C "$dir" rev-list --count "HEAD..origin/$default" 2>/dev/null || echo 0)
if [ "$behind" -gt 0 ] && git -C "$dir" merge-base --is-ancestor HEAD "origin/$default" \
   && [ -z "$(git -C "$dir" status --porcelain --untracked-files=no)" ]; then
  # No commits of its own and nothing uncommitted: a fast-forward loses nothing, so do it rather than ask.
  if err=$(git -C "$dir" merge -q --ff-only "origin/$default" 2>&1); then
    changed=$(git -C "$dir" diff --name-only "$head" HEAD)
    todo=""
    grep -qx 'skills-lock.json' <<<"$changed" && todo+=" Skills changed: run the repo's skills install (its <app>-install or npx skills install --frozen-lockfile)."
    grep -qE '(^|/)(package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|mise\.toml|\.nvmrc)$' <<<"$changed" \
      && todo+=" Dependencies changed: run the repo's <app>-install."
    docs=$(grep -E '(^|/)(CLAUDE\.md|AGENTS\.md|development\.md)$|^\.claude/settings\.json$' <<<"$changed" | paste -sd, - | sed 's/,/, /g')
    [ -n "$docs" ] && todo+=" Agent docs changed since this session loaded them: re-read $docs."
    note="Synced $branch to origin/$default: it was $behind commits behind.${todo}"
  else
    note="$branch is $behind commits behind origin/$default and couldn't fast-forward (${err%%$'\n'*}). Before new work: sync it by hand."
  fi
elif [ "$branch" = "$default" ]; then
  [ "$behind" -gt 0 ] && note="This checkout's $default is $behind commits behind origin, with local changes or commits. Before new work: sync it by hand (git pull --ff-only once it's clean)."
elif command -v gh >/dev/null; then
  pr=$(cd "$dir" && gh pr view "$branch" --json number,state -q '"\(.state) #\(.number)"' 2>/dev/null || true)
  case "$pr" in
    MERGED*|CLOSED*) note="This checkout is on $branch, whose PR ${pr#* } is $(tr '[:upper:]' '[:lower:]' <<<"${pr%% *}"). Before new work: $sync." ;;
  esac
fi
[ -n "$note" ] || exit 0
jq -nc --arg t "$note (dev-loop step 0)" '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $t}}'
