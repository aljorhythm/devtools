#!/usr/bin/env bash
# Read-only report of what's left over in a git repo and on this machine, and whether each thing is finished.
# Changes nothing: never deletes, kills, prunes or pushes. Each line that can go carries the command that removes it.
# Usage: clean-up.sh [repo-dir ...]        # default: the current directory's repo
# Env:   CLEAN_UP_TMP_DAYS=1               # a temp folder untouched this many days counts as stale
#        CLEAN_UP_REMOTE=0                 # skip the remote-branch section (it fetches each branch)
# Output: Markdown. "done" = provably finished, safe to remove. "keep" = not provably finished, with the reason.
# Requires: git. Optional: gh (PR states), lsof or ss (listening ports). Works with macOS's bash 3.2.
set -uo pipefail

TMP_DAYS=${CLEAN_UP_TMP_DAYS:-1}
have() { command -v "$1" >/dev/null 2>&1; }
none() { [ "$1" -eq 0 ] && echo "- nothing"; }

# Every commit on <ref> is already in <base>, by patch (so a rebase-merge counts). Not a squash-merge: see merged_pr.
contained() { [ -z "$(git -C "$1" cherry "$2" "$3" 2>/dev/null | grep '^+')" ]; }
# A merged pull request exists for this branch (covers squash-merges). Needs gh.
# Every pull request's state and branch, asked of GitHub once per repo: a question per branch took over ten minutes
# on six repos with about 250 remote branches.
PRS=$(mktemp); PRS_ROOT=""; trap 'rm -f "$PRS"' EXIT
pr_states() {
  [ "$PRS_ROOT" = "$1" ] && return; PRS_ROOT=$1; : >"$PRS"
  have gh && (cd "$1" && gh pr list --state all --limit 5000 --json state,headRefName --jq '.[] | "\(.state) \(.headRefName)"' >"$PRS" 2>/dev/null)
}
merged_pr() { pr_states "$1"; grep -qxF "MERGED $2" "$PRS"; }
open_pr() { pr_states "$1"; grep -qxF "OPEN $2" "$PRS"; }
default_branch() {
  local d
  d=$(git -C "$1" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null) && { echo "$d"; return; }
  for d in origin/main origin/master main master; do git -C "$1" rev-parse --verify --quiet "$d" >/dev/null && { echo "$d"; return; }; done
}
cwd_of() { # the working directory of a process; empty when it can't be read (another user's, or gone)
  if [ -d /proc/self ]; then readlink "/proc/$1/cwd" 2>/dev/null
  elif have lsof; then lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | grep '^/' | head -n 1; fi
}
# The pids of this user's processes working inside a folder: something there is still running.
users_of() {
  local pid cwd
  ps -u "$(id -un)" -o pid= 2>/dev/null | while read -r pid; do
    cwd=$(cwd_of "$pid")
    case "$cwd" in "$1" | "$1"/*) printf '%s ' "$pid" ;; esac
  done
}

repo_report() { # repo_report <dir>
  local root base n line path branch dirty b busy
  root=$(git -C "$1" rev-parse --show-toplevel 2>/dev/null) || { echo "## $1"; echo "- not a git repo"; echo; return; }
  base=$(default_branch "$root")
  echo "## $root"
  [ -n "$base" ] || { echo "- no default branch found: nothing compared"; echo; return; }
  echo "Compared with \`$base\`."
  echo

  echo "### Worktrees"
  n=0
  while IFS= read -r line; do
    case "$line" in
      "worktree "*) path=${line#worktree }; branch="" ;;
      "branch "*) branch=${line#branch refs/heads/} ;;
      "")
        [ -n "$path" ] && [ "$path" != "$root" ] || { path=""; continue; }
        n=$((n + 1))
        if [ ! -d "$path" ]; then echo "- done: \`$path\` is gone from disk: \`git -C $root worktree prune\`"; path=""; continue; fi
        dirty=$(git -C "$path" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
        busy=$(users_of "$path")
        if [ -n "$busy" ]; then echo "- keep: \`$path\` (${branch:-detached}): in use by pid ${busy% }"
        elif [ "$dirty" != 0 ]; then echo "- keep: \`$path\` (${branch:-detached}): $dirty uncommitted change(s)"
        elif [ -z "$branch" ]; then echo "- keep: \`$path\`: detached, look before removing"
        elif contained "$root" "$base" "$branch" || merged_pr "$root" "$branch"; then
          # git refuses a plain remove where the index holds a submodule; the worktree is already known to be clean.
          force=""; git -C "$path" ls-files -s 2>/dev/null | grep -q '^160000 ' && force=" --force"
          echo "- done: \`$path\` ($branch): clean, all in \`$base\`: \`git -C $root worktree remove$force $path && git -C $root branch -D $branch\`"
        else echo "- keep: \`$path\` ($branch): has commits not in \`$base\`"; fi
        path="" ;;
    esac
  done < <(git -C "$root" worktree list --porcelain; echo)
  none "$n"
  echo

  echo "### Local branches"
  n=0
  while IFS= read -r b; do
    [ -n "$b" ] || continue
    [ "origin/$b" = "$base" ] || [ "$b" = "$base" ] && continue
    git -C "$root" worktree list --porcelain | grep -qx "branch refs/heads/$b" && continue # reported with its worktree
    n=$((n + 1))
    if contained "$root" "$base" "$b" || merged_pr "$root" "$b"; then echo "- done: \`$b\`: all in \`$base\`: \`git -C $root branch -D $b\`"
    else echo "- keep: \`$b\`: has commits not in \`$base\`"; fi
  done < <(git -C "$root" for-each-ref --format='%(refname:short)' refs/heads)
  none "$n"
  echo

  [ "${CLEAN_UP_REMOTE:-1}" = 0 ] && return
  echo "### Remote branches (origin)"
  n=0
  while IFS= read -r b; do
    [ -n "$b" ] || continue
    [ "origin/$b" = "$base" ] && continue
    n=$((n + 1))
    if open_pr "$root" "$b"; then echo "- keep: \`$b\`: has an open pull request"
    elif git -C "$root" fetch -q origin "$b" 2>/dev/null && contained "$root" "$base" FETCH_HEAD; then
      echo "- done: \`$b\`: all in \`$base\`, no open pull request: \`git -C $root push origin --delete $b\`"
    elif merged_pr "$root" "$b"; then echo "- done: \`$b\`: its pull request merged: \`git -C $root push origin --delete $b\`"
    else echo "- keep: \`$b\`: has commits not in \`$base\` ($(git -C "$root" log -1 --format=%cd --date=short FETCH_HEAD 2>/dev/null))"; fi
  done < <(git -C "$root" ls-remote --heads origin 2>/dev/null | sed 's|.*refs/heads/||')
  none "$n"
  echo
}

machine_report() {
  local n pid url state rest port cwd dir age me
  me=$(id -un)
  echo "## This machine ($me)"
  echo

  echo "### Pull request listeners"
  n=0
  while read -r pid url; do
    [ -n "$pid" ] || continue
    n=$((n + 1))
    state=$(have gh && gh pr view "$url" --json state --jq .state 2>/dev/null | tr '[:upper:]' '[:lower:]')
    case "$state" in
      merged | closed) echo "- done: pid $pid listens on $url, which is $state: \`kill $pid\`" ;;
      open) echo "- keep: pid $pid listens on $url, which is open" ;;
      *) echo "- keep: pid $pid listens on $url (state unknown)" ;;
    esac
  done < <(ps -u "$me" -o pid=,args= 2>/dev/null | sed -n 's|^ *\([0-9][0-9]*\) .*gh event listen .*--resource \(https://[^ ]*\).*|\1 \2|p')
  none "$n"
  echo

  echo "### Processes whose folder is gone"
  n=0
  while read -r pid rest; do
    [ -n "$pid" ] && [ "$pid" != "$$" ] || continue
    cwd=$(cwd_of "$pid")
    case "$cwd" in
      *" (deleted)") n=$((n + 1)); echo "- done: pid $pid, started in \`${cwd% (deleted)}\`, since deleted: \`kill $pid\` ($(echo "$rest" | cut -c1-70))" ;;
      "") ;;
      *) [ -d "$cwd" ] || { n=$((n + 1)); echo "- done: pid $pid, started in \`$cwd\`, since deleted: \`kill $pid\` ($(echo "$rest" | cut -c1-70))"; } ;;
    esac
  done < <(ps -u "$me" -o pid=,args= 2>/dev/null)
  none "$n"
  echo

  echo "### Servers listening on a port"
  n=0
  while read -r pid port; do
    [ -n "$pid" ] || continue
    n=$((n + 1))
    age=$(ps -o etime= -p "$pid" 2>/dev/null | tr -d ' ')
    echo "- keep: port $port, pid $pid, up $age, in \`$(cwd_of "$pid")\` ($(ps -o args= -p "$pid" 2>/dev/null | cut -c1-60)): yours and unused? \`kill $pid\`"
  done < <(
    if have lsof; then lsof -a -nP -iTCP -sTCP:LISTEN -u "$me" -Fpn 2>/dev/null | awk '/^p/ { pid = substr($0, 2) } /^n.*:[0-9]+$/ { sub(/.*:/, ""); print pid, $0 }'
    elif have ss; then ss -ltnpH 2>/dev/null | sed -n 's|.*:\([0-9][0-9]*\) .*pid=\([0-9][0-9]*\).*|\2 \1|p'; fi | sort -u
  )
  none "$n"
  echo

  # A process manager with nothing running may still hold paused servers (started, checked, paused to free the port
  # and CPU, resumed later): that's a way of working, not a leftover. So it's reported, never called done.
  echo "### Process managers"
  n=0
  while read -r pid rest; do
    [ -n "$pid" ] || continue
    n=$((n + 1))
    age=$(ps -o etime= -p "$pid" 2>/dev/null | tr -d ' ')
    if [ -n "$(pgrep -P "$pid" 2>/dev/null)" ]; then echo "- keep: pid $pid ($rest), up $age, is running servers"
    else echo "- keep: pid $pid ($rest), up $age, runs nothing now but may hold paused servers: list them (\`pm2 ls\`) before stopping it"; fi
  done < <(ps -u "$me" -o pid=,args= 2>/dev/null | sed -n 's|^ *\([0-9][0-9]*\) \(PM2 [^ ]*\).*God Daemon.*|\1 \2|p')
  none "$n"
  echo

  echo "### Temp folders untouched for $TMP_DAYS day(s) or more"
  n=0
  for dir in "${TMPDIR:-/tmp}" /tmp; do
    [ -d "$dir" ] || continue
    # Grouped by the name up to its random suffix, so 40 folders from one tool are one line.
    find "$dir" -maxdepth 1 -mindepth 1 -user "$me" -mtime +"$((TMP_DAYS - 1))" 2>/dev/null
  done | sort -u | sed 's|[-_.][A-Za-z0-9]\{6,\}$|-*|' | sort | uniq -c | sort -rn | head -n 20 | while read -r count name; do
    echo "- $count × \`$name\`: nothing of yours open in them? \`rm -rf\` each"
  done | { grep . || echo "- nothing"; }
  echo
}

if [ $# -eq 0 ]; then set -- .; fi
for dir in "$@"; do repo_report "$dir"; done
machine_report
