#!/usr/bin/env bash
# Read-only status report of open pull requests: checks, rebase, conflicts, next step.
# Changes nothing: never rebases, pushes, comments or merges.
# Usage: check-prs.sh <pr> ...            # these PRs: a PR URL or owner/repo#number (an agent: its session's PRs)
#        check-prs.sh <owner/repo> ...    # every open PR in the named repos (may be mixed with PRs)
#        check-prs.sh                     # my open PRs across GitHub (gh search prs --author @me)
# Output: one Markdown table, a row per PR, sorted by repo then PR number; the same state gives the same output.
#         When a PR changes a document (Markdown or HTML), the table gains a last column, pocketdiff, with a link to
#         read it on a phone: the one document, or the whole PR when there are several.
# Requires: gh (authenticated), jq.
set -euo pipefail

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# 1. Which PRs: "owner/repo<TAB>number", sorted.
if [[ $# -eq 0 ]]; then
  gh search prs --author @me --state open --limit 200 --json repository,number \
    --jq '.[] | "\(.repository.nameWithOwner)\t\(.number)"'
else
  for arg in "$@"; do
    if [[ "$arg" =~ ^(https://github\.com/)?([^/#]+/[^/#]+)(/pull/|#)([0-9]+)/?$ ]]; then
      # A single PR, if it's still open; a merged or closed one gets a line of its own after the report.
      state=$(gh pr view "${BASH_REMATCH[4]}" --repo "${BASH_REMATCH[2]}" --json state --jq .state 2>/dev/null || true)
      if [[ "$state" == OPEN ]]; then
        printf '%s\t%s\n' "${BASH_REMATCH[2]}" "${BASH_REMATCH[4]}"
      elif [[ -n "$state" ]]; then
        printf -- '- %s#%s is %s, so it is left out.\n' "${BASH_REMATCH[2]}" "${BASH_REMATCH[4]}" \
          "$(tr '[:upper:]' '[:lower:]' <<<"$state")" >> "$TMP/not-open"
      fi
    else
      gh pr list --repo "$arg" --state open --limit 200 --json number --jq ".[] | \"$arg\t\(.number)\""
    fi
  done
fi | sort -t$'\t' -k1,1 -k2,2n -u > "$TMP/prs"

# Named PRs that aren't open, said once at the end so a short report doesn't look like a missing PR.
not_open() { [[ ! -s "$TMP/not-open" ]] || cat "$TMP/not-open"; }
trap 'not_open; rm -rf "$TMP"' EXIT

if [[ ! -s "$TMP/prs" ]]; then
  echo "No open PRs."
  exit 0
fi

FIELDS=number,title,url,isDraft,mergeable,mergeStateStatus,reviewDecision,baseRefName,headRefOid,statusCheckRollup,files

# Names of checks failing on the tip of a base branch (cached per repo/branch): a PR failing the same
# check is likely the pipeline's fault, not the PR's.
base_failing() { # base_failing <repo> <branch>
  local cache="$TMP/base-$(tr '/' '_' <<<"$1-$2")"
  if [[ ! -f "$cache" ]]; then
    {
      gh api "repos/$1/commits/$2/check-runs?per_page=100" --jq \
        '.check_runs[] | select(.conclusion == "failure" or .conclusion == "timed_out" or .conclusion == "startup_failure") | .name' || true
      gh api "repos/$1/commits/$2/status" --jq \
        '.statuses[] | select(.state == "failure" or .state == "error") | .context' || true
    } 2>/dev/null | sort -u | jq -R . | jq -s . > "$cache"
  fi
  cat "$cache"
}

# 2. Gather each PR, plus how far behind its base it is and which files conflict with the base.
while IFS=$'\t' read -r repo n; do
  # GitHub computes mergeability lazily: UNKNOWN on the first read, so ask again briefly.
  for _ in 1 2 3 4 5; do
    # stderr only on failure: gh prints a hint about `gh event listen` on every pr view.
    gh pr view "$n" --repo "$repo" --json "$FIELDS" > "$TMP/pr.json" 2> "$TMP/err" || { cat "$TMP/err" >&2; exit 1; }
    [[ "$(jq -r .mergeable "$TMP/pr.json")" != UNKNOWN ]] && break
    sleep 2
  done
  base=$(jq -r .baseRefName "$TMP/pr.json")
  head=$(jq -r .headRefOid "$TMP/pr.json")
  # compare <head>...<base>: the base's commits since the merge base, and the files they touch.
  gh api "repos/$repo/compare/$head...$base" --jq '{behind: .ahead_by, baseFiles: [.files[]?.filename]}' \
    > "$TMP/cmp.json" 2>/dev/null || echo '{"behind": null, "baseFiles": []}' > "$TMP/cmp.json"
  jq --arg repo "$repo" --slurpfile cmp "$TMP/cmp.json" --argjson baseFailing "$(base_failing "$repo" "$base")" \
    '. + {repo: $repo, behind: $cmp[0].behind, baseFiles: $cmp[0].baseFiles, baseFailing: $baseFailing}' \
    "$TMP/pr.json" >> "$TMP/all.jsonl"
done < "$TMP/prs"

# 3. Report.
jq -rs '
  def checks:
    [ .statusCheckRollup[]?
      | { name: (.name // .context),
          s: ( if .__typename == "StatusContext" then
                 ({SUCCESS: "pass", FAILURE: "fail", ERROR: "fail"}[.state] // "pending")
               elif .status != "COMPLETED" then "pending"
               elif (.conclusion | IN("SUCCESS", "NEUTRAL", "SKIPPED")) then "pass"
               else "fail" end ) } ]
    | unique_by(.name + .s);
  def failing: [checks[] | select(.s == "fail") | .name] | unique;
  def pending: [checks[] | select(.s == "pending") | .name] | unique;
  def conflicting: .mergeable == "CONFLICTING" or .mergeStateStatus == "DIRTY";
  def files: [.files[]?.path];
  # Lower merges first: ready, then waiting, then needing work.
  def rank:
    if .isDraft then 5 elif conflicting then 4 elif (failing | length) > 0 then 3
    elif .mergeStateStatus == "BEHIND" then 2
    elif (pending | length) > 0 or .mergeStateStatus == "BLOCKED" then 1 else 0 end;
  def list: if length > 8 then (.[:8] | join(", ")) + ", +\(length - 8) more" else join(", ") end;

  # Documents a person reads rather than runs: Markdown and HTML the PR adds or changes.
  def docs: [.files[]? | select((.additions // 1) > 0) | .path | select(test("\\.(md|mdx|markdown|html|htm)$"; "i"))];
  def read:
    docs as $d
    | "https://pocketdiff.dev/github/\(.repo)/pull/\(.number)" as $u
    | if ($d | length) == 0 then ""
      elif ($d | length) == 1 then
        "[\($d[0] | split("/") | last)](\($u)/files/\($d[0] | split("/") | map(@uri) | join("/")) )"
      else "[\($d | length) documents](\($u) )" end;

  def cell: gsub("\\|"; "\\|") | gsub("[\r\n]+"; " ");

  # The pocketdiff column is there only when some PR has a document to read.
  (map(docs | length) | add > 0) as $read
  | "| PR | Description | Rebased | Conflicts | CI | Next |" + (if $read then " pocketdiff |" else "" end),
  "| --- | --- | --- | --- | --- | --- |" + (if $read then " --- |" else "" end),
  ( group_by(.repo)[]
    | . as $prs
    | sort_by(.number)[]
    | . as $pr
    | ($pr | failing) as $fail
    | ($pr | pending) as $pend
    | ([ $prs[] | select(.number != $pr.number and .baseRefName == $pr.baseRefName)
         | { n: .number, r: rank, files: ((files) - ((files) - ($pr | files))) }
         | select(.files | length > 0) ]
       | sort_by(.n)) as $overlaps
    | ([ $overlaps[] | select([.r, .n] < [($pr | rank), $pr.number]) ]) as $first
    | ([ $overlaps[] | select([.r, .n] > [($pr | rank), $pr.number]) ]) as $after
    | ($pr | conflicting) as $dirty
    | ((($pr | files) - (($pr | files) - $pr.baseFiles))) as $baseConflict
    # A space before the closing bracket: still a Markdown link, and a terminal that makes the raw text clickable
    # stops the URL at the space instead of taking the bracket with it.
    | [ "[\($pr.repo | split("/")[1]) #\($pr.number)](\($pr.url) )",
        ($pr.title + (if $pr.isDraft then " [draft]" else "" end)),
        ( if $pr.behind == null then "unknown"
          elif $pr.mergeStateStatus == "BEHIND" then "no: \($pr.behind) behind, required"
          elif $pr.behind > 0 then "\($pr.behind) behind, fine"
          else "yes" end ),
        ( [ (if $dirty then "yes"
               + (if ($baseConflict | length) > 0 then ": \($baseConflict | list)" else "" end)
             else empty end),
            ($first[] | "after #\(.n) merges (\(.files | list))"),
            ($after[] | "#\(.n) after this (\(.files | list))") ]
          | if length == 0 then "none" else join("; ") end ),
        ( if ($pr.statusCheckRollup | length) == 0 then "none"
          elif ($fail | length) > 0 then
            "failed: " + ([ $fail[] | . + (if IN($pr.baseFailing[]) then " (also on \($pr.baseRefName): pipeline?)" else "" end) ] | join(", "))
          elif ($pend | length) > 0 then "running"
          else "passed" end ),
        ( [ (if $pr.isDraft then "mark ready" else empty end),
            (if $dirty then "resolve conflicts"
             elif ($first | length) > 0 then "wait on " + ([$first[] | "#\(.n)"] | join(", ")) + ", then rebase"
             elif $pr.mergeStateStatus == "BEHIND" then "rebase"
             else empty end),
            (if ($fail | length) > 0 then "fix the check" else empty end),
            (if ($fail | length) == 0 and ($pend | length) > 0 then "wait for CI" else empty end),
            (if $pr.reviewDecision == "CHANGES_REQUESTED" then "address requested changes"
             elif $pr.reviewDecision == "REVIEW_REQUIRED" then "get a review" else empty end) ]
          | if length == 0 then
              (if $pr.mergeStateStatus == "BLOCKED" then "blocked by a branch rule" else "merge" end)
            else join("; ") end ) ]
    | . + (if $read then [$pr | read] else [] end)
    | "| " + (map(cell) | join(" | ")) + " |" ),
  ""
' "$TMP/all.jsonl"
