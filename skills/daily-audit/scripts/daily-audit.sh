#!/usr/bin/env bash
# The mechanical half of the daily audit: facts about each repo, as Markdown, for the skill (or you) to judge.
# Read-only: it changes nothing, on GitHub or locally (a throwaway clone for the skills-lock check).
#
#   daily-audit.sh owner/repo [owner/repo ...]        SINCE=24h by default (any `date -d`/`-v` style: 24h, 3d)
#
# Per repo:
#   - main: the latest run of each workflow on the default branch, failures first
#   - open PRs: age, checks, merge state
#   - merged since SINCE: changed files, whether the description has images or a "No UI change" line, and any
#     check run that failed or timed out on the head commit (it merged with failing checks)
#   - skills-lock.json: whether re-adding the repo's own skills/ changes it (an edit without the lock)
#   - devtools pins: skills locked from aljorhythm/devtools whose source changed after the lock did
#   - settings: github-audit's checks (merge methods, branch protection, required checks, production environment,
#     delete head branches) that fail
set -uo pipefail

SINCE=${SINCE:-24h}
n=${SINCE%[hd]}; unit=${SINCE: -1}
if [ "$unit" = d ]; then secs=$(( n * 86400 )); else secs=$(( n * 3600 )); fi
since_iso=$(date -u -r $(( $(date +%s) - secs )) +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$(( $(date +%s) - secs ))" +%Y-%m-%dT%H:%M:%SZ)
settings_audit="$(cd "$(dirname "$0")/../.." && pwd)/github-audit/scripts/audit.sh"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
[ $# -gt 0 ] || { echo "usage: daily-audit.sh owner/repo [...]" >&2; exit 2; }

for repo in "$@"; do
  echo "## $repo"
  def=$(gh repo view "$repo" --json defaultBranchRef -q .defaultBranchRef.name 2>/dev/null) || { echo "- can't read the repo"; echo; continue; }

  echo "- **$def:**"
  gh run list --repo "$repo" --branch "$def" --limit 40 --json workflowName,conclusion,status,headSha,createdAt,url \
    | jq -r 'group_by(.workflowName) | map(max_by(.createdAt)) | sort_by(.conclusion == "success")
             | .[] | "  - \(.workflowName): \(if .status != "completed" then .status else .conclusion end) on \(.headSha[0:7]) (\(.createdAt[0:16]))\(if .conclusion == "failure" then " \(.url)" else "" end)"'

  echo "- **Settings:**"
  if [ -x "$settings_audit" ] || [ -f "$settings_audit" ]; then
    off=$(bash "$settings_audit" "$repo" 2>&1 | grep -E '^(FAIL|BLOCKED) ' | sed -E 's/^(FAIL|BLOCKED) +/  - /')
    echo "${off:-  - match github-audit}"
  else echo "  - github-audit not installed next to this skill"; fi

  echo "- **Open PRs:**"
  gh pr list --repo "$repo" --state open --limit 50 --json number,title,createdAt,mergeStateStatus,statusCheckRollup,isDraft,url \
    | jq -r --arg now "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '
        if length == 0 then "  - none" else .[] |
          ((($now | fromdate) - (.createdAt | fromdate)) / 3600 | floor) as $h |
          # A check run has a status and, once finished, a conclusion ("" until then); a commit status has only a state.
          ([.statusCheckRollup[]? | .state // (if (.conclusion // "") != "" then .conclusion else .status end)] |
            if any(IN("FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ACTION_REQUIRED")) then "failing"
            elif any(IN("SUCCESS", "SKIPPED", "NEUTRAL") | not) then "running" elif length == 0 then "none" else "pass" end) as $c |
          "  - [#\(.number)](\(.url)) \(.title[0:70]): \(if $h >= 48 then "\($h / 24 | floor)d" else "\($h)h" end) old, checks \($c), \(.mergeStateStatus)\(if .isDraft then ", draft" else "" end)" end'

  echo "- **Merged since $since_iso:**"
  merged=$(gh pr list --repo "$repo" --state merged --limit 50 --search "merged:>=$since_iso" --json number,title,url,body,headRefOid)
  if [ "$(jq length <<<"$merged")" = 0 ]; then echo "  - none"; fi
  jq -c '.[]' <<<"$merged" | while read -r pr; do
    num=$(jq -r .number <<<"$pr")
    body=$(jq -r '.body // ""' <<<"$pr" | perl -0pe 's/<!--.*?-->//gs')
    imgs=$(grep -oE '!\[[^]]*\]\(https://[^) ]+\)' <<<"$body" | wc -l | tr -d ' ')
    noui=$(grep -qiE '^[[:space:]]*(\*\*)?no (ui|visible) change' <<<"$body" && echo yes || echo no)
    files=$(gh pr diff "$num" --repo "$repo" --name-only 2>/dev/null | head -n 12 | paste -sd ' ' -)
    echo "  - [#$num]($(jq -r .url <<<"$pr")) $(jq -r '.title[0:70]' <<<"$pr"): images $imgs, says no UI change: $noui"
    echo "    files: ${files:-?}"
    failed=$(gh api "repos/$repo/commits/$(jq -r .headRefOid <<<"$pr")/check-runs?per_page=100" \
      -q '[.check_runs[] | select(.conclusion == "failure" or .conclusion == "timed_out") | .name] | unique | join(", ")' 2>/dev/null)
    [ -n "$failed" ] && echo "    **merged with failing checks:** $failed"
  done

  echo "- **skills-lock.json:**"
  d="$tmp/$(tr / - <<<"$repo")"
  if git clone -q --depth 1 "https://github.com/$repo" "$d" 2>/dev/null; then
    if [ -d "$d/skills" ] && [ -f "$d/skills-lock.json" ]; then
      (cd "$d" && npx -y skills add ./skills --skill '*' -a claude-code -y >/dev/null 2>&1)
      if git -C "$d" diff --quiet -- skills-lock.json; then echo "  - matches skills/"
      else
        changed=$(git -C "$d" diff -U0 -- skills-lock.json | sed -nE 's/^\+ *"([a-z0-9-]+)": \{.*/\1/p' | paste -sd ' ' -)
        echo "  - **differs** from skills/ (${changed:-see the lock}): run the repo's skills-own command and commit the lock"
      fi
    else echo "  - no own skills/"; fi

    echo "- **devtools pins:**"
    lock_at=$(gh api "repos/$repo/commits?path=skills-lock.json&per_page=1" -q '.[0].commit.committer.date' 2>/dev/null)
    behind=""
    for s in $(jq -r '.skills | to_entries[] | select(.value.source == "aljorhythm/devtools") | .key' "$d/skills-lock.json" 2>/dev/null); do
      src_at=$(gh api "repos/aljorhythm/devtools/commits?path=skills/$s&per_page=1" -q '.[0].commit.committer.date' 2>/dev/null)
      [ -n "$src_at" ] && [ -n "$lock_at" ] && [[ "$src_at" > "$lock_at" ]] && behind+="$s "
    done
    if [ -n "$behind" ]; then echo "  - behind: ${behind}(devtools changed after the lock did)"; else echo "  - current"; fi
  else
    echo "  - can't clone"
  fi
  echo
done
