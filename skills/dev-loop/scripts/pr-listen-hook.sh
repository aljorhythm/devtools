#!/usr/bin/env bash
# Claude Code hooks that make the dev loop's step 7 ("Listen, don't stop") happen every time, not only when
# remembered. Wire it in a repo's .claude/settings.json (see this skill's SKILL.md):
#
#   pr-listen-hook.sh opened   PostToolUse on Bash: right after `gh pr create`, says to start the listener now
#                              and after a `sleep` followed by a look at a PR or its checks, says to listen instead;
#                              after a look at a PR's checks while its repo has a listener running, says to wait for it
#   pr-listen-hook.sh stop     Stop: blocks ending the turn while an open PR of yours, on a branch checked out in this
#                              repo (any worktree), has no `gh event listen` running for it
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
  prs=$(cd "$dir" && gh pr list --author @me --state open --limit 50 --json url,headRefName 2>/dev/null) || exit 0
  missing=()
  while IFS=$'\t' read -r url branch; do
    [ -n "$url" ] || continue
    grep -qxF "$branch" <<<"$branches" || continue
    listening "$url" || missing+=("$url")
  done < <(jq -r '.[] | [.url, .headRefName] | @tsv' <<<"$prs")
  [ ${#missing[@]} -eq 0 ] && exit 0
  cmds=$(for u in "${missing[@]}"; do echo "  $(listen_cmd "$u")"; done)
  jq -nc --arg r "Open PRs without a listener: ${missing[*]}. Don't stop and wait: start one listener per PR in the background (Bash with run_in_background), then read each PR once:
$cmds
Each exits on its first event (merged, closed, review, conflict, checks done): read the PR, act, and listen again. If you're not the session working on one of these, say so and stop." '{decision: "block", reason: $r}'
  ;;
*) echo "usage: pr-listen-hook.sh opened|stop  (hook JSON on stdin)" >&2; exit 0 ;;
esac
