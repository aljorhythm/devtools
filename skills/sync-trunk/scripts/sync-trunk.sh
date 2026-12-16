#!/usr/bin/env bash
# Bring checkouts up to date with their default branch ("trunk"), and report what landed since the checkout's
# common ancestor with it: commits, dependency and skill changes, what needs action, overlap with your branch.
# Then install only what changed: the app's dependencies if they moved, its skills if the lock moved.
#
#   sync-trunk.sh                    # the current repo
#   sync-trunk.sh <repo-dir> ...     # these repos
#   sync-trunk.sh --all [root]       # every git checkout directly under root (default: $SYNC_TRUNK_ROOT or ~/work)
#   options: --no-install            report and fast-forward only; run no installs
#            --global-skills         also reinstall the global skills (devtools' my-skills.sh)
#            --trunk <branch>        the trunk, when it isn't the remote's default branch
#
# Never stashes, resets, discards or rebases. Moves a checkout only when that's a fast-forward of the default
# branch, or a switch away from a branch whose PR merged or closed, and only with no uncommitted changes.
# Output: Markdown, one block per repo, in a fixed order; the same state gives the same report.
# Requires: git, jq. Optional: gh (merged-PR check), mise, npx.
set -uo pipefail

INSTALL=1; GLOBAL=0; ALL=0; ROOT="${SYNC_TRUNK_ROOT:-$HOME/work}"; REPOS=(); TRUNK=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --trunk) TRUNK="${2:?--trunk needs a branch}"; shift ;;
    --no-install) INSTALL=0 ;;
    --global-skills) GLOBAL=1 ;;
    --all) ALL=1; if [[ -n "${2:-}" && "${2:0:2}" != -- ]]; then ROOT="$2"; shift; fi ;;
    -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 1 ;;
    *) REPOS+=("$1") ;;
  esac
  shift
done
if [[ $ALL == 1 ]]; then
  for d in "$ROOT"/*/; do [[ -e "$d/.git" ]] && REPOS+=("${d%/}"); done
fi
[[ ${#REPOS[@]} -gt 0 ]] || REPOS=("$(git rev-parse --show-toplevel 2>/dev/null || pwd)")
command -v jq >/dev/null || { echo "sync-trunk needs jq" >&2; exit 1; }

TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
list() { # list <max>: join stdin lines with ", ", capped
  awk -v max="$1" 'NF { n++; if (n <= max) out = out (n > 1 ? ", " : "") $0 } END { if (n > max) out = out ", +" (n - max) " more"; print out }'
}
run() { # run <log> <cmd...>: run quietly in the repo, stdin closed (npx reads stdin otherwise)
  local log=$1; shift
  if command -v mise >/dev/null && { [[ -f mise.toml || -f .mise.toml || -f .tool-versions ]]; }; then
    mise trust -q . >/dev/null 2>&1 || true
    mise exec -- "$@" </dev/null >"$log" 2>&1
  else
    "$@" </dev/null >"$log" 2>&1
  fi
}

# Changed files sorted into buckets by fixed path patterns.
bucket() { # bucket <path> -> bucket name(s), one per line
  local f=$1 base=${1##*/}
  case "$base" in
    package.json|pnpm-lock.yaml|package-lock.json|yarn.lock|bun.lock|bun.lockb|npm-shrinkwrap.json|pnpm-workspace.yaml|\
    mise.toml|.mise.toml|.tool-versions|.nvmrc|.node-version|go.mod|go.sum|requirements*.txt|pyproject.toml|poetry.lock|uv.lock|\
    Gemfile|Gemfile.lock|Cargo.toml|Cargo.lock) echo deps ;;
  esac
  case "$f" in
    skills-lock.json|skills/*|*/skills/*|.claude/skills/*|.agents/*) echo skills ;;
  esac
  case "$f" in
    */migrations/*|migrations/*|*/drizzle/*|drizzle/*|*.sql) echo migrations ;;
  esac
  case "$f" in
    .github/workflows/*|.github/actions/*|Dockerfile|*/Dockerfile|docker-compose*.yml|compose*.yml|railway.*|*/railway.*|\
    vercel.json|*/vercel.json|fly.toml|netlify.toml|render.yaml|Procfile|nixpacks.toml) echo ci ;;
  esac
  case "$base" in
    CLAUDE.md|AGENTS.md|development.md|commands.sh|agents.sh) echo agent ;;
  esac
  case "$f" in .claude/settings.json|.claude/hooks/*) echo agent ;; esac
  case "$base" in
    doppler.yaml|.env.example|.env.sample|*.env.example|*secrets*) echo secrets ;;
  esac
}

# Dependency diff from every package.json that changed: added, removed, changed, and major bumps.
deps_diff() { # deps_diff <old> <new> <files...>
  local old=$1 new=$2; shift 2
  local f
  for f in "$@"; do
    case "${f##*/}" in
      package.json)
        { git show "$old:$f" 2>/dev/null || echo '{}'; } > "$TMP/a.json"
        { git show "$new:$f" 2>/dev/null || echo '{}'; } > "$TMP/b.json"
        jq -rn --arg f "$f" --slurpfile a "$TMP/a.json" --slurpfile b "$TMP/b.json" '
          def deps($p): [($p.dependencies // {}), ($p.devDependencies // {}), ($p.optionalDependencies // {}), ($p.peerDependencies // {})] | add // {};
          def major($v): ($v | tostring | capture("(?<m>[0-9]+)") .m // "?");
          (try deps($a[0]) catch {}) as $o | (try deps($b[0]) catch {}) as $n
          | ($f | if . == "package.json" then "" else " (\(.))" end) as $where
          | ([$n | keys[] | select($o[.] == null) | "+ \(.) \($n[.])"]
             + [$o | keys[] | select($n[.] == null) | "- \(.)"]
             + [$n | keys[] | select($o[.] != null and $o[.] != $n[.])
                 | "\(.) \($o[.]) → \($n[.])" + (if major($o[.]) != major($n[.]) then " (major)" else "" end)])
          | .[] | . + $where' 2>/dev/null
        ;;
      mise.toml|.mise.toml|.tool-versions|.nvmrc|.node-version)
        git diff -U0 "$old" "$new" -- "$f" | grep -E '^[+-][^+-]' | grep -vE '^[+-]\s*(#|$)' \
          | sed -E "s/^\+/+ /; s/^-/- /; s|\$| ($f)|"
        ;;
    esac
  done
}

# Skills diff from the two skills-lock.json versions; computedHash tells a content change from a pin-only move.
skills_diff() { # skills_diff <old> <new>
  { git show "$1:skills-lock.json" 2>/dev/null || echo '{"skills":{}}'; } > "$TMP/sa.json"
  { git show "$2:skills-lock.json" 2>/dev/null || echo '{"skills":{}}'; } > "$TMP/sb.json"
  jq -rn --slurpfile a "$TMP/sa.json" --slurpfile b "$TMP/sb.json" '
    ($a[0].skills // {}) as $o | ($b[0].skills // {}) as $n
    | ([$n | keys[] | select($o[.] == null)] | if length > 0 then "added " + join(", ") else empty end),
      ([$o | keys[] | select($n[.] == null)] | if length > 0 then "removed " + join(", ") else empty end),
      ([$n | keys[] | select($o[.] != null and $o[.].computedHash != $n[.].computedHash)]
        | if length > 0 then "updated " + join(", ") else empty end),
      ([$n | keys[] | select($o[.] != null and $o[.].computedHash == $n[.].computedHash and $o[.] != $n[.])]
        | if length > 0 then "pin moved only " + join(", ") else empty end)' 2>/dev/null | paste -sd ';' - | sed 's/;/; /g'
}

# The app's install command: its `<prefix>-install` in commands.sh, else by lockfile.
install_cmd() {
  local fn
  if [[ -f commands.sh ]]; then
    fn=$(grep -oE '^[a-z0-9][a-z0-9_-]*-install\(\)' commands.sh | head -1 | tr -d '()')
    [[ -n "$fn" ]] && { echo "source commands.sh && $fn"; return; }
  fi
  if [[ -f pnpm-lock.yaml ]]; then echo "pnpm install --frozen-lockfile"
  elif [[ -f package-lock.json ]]; then echo "npm ci"
  elif [[ -f yarn.lock ]]; then echo "yarn install --frozen-lockfile"
  elif [[ -f bun.lock || -f bun.lockb ]]; then echo "bun install --frozen-lockfile"
  fi
}

sync_repo() { # sync_repo <dir>: prints the repo's block
  local dir=$1 name default branch dirty pr="" old new head status moved=0 detail="" actions=()
  cd "$dir" 2>/dev/null || { echo "## ${dir##*/}: failed (no such directory)"; echo; return 1; }
  name=$(basename "$(git rev-parse --show-toplevel 2>/dev/null || pwd)")
  git rev-parse --git-dir >/dev/null 2>&1 || { echo "## $name: failed (not a git repo)"; echo; return 1; }

  if ! git fetch -q --prune origin 2>"$TMP/fetch.err"; then
    echo "## $name: failed (git fetch: $(head -1 "$TMP/fetch.err"))"; echo; return 1
  fi
  # Trunk: --trunk, else what the remote says is its default (a local origin/HEAD can be stale), else main/master.
  default=$TRUNK
  [[ -n "$default" ]] || default=$(git ls-remote --symref origin HEAD 2>/dev/null | sed -nE 's|^ref: refs/heads/([^[:space:]]+)[[:space:]]+HEAD$|\1|p')
  [[ -n "$default" ]] || default=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')
  if [[ -z "$default" ]] || ! git rev-parse -q --verify "origin/$default" >/dev/null; then
    default=""
    for b in main master; do git rev-parse -q --verify "origin/$b" >/dev/null && { default=$b; break; }; done
  fi
  [[ -n "$default" ]] || { echo "## $name: failed (no origin/main or origin/master)"; echo; return 1; }
  new=$(git rev-parse "origin/$default")
  head=$(git rev-parse HEAD)
  branch=$(git branch --show-current)
  dirty=$(git status --porcelain --untracked-files=no | wc -l | tr -d ' ')
  old=$(git merge-base HEAD "origin/$default" 2>/dev/null || echo "$head")

  if [[ -n "$branch" && "$branch" != "$default" ]] && command -v gh >/dev/null; then
    pr=$(gh pr view "$branch" --json number,state -q '"\(.state) #\(.number)"' 2>/dev/null || true)
  fi

  # Decide whether and how to move the checkout.
  if [[ "$old" == "$new" && ( "$branch" == "$default" || -z "$branch" ) && "$head" == "$new" ]]; then
    status="already current"
  elif [[ "$dirty" -gt 0 ]]; then
    status="skipped ($dirty uncommitted change(s); commit or stash them yourself, then rerun)"
  elif [[ -z "$branch" ]]; then
    status="not moved (detached HEAD at ${head:0:7})"
  elif [[ "$branch" == "$default" ]]; then
    if git merge-base --is-ancestor HEAD "origin/$default"; then
      git merge -q --ff-only "origin/$default" && { moved=1; status="synced"; actions+=("fast-forwarded $default"); }
    else
      status="not moved ($default has local commits not on origin; push them through a PR)"
    fi
  elif [[ "$pr" == MERGED* || "$pr" == CLOSED* ]]; then
    local state; state=$(tr '[:upper:]' '[:lower:]' <<<"${pr%% *}")
    if git worktree list --porcelain | grep -qx "branch refs/heads/$default"; then
      # In a worktree, the default branch is checked out elsewhere: move to its tip, detached.
      git switch -q --detach "origin/$default" && { moved=1; status="synced"
        actions+=("left $branch (PR ${pr#* } $state) for origin/$default, detached: $default is checked out in another worktree; branch from here"); }
    elif git switch -q "$default" 2>/dev/null && git merge -q --ff-only "origin/$default" 2>/dev/null; then
      moved=1; status="synced"; actions+=("left $branch (PR ${pr#* } $state) for $default")
    else
      status="failed (could not switch to $default and fast-forward)"
    fi
  else
    status="not moved (on $branch${pr:+, PR ${pr#* } open})"
  fi

  echo "## $name: $status"
  if [[ "$old" == "$new" ]]; then echo; return 0; fi

  # Report what landed between the common ancestor and the default branch's tip.
  local count; count=$(git rev-list --count "$old..$new")
  echo "- **Range:** ${old:0:7}..${new:0:7} on $default, $count commit(s)"
  git log --format='%s' "$old..$new" > "$TMP/subjects"
  echo "- **Commits:** $(sed -nE 's/^([a-z]+)(\([^)]*\))?!?:.*/\1/p' "$TMP/subjects" | sort | uniq -c | sort -k1,1nr -k2 \
    | awk '{print $2 " " $1}' | list 10)$( n=$(grep -cvE '^[a-z]+(\([^)]*\))?!?:' "$TMP/subjects"); [[ $n -gt 0 ]] && echo ", other $n")"
  # Newest first; identical subjects (e.g. automated pointer bumps) collapse into one line with a count.
  git log --format='%h %s' "$old..$new" | awk '
    { h = $1; s = substr($0, length(h) + 2)
      if (!(s in n)) { order[++k] = s; first[s] = h } n[s]++ }
    END { for (i = 1; i <= k; i++) { s = order[i]
            printf "  - %s %s%s\n", first[s], s, (n[s] > 1 ? " (×" n[s] ")" : "") } }' > "$TMP/lines"
  head -30 "$TMP/lines"
  [[ $(wc -l < "$TMP/lines") -gt 30 ]] && echo "  - … +$(( $(wc -l < "$TMP/lines") - 30 )) more"
  # Submodules whose pinned commit moved.
  local subs; subs=$(git diff --raw "$old" "$new" | awk '$2 == "160000" || $1 == ":160000" {print $NF " " substr($3,1,7) "→" substr($4,1,7)}' | list 10)
  [[ -n "$subs" ]] && echo "- **Submodules moved:** $subs"

  git diff --name-only "$old" "$new" > "$TMP/files"
  : > "$TMP/buckets"
  while IFS= read -r f; do bucket "$f" | sed "s|\$|	$f|"; done < "$TMP/files" > "$TMP/buckets"
  in_bucket() { awk -F'\t' -v b="$1" '$1 == b {print $2}' "$TMP/buckets"; }

  local depfiles; mapfile -t depfiles < <(in_bucket deps)
  if [[ ${#depfiles[@]} -gt 0 ]]; then
    local dd; dd=$(deps_diff "$old" "$new" "${depfiles[@]}")
    echo "- **Dependencies:** changed ($(printf '%s\n' "${depfiles[@]}" | list 6))"
    [[ -n "$dd" ]] && sed 's/^/  - /' <<<"$dd" | head -25
  else
    echo "- **Dependencies:** no change"
  fi

  local skillfiles; skillfiles=$(in_bucket skills)
  if [[ -n "$skillfiles" ]]; then
    local sd=""; grep -qx 'skills-lock.json' <<<"$skillfiles" && sd=$(skills_diff "$old" "$new")
    local own; own=$(grep -v '^skills-lock.json$' <<<"$skillfiles" | sed -E 's#^(\.claude/)?skills/([^/]+)/.*#\2#; s#^.*/skills/([^/]+)/.*#\1#' | sort -u | list 8)
    echo "- **Skills:** ${sd:-lock unchanged}${own:+; files changed in: $own}"
  else
    echo "- **Skills:** no change"
  fi

  local need=() m c a s
  m=$(in_bucket migrations | list 5); [[ -n "$m" ]] && need+=("migrations: $m")
  s=$(in_bucket secrets)
  if [[ -n "$s" ]]; then
    local names; names=$(while IFS= read -r f; do git diff -U0 "$old" "$new" -- "$f" | grep -E '^\+[^+]' \
      | grep -oE '\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b'; done <<<"$s" | sort -u | list 10)
    need+=("secrets/env: $(list 4 <<<"$s")${names:+ (new names: $names)}")
  fi
  c=$(in_bucket ci | list 5); [[ -n "$c" ]] && need+=("CI/deploy: $c")
  a=$(in_bucket agent | list 6); [[ -n "$a" ]] && need+=("agent docs/workflow (read them): $a")
  if [[ ${#need[@]} -gt 0 ]]; then
    echo "- **Needs action:**"; printf '  - %s\n' "${need[@]}"
  else
    echo "- **Needs action:** none"
  fi

  if [[ -n "$branch" && "$branch" != "$default" && $moved == 0 ]]; then
    local overlap; overlap=$(comm -12 <(git diff --name-only "$old" HEAD | sort) <(sort "$TMP/files") | list 8)
    if [[ -n "$overlap" ]]; then
      echo "- **Overlap with $branch:** $overlap. Before editing it again: ship-changes' pull-base.sh"
    else
      echo "- **Overlap with $branch:** none. Behind $default is fine; no need to pull it in"
    fi
  fi

  # Installs, only for what changed, and only once the checkout moved.
  if [[ $moved == 1 ]]; then
    [[ -f .gitmodules ]] && git submodule update -q --init 2>/dev/null && actions+=("updated submodules")
    if [[ $INSTALL == 1 ]]; then
      local cmd
      if [[ ${#depfiles[@]} -gt 0 ]]; then
        cmd=$(install_cmd)
        if [[ -n "$cmd" ]]; then
          if run "$TMP/install.log" bash -lc "$cmd"; then actions+=("installed: $cmd")
          else actions+=("install FAILED: $cmd: $(tail -1 "$TMP/install.log")"); status="failed"; fi
        fi
      fi
      if [[ -n "$skillfiles" && -f skills-lock.json ]]; then
        if run "$TMP/skills.log" npx -y skills install --frozen-lockfile; then actions+=("reinstalled skills from skills-lock.json")
        else actions+=("skills install FAILED: $(tail -1 "$TMP/skills.log")"); fi
      fi
      # Installs that rewrite tracked files shouldn't leave the checkout dirty.
      local f; for f in skills-lock.json pnpm-workspace.yaml; do
        git ls-files --error-unmatch "$f" >/dev/null 2>&1 && ! git diff --quiet -- "$f" && git checkout -q -- "$f" && actions+=("restored $f")
      done
      [[ -d .agents ]] && ! git ls-files --error-unmatch .agents >/dev/null 2>&1 && rm -rf .agents
    elif [[ ${#depfiles[@]} -gt 0 || -n "$skillfiles" ]]; then
      actions+=("installs skipped (--no-install): run the app's install and skills install")
    fi
  fi
  if [[ ${#actions[@]} -gt 0 ]]; then
    echo "- **Actions:** $(printf '%s\n' "${actions[@]}" | paste -sd ';' - | sed 's/;/; /g')"
  else
    echo "- **Actions:** none"
  fi
  echo
  [[ "$status" != failed* ]]
}

rc=0
for r in "${REPOS[@]}"; do
  ( sync_repo "$r" ) || rc=1
done

if [[ $GLOBAL == 1 ]]; then
  if curl -fsSL https://raw.githubusercontent.com/aljorhythm/devtools/master/my-skills.sh -o "$TMP/my-skills.sh" \
     && (cd "$HOME" && if command -v mise >/dev/null; then mise exec -- bash "$TMP/my-skills.sh"; else bash "$TMP/my-skills.sh"; fi) </dev/null >"$TMP/global.log" 2>&1; then
    echo "## Global skills: reinstalled from devtools master ($(ls "$HOME/.claude/skills" 2>/dev/null | list 12))"
  else
    echo "## Global skills: FAILED ($(tail -1 "$TMP/global.log" 2>/dev/null))"; rc=1
  fi
fi
exit $rc
