#!/usr/bin/env bash
# Claude Code SessionStart hook for the dev loop's step 0 ("Sync first"): brings a new or resumed session up to
# trunk before it starts work. Wire it in a repo's .claude/settings.json (see SKILL.md).
#
# - No commits of its own and nothing uncommitted (the default branch, or a new session's worktree branch), behind
#   origin: fast-forwards it to origin's default branch, since nothing can be lost, and says what to do about what
#   changed (skills, dependencies, agent docs).
# - On a branch whose PR has merged or closed: says to switch to the default branch and pull.
# - Installed skills that aren't the ones skills-lock.json pins: installs them, in this checkout and in the main
#   checkout when this is a linked worktree (whose hooks fall back to the main checkout's skills). .claude/skills/ is
#   git-ignored, so a pull, a new worktree or a checkout nobody has pulled in leaves old copies behind. What was
#   installed last is remembered in the git dir (skills-lock.installed: the lock's SHA-256), so a current checkout
#   costs one hash.
# Then, every time, the routine: how a session works here, in a few lines, so a session that never loads the skill
# still ends its turns the same way. With a northstar.md in the repo, its first line says to read it. Never stashes, resets or discards.
# Reads the hook's JSON on stdin; prints the hook's JSON answer; never blocks the session.
set -uo pipefail

input=$(cat)
command -v jq >/dev/null || exit 0
dir=$(jq -r '.cwd // empty' <<<"$input"); dir=${dir:-$PWD}
git -C "$dir" rev-parse --git-dir >/dev/null 2>&1 || exit 0

# skills_current <checkout>: installs what its skills-lock.json pins unless that lock was the last one installed.
# Prints a sentence when it installed or couldn't.
skills_current() {
  local root=$1 lock="$1/skills-lock.json" stamp want
  [ -f "$lock" ] && command -v npx >/dev/null || return 0
  stamp="$(git -C "$root" rev-parse --absolute-git-dir 2>/dev/null)/skills-lock.installed"
  want=$(sha256sum "$lock" | cut -d' ' -f1)
  [ "$(cat "$stamp" 2>/dev/null)" = "$want" ] && return 0
  if (cd "$root" && timeout 12 npx skills install --frozen-lockfile --force >/dev/null 2>&1); then
    echo "$want" > "$stamp"
    echo " Installed the skills $root/skills-lock.json pins: the installed copies weren't those."
  else
    echo " Couldn't install the skills $root/skills-lock.json pins: run the repo's skills install (its <app>-install or npx skills install --frozen-lockfile --force)."
  fi
}
# Every checkout whose skills this session uses: its own, and the main checkout's when this is a linked worktree.
all_skills_current() {
  local top main
  top=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) || return 0
  skills_current "$top"
  # Pinned skills with a different copy in the user's own folder: /<name> can load that old one.
  local user="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills" old="" name
  if [ -f "$top/skills-lock.json" ] && [ -d "$user" ]; then
    while IFS= read -r name; do
      [ -f "$user/$name/SKILL.md" ] && [ -f "$top/.claude/skills/$name/SKILL.md" ] \
        && ! cmp -s "$user/$name/SKILL.md" "$top/.claude/skills/$name/SKILL.md" && old+=" $name"
    done < <(jq -r '.skills // {} | keys[]' "$top/skills-lock.json" 2>/dev/null)
    [ -z "$old" ] || echo " Old copies in the user's own skills folder ($user) differ from this repo's:$old. /<name> can load the old one: follow this repo's copy, and tell the user they can remove them (npx skills remove$old -g -y)."
  fi
  main=$(dirname "$(git -C "$dir" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)")
  [ "$main" = "$top" ] || [ ! -d "$main/.git" ] || skills_current "$main"
}
# What every session is told, whether or not it ever loads the dev-loop skill: the hooks reach every session, and a
# skill only the ones that load it. Short on purpose; the skill has the rest.
# A repo that has a northstar.md (what it is for, and what comes first) has every session read it, not only an idle
# one: what the user asks for is weighed against it too. The file's content is the repo's own.
northstar=""
[ -f "$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)/northstar.md" ] && northstar="
- Read northstar.md first: what this repo is for, and what comes first. Weigh what you're asked against it, and work toward it in small, lean steps."
routine="How a session works in this repo (the dev-loop skill has the rest: read it before a change):$northstar
- Trunk is synced for you, at the start and whenever it moves. The user should never have to type sync-trunk or check-prs.
- Before any code change, load this app's test-first skill (<app>-tdd): one failing test, seen failing for the right reason, then the code for it. Not tests in a batch, and not a test written after.
- One behaviour per PR, split before it is opened and not after a review: a PR someone can read in one sitting.
- Each PR you open gets a listener in the background, when the hook says so. Never poll a PR or its checks.
- Each message from the user brings your open PRs as check-prs reads them at that moment: use that, and read a PR again only after you change it.
- End every turn with that table: a row for each PR that changed this turn or still needs someone, and every PR you name anywhere a link. Then at most a 'Needs you:' line and one 'Question:' line with your recommendation, asked so that a plain 'yes' means your recommendation: never an either/or. No recap."
answer() { # answer <note>: the hook's JSON: what it found about this checkout, if anything, then the routine
  jq -nc --arg t "${1:+$1 (dev-loop step 0)

}$routine" '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $t}}'
  exit 0
}

git -C "$dir" fetch -q origin 2>/dev/null || answer "$(all_skills_current | sed 's/^ //')"
default=$(git -C "$dir" symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')
default=${default:-main}
branch=$(git -C "$dir" branch --show-current)
[ -n "$branch" ] || answer "$(all_skills_current | sed 's/^ //')"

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
skills=$(all_skills_current)
[ -n "$note" ] || skills=${skills# }
answer "$note$skills"
