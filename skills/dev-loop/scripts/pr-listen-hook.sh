#!/usr/bin/env bash
# Claude Code hooks that make the dev loop's step 7 ("Listen, don't stop") happen every time, not only when
# remembered. Wire it in a repo's .claude/settings.json (see this skill's SKILL.md):
#
#   pr-listen-hook.sh opened   PostToolUse on Bash: right after `gh pr create`, says to start the listener now
#                              and after a `sleep` followed by a look at a PR or its checks, says to listen instead;
#                              after a look at a PR's checks while its repo has a listener running, says to wait for it
#   pr-listen-hook.sh stop     Stop: blocks ending the turn while an open PR of yours, on a branch checked out in this
#                              repo (any worktree), has no `gh event listen` running for it
#                              and, with nothing to listen for, once each time trunk has moved since the session
#                              last looked: says to sync, rebase its PRs that need it, and work toward the repo's north star
#   pr-listen-hook.sh prompt   UserPromptSubmit: hands the session its open PRs (those on a branch checked out in
#                              this repo) as check-prs reads them now, so its closing table is fresh and the user
#                              needn't type check-prs. Says nothing with no open PR, or when check-prs fails.
#
# The listener wakes the session on a merge, a close, a review, a conflict, or the checks finishing (so it covers
# waiting for CI too). Reads the hook's JSON on stdin; prints the hook's JSON answer; never fails the tool call.
set -uo pipefail

# pr-listen.mts listens with one fixed event set, so a PR's listens share one subscription, and deletes the PR's
# subscriptions once it's merged or closed: they outlive the command by 24 hours and the account has a limit.
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
listen_cmd() { echo "node $here/pr-listen.mts $1"; }
listening() { pgrep -f "event listen --resource $1( |\$)" >/dev/null 2>&1; }
say() { jq -nc --arg event "$1" --arg text "$2" '{hookSpecificOutput: {hookEventName: $event, additionalContext: $text}}'; }

# idle: the dev loop's idle step, when a session is about to stop with nothing to listen for. Trunk moved since the
# session last looked (remembered in this worktree's git dir: idle.trunk), so it's told once per move to sync, see to
# its PRs and do what most serves the repo's north star (a work item, research, anything that points there). Says nothing the first time, when trunk hasn't moved, when the checkout already has it, or offline.
idle() {
  local trunk at was stamp n
  trunk=$(git -C "$dir" symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null) || exit 0
  timeout 8 git -C "$dir" fetch -q origin "${trunk#origin/}" 2>/dev/null || exit 0
  at=$(git -C "$dir" rev-parse "$trunk" 2>/dev/null) || exit 0
  stamp="$(git -C "$dir" rev-parse --absolute-git-dir)/idle.trunk"
  was=$(cat "$stamp" 2>/dev/null)
  echo "$at" > "$stamp"
  [ -n "$was" ] && [ "$was" != "$at" ] || exit 0
  git -C "$dir" merge-base --is-ancestor "$at" HEAD 2>/dev/null && exit 0 # the session has it already: it synced itself
  n=$(git -C "$dir" rev-list --count "$was..$at" 2>/dev/null) || n=""
  [ "${n:-0}" -gt 0 ] || exit 0
  jq -nc --arg r "Before you stop: $n new commit$([ "$n" = 1 ] || echo s) on $trunk since this session last looked (the dev loop's idle step).
1. Sync: node ${here%/dev-loop/scripts}/sync-trunk/scripts/sync-trunk.mts, and read what it says needs action.
2. $(if [ ${#mine[@]} -eq 0 ]; then echo "No open PR of yours here."; else echo "Your open PRs here: ${mine[*]}. Rebase one that conflicts, or that's behind where the repo requires up to date (your own branch only: one writer per branch), and push; leave the others."; fi)
3. Nothing of yours in flight? Read northstar.md when the repo has one, list the work items (<app>-todo, or the files in todo/), and do what most moves this repo toward its north star: a work item, research, or anything else that points there (using the app as its users would and writing up what got in the way, reading what users said, a new work item). Say what and why in one line, then do it. Don't ask first. A work item you take is one that is 'next' and has no 'owner:' line. What spends money, is posted or changed outside the repo, or is a product choice still waits for the user: write it up as a work item with an 'owner:' line and go on to something else.
Then end the turn as usual. You're told once per move of trunk." '{decision: "block", reason: $r}'
  exit 0
}

input=$(cat)
command -v jq >/dev/null && command -v gh >/dev/null || exit 0

case "${1:-}" in
opened)
  cmd=$(jq -r '.tool_input.command // ""' <<<"$input")
  # sleep, then look at a PR or its checks: that's polling for an event the listener delivers
  if grep -qE '(^|[^[:alnum:]_-])sleep[[:space:]]+[0-9]' <<<"$cmd" \
    && grep -qE 'check-runs|check-suites|gh pr (checks|view|status|list)|pulls/|commits/[^[:space:]]+/status' <<<"$cmd"; then
    say PostToolUse "That slept, then looked at a PR or its checks: polling. The listener delivers the same thing as an event (checks done, merged or closed, a conflict, a review) with no waiting: $(listen_cmd "<pr-url>") in the background (Bash with run_in_background), then read the PR when it exits. If one is already running for this PR, wait for it. Don't sleep and look again."
    exit 0
  fi
  # watching a PR's checks: holds the session on one PR, polling, for what the listener delivers as an event
  if grep -qE 'gh pr checks[^|;&]*--watch' <<<"$cmd"; then
    say PostToolUse "That watched a PR's checks: it holds the session on one PR and polls. The listener delivers \"checks done\" as an event while you carry on: $(listen_cmd "<pr-url>") in the background (Bash with run_in_background), then read the PR when it exits. If one is already running for this PR, wait for it."
    exit 0
  fi
  # sleep, then look at workflow runs: polling for a run (a deploy on the default branch) that gh can watch
  if grep -qE '(^|[^[:alnum:]_-])sleep[[:space:]]+[0-9]' <<<"$cmd" \
    && grep -qE 'gh run (list|view)|actions/runs' <<<"$cmd"; then
    say PostToolUse "That slept, then looked at workflow runs: polling. Watch the run instead, with no sleep: find its id once (gh run list --branch <branch> --limit 1 --json databaseId --jq '.[0].databaseId'), then gh run watch <id> --exit-status in the background (Bash with run_in_background); it exits when the run finishes, and fails if the run failed. Check what the run deployed after that, once."
    exit 0
  fi
  # a look at a PR's checks while a listener for that repo's PR is running: the listener will say when they finish
  if grep -qE 'check-runs|check-suites|gh pr checks|commits/[^[:space:]]+/status' <<<"$cmd"; then
    repo=$(grep -oE 'repos/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+' <<<"$cmd" | head -n 1 | cut -d/ -f2-)
    if pgrep -f "event listen --resource https://github.com/${repo:-[^ ]+/[^ ]+}/pull/" >/dev/null 2>&1; then
      say PostToolUse "That looked at a PR's checks while a listener is running${repo:+ for a PR in $repo}. The listener exits when the checks finish, so there's nothing to look for in between: carry on with other work, or end the turn, and read the PR when it exits. One read right after starting a listener, or right after it exits, is the only look needed."
    fi
    exit 0
  fi
  [[ "$cmd" == *"gh pr create"* ]] || exit 0
  url=$(jq -r '[.tool_response.stdout?, .tool_response.output?, (.tool_response | strings)] | map(select(. != null)) | join("\n")' <<<"$input" \
    | grep -oE 'https://github\.com/[^/ ]+/[^/ ]+/pull/[0-9]+' | tail -n 1)
  [ -n "$url" ] || exit 0
  listening "$url" && exit 0
  say PostToolUse "PR opened: $url. Now start its listener in the background (Bash with run_in_background), then read the PR once: $(listen_cmd "$url"). It exits on the first event: read the PR, act (merged: sync and pick the next item; checks failed, conflict, review: fix and push), and listen again."
  ;;
stop)
  # asked once already this turn: let it stop rather than loop
  [ "$(jq -r '.stop_hook_active // false' <<<"$input")" = true ] && exit 0
  dir=$(jq -r '.cwd // empty' <<<"$input"); dir=${dir:-$PWD}
  git -C "$dir" rev-parse --git-dir >/dev/null 2>&1 || exit 0
  branches=$(git -C "$dir" worktree list --porcelain | sed -n 's|^branch refs/heads/||p')
  [ -n "$branches" ] || exit 0
  prs=$(cd "$dir" && gh pr list --author @me --state open --limit 50 --json url,headRefName,mergeStateStatus 2>/dev/null) || exit 0
  missing=() mine=()
  while IFS=$'\t' read -r url branch state; do
    [ -n "$url" ] || continue
    grep -qxF "$branch" <<<"$branches" || continue
    case "$state" in DIRTY) mine+=("$url (conflicts: rebase it)") ;; BEHIND) mine+=("$url (behind, and the repo requires up to date: rebase it)") ;; *) mine+=("$url") ;; esac
    listening "$url" || missing+=("$url")
  done < <(jq -r '.[] | [.url, .headRefName, (.mergeStateStatus // "")] | @tsv' <<<"$prs")
  [ ${#missing[@]} -eq 0 ] && idle
  cmds=$(for u in "${missing[@]}"; do echo "  $(listen_cmd "$u")"; done)
  jq -nc --arg r "Open PRs without a listener: ${missing[*]}. Don't stop and wait: start one listener per PR in the background (Bash with run_in_background), then read each PR once:
$cmds
Each exits on its first event (merged, closed, review, conflict, checks done): read the PR, act, and listen again. If you're not the session working on one of these, say so and stop." '{decision: "block", reason: $r}'
  ;;
prompt)
  dir=$(jq -r '.cwd // empty' <<<"$input"); dir=${dir:-$PWD}
  git -C "$dir" rev-parse --git-dir >/dev/null 2>&1 || exit 0
  branches=$(git -C "$dir" worktree list --porcelain | sed -n 's|^branch refs/heads/||p')
  [ -n "$branches" ] || exit 0
  prs=$(cd "$dir" && timeout 8 gh pr list --author @me --state open --limit 50 --json url,headRefName 2>/dev/null) || exit 0
  urls=()
  while IFS=$'\t' read -r url branch; do
    [ -n "$url" ] && grep -qxF "$branch" <<<"$branches" && urls+=("$url")
  done < <(jq -r '.[] | [.url, .headRefName] | @tsv' <<<"$prs")
  [ ${#urls[@]} -gt 0 ] || exit 0
  check=${DEV_LOOP_CHECK_PRS:-${here%/dev-loop/scripts}/check-prs/scripts/check-prs.sh}
  [ -x "$check" ] || exit 0
  # Something wrong is worse than nothing: a failed or slow check-prs says nothing, and the session reads as before.
  table=$(cd "$dir" && timeout 20 "$check" "${urls[@]}" 2>/dev/null) && [ -n "$table" ] || exit 0
  say UserPromptSubmit "Your open PRs here, as check-prs reads them now. Use it for this turn's closing table (read a PR again only after you change it); the user didn't ask for it and needn't be told it arrived:
$table"
  ;;
*) echo "usage: pr-listen-hook.sh opened|stop|prompt  (hook JSON on stdin)" >&2; exit 0 ;;
esac
