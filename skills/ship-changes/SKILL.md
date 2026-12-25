---
name: ship-changes
description: "Commit and push changes following repo conventions. Detects repo pattern (single-commit vs grouped) and platform (GitLab/GitHub). Handles amend, rebase, and force-push safely."
compatibility: "Requires git. Optional: glab CLI (GitLab) or gh CLI (GitHub) for MR/PR creation"
---

# Ship Changes

Interactive workflow for committing and pushing changes following repository conventions.

**Platform-agnostic:** Works with GitHub, GitLab, Gitea, or any git host.

## Workflow Detection

### 1. Detect Version Control Platform

```bash
# Determine which platform by checking remote URL
REMOTE_URL=$(git remote get-url origin)

if [[ "$REMOTE_URL" == *"github.com"* ]]; then
  echo "GitHub (use 'gh' CLI)"
elif [[ "$REMOTE_URL" == *"gitlab"* ]]; then
  echo "GitLab (use 'glab' CLI)"
else
  echo "Other platform (use standard git commands)"
fi
```

### 2. Identify Repository Pattern

```bash
# Check if service repo (single commit per branch) or docs/notes repo (multiple logical commits)
git log --oneline -5 | head -3
```

**Single-commit repos** (services, libraries, feature branches):
- One commit per branch
- Amend workflow for updates
- Force-push for cleanup

**Multi-commit repos** (documentation, notes, monorepos):
- Multiple logical commits OK
- Group related changes together
- Regular push workflow

---

## Single-Commit Pattern: Amend Workflow

### 1. Updating an existing PR/MR? Confirm it's still open

Before amending, rebasing or force-pushing a branch that already has a PR/MR, check that it hasn't been merged
or closed meanwhile. The platform is the source of truth; your local branch goes stale the moment someone merges.

```bash
gh pr view --json state,mergedAt        # GitHub
glab mr view                            # GitLab
```

If it's merged or closed, stop: start a fresh branch from the latest target instead of rewriting merged history.

The PR can still be merged **between that check and your push**. So after pushing, confirm the PR's head is the
commit you pushed:

```bash
[ "$(gh pr view --json headRefOid -q .headRefOid)" = "$(git rev-parse HEAD)" ] && echo "PR has your commit" \
  || gh pr view --json state,mergedAt     # merged meanwhile? move the change to a fresh branch from the target
```

*(Source: a private app's PR was merged seconds before an amend was pushed. CI found no run for the new commit, and the
PR's head stayed on the old one, 2026-11-29.)*

The same goes for **editing the PR's description or title** (`gh pr edit`): check it's still open first. A merged
PR's description is its record; describing work that isn't in it misleads whoever reads it later. *(Source:
another of its PRs merged mid-work and its description was then edited to describe the next change, 2026-12-06.)*

**Then pull the target before editing.** A PR that's behind but doesn't conflict can merge as it is: don't rebase
it just to catch up. But before you edit the branch again (a fix, review feedback, a new change), rebase it onto
the latest target first, and skim what landed since: other PRs may have changed the skills, agent docs or docs
you're about to follow.

```bash
.claude/skills/ship-changes/scripts/pull-base.sh   # rebase onto the target; list what landed, flag skill/doc changes
```

Read any skill or doc change it flags before editing. *(Source: the user, after requiring branches to be up to
date was turned off in every repo, 2026-12-09.)*

**A PR stacked on another conflicts once that one is rebase-merged:** the base's commits land on the target with
new hashes, and the stacked branch still carries the old ones. Replay only its own commits:
`git rebase --onto origin/<target> <the base PR's old head>`, then `--force-with-lease`. *(Source: a private app's
stacked PR went "dirty" when the PR under it merged; the `--onto` rebase was clean, 2026-12-14.)*

### 2. Check Current State

```bash
git fetch origin
git rev-list --left-right --count origin/main...HEAD
# or
git rev-list --left-right --count origin/$(target_branch)...HEAD
```

| Output | Meaning | Next Step |
|--------|---------|-----------|
| `0 0` | No commits yet | Create new commit |
| `0 1` | 1 commit exists | Amend & update |
| `N 1` | Behind target by N | Rebase first |
| `N 2+` | Multiple commits | Squash to 1 |

### 3. Generate Commit Message

**If JIRA/issue ticket convention exists in your repo:**

```bash
# Extract ticket from branch name
git rev-parse --abbrev-ref HEAD
# Example: feat/PROJ-123-description → [PROJ-123]

# Check recent commit style
git log --oneline -10

# Format: <type>: [<TICKET>] [<component>:] <description>
# Example: feat: [PROJ-123] add user preferences panel
```

**If no ticket system, use general format:**

```bash
git commit -m "feat: add user preferences panel"
git commit -m "fix: handle null pointer in validation"
git commit -m "docs: update API authentication guide"
```

### 4. Execute Based on State

**Updating an open PR (states `0 1` and `N 1`) on GitHub: use the script.** It runs the same steps every time and
stops with an exit code instead of guessing:

```bash
.claude/skills/ship-changes/scripts/update-pr.sh                 # amend with your changes, keep the message
.claude/skills/ship-changes/scripts/update-pr.sh -m "type: …"    # …and replace the message
```

1. **Refuse:** the default branch, no PR, a PR that isn't open, or not exactly one commit (exit 2).
2. **Amend, fetch and rebase** onto the PR's target. A conflict stops it (exit 3). If nothing is left after the
   rebase, the change is already upstream (exit 4).
3. **Re-check the PR is open, then push** with `--force-with-lease`.
4. **Confirm** the PR's head is the pushed commit (exit 5 if not). It doesn't wait for CI: the PR's listener says
   when the checks finish (section 6). `--wait` blocks on that exact commit's run instead (exit 6 if it fails or
   never starts), for where nothing listens.

It also checks with `git patch-id` that the rebase left your change unchanged, unless you resolved conflicts.
The manual steps below are what it automates. *(Source: aljorhythm/devtools #13 and a private app's PR, 2026-11-29.)*

**No commit exists (0 0):**
```bash
git add -A
git commit -m "type: [TICKET] description"
git push -u origin HEAD
```

**Commit exists (0 1) - Amend** (by hand; prefer `update-pr.sh`). Always fetch and rebase before pushing:
```bash
git add -A
git commit --amend -m "type: [TICKET] updated description"
git fetch origin && git rebase origin/$(target_branch)   # nothing left → the PR was merged: use a fresh branch
git push --force-with-lease
```

**Behind target (N 1) - Rebase first:**
```bash
OLD_TIP=$(git rev-parse HEAD)
git rebase origin/$(target_branch)
# Resolve conflicts if any
git add -A
git commit --amend -m "type: [TICKET] description"
git range-diff "$OLD_TIP~1..$OLD_TIP" "origin/$(target_branch)..HEAD"   # prove nothing was dropped (see below)
git push --force-with-lease
```

**Multiple commits (N 2+) - Squash, then rebase:**
```bash
OLD_TIP=$(git rev-parse HEAD)
git reset --soft "$(git merge-base origin/$(target_branch) HEAD)"   # squash only YOUR commits
git commit -m "type: [TICKET] description"
git rebase origin/$(target_branch)                                   # replay onto latest; real conflicts surface here
# verify nothing was lost (below), THEN:
git push --force-with-lease
```

> **Never squash with `git reset --soft origin/<target>`.** If the target moved since you branched, that parents
> your *stale tree* onto the new tip and the squash commit **silently reverts everything that landed meanwhile**:
> files you never touched get deleted, with no conflict and no warning. Resetting to the **merge-base** squashes
> only your own commits; the rebase then replays your diff on top of the latest target.

**Verify nothing was lost** before force-pushing:

- **One commit rebased (N 1):** `git range-diff` pairs old and new commits. `=` means identical, and `!` should
  show only what you meant to change (e.g. the message).
- **Squashed (N 2+):** range-diff can't pair several commits with one, so it shows `<`/`>` rows even when
  nothing is lost. Compare **patch IDs** instead. The same ID means the combined change is identical:

```bash
git diff "$(git merge-base origin/$(target_branch) "$OLD_TIP")" "$OLD_TIP" | git patch-id --stable   # before
git diff "origin/$(target_branch)" HEAD | git patch-id --stable                                       # after
```

If you resolved conflicts during the rebase, the IDs will differ; review `git diff origin/$(target_branch) HEAD`.

### 5. Create/Update Merge/Pull Request (Optional)

**Detect and use the appropriate CLI for your platform:**

```bash
# For GitLab repos (use glab)
glab mr create --fill --yes --assignee @me
glab mr update --assignee @me  # Update existing

# For GitHub repos (use gh)
gh pr create --fill --assignee @me
gh pr edit --add-assignee @me  # Update existing

# For other platforms
# Use web interface or platform-specific CLI
```

If `gh pr create` says "you must first push the current branch" right after a push that succeeded (seen from a
shallow clone), name the branch: `gh pr create --head <branch> --repo <owner/repo> …`. *(Source: aljorhythm/devtools
#49, 2026-12-14.)*

**Merging:** don't merge automatically; opening and assigning the PR/MR ends this workflow. When asked to merge,
use **rebase** (`gh pr merge <n> --rebase`) so history stays linear; never create a merge commit.

**Don't stack PRs/MRs.** Branch every one off the target (`main`/`master`), never off another unmerged PR's
branch. Once the lower one squash/rebase-merges, the upper one's base is stale: its diff can land in the dead
branch instead of the target. If work depends on unmerged work, wait for it to land.

**Issues:** if the repo tracks work in issues, reference the one this resolves in the body (`Closes #N`).

**Problem and sequence:** every PR body has a `## Problem, and if we don't do this` section (the problem it
solves, and what goes wrong if it isn't merged: who notices, and what) and a `## Sequence` section (the flow it
changes, as a Mermaid `sequenceDiagram`: who calls whom, in order; "No flow change" for docs, config or a
template). Fill in the repo's PR template where it has these sections. *(Source: a private app's PR template
added both; the user had them made the rule for every repo, 2026-12-23.)*
  - **Check the body before posting it:** write it to a file and run `node scripts/doc-check.mts <file>` (the
    repo's copy of devtools' `shared/doc-check.mts`), then `gh pr create --body-file <file>`. It fails on a `;` in a
    Mermaid block: Mermaid reads `;` as the end of a statement, so the diagram doesn't render. Write `,` instead, or
    `#59;` for a real semicolon. *(Source: a private app's PR diagram broke on `403; unknown token: 401`, after an
    earlier diagram broke on a `;` too, 2026-12-24.)*
  - **Links in the body are full URLs** (`https://github.com/<owner>/<repo>/blob/<branch>/<path>`). GitHub resolves
    a relative link against the PR page, not the repo, so it 404s; doc-check fails on it too, as a missing file.
    *(Source: doc-check failed on a PR body's relative link to a repo file, 2026-12-24.)*

**Evidence:** does the diff change what users see? Then the body needs inline screenshots in an `## Evidence`
section (`gather-evidence`, or the repo's own evidence skill or PR template) before the PR counts as shipped.
Until then the PR is a **draft**: when the screenshots come from the PR's own preview, open it with
`gh pr create --draft`, wait for the deploy, add the evidence, then `gh pr ready <n>`. Ready means the reviewer
can review and merge it as it stands. *(Source: the user, 2026-12-24.)*
For a **fix**, show **before and after** on data where the bug is visible; default screenshots can miss it
entirely. No UI change: paste the test output or a curl response instead. *(Source: a private app's PR shipped a
chart-label fix with no screenshots; its default six-week shots wouldn't have shown the bug, 2026-12-03.)*

**Quick detection:**
```bash
if git remote get-url origin | grep -q github; then
  gh pr create --fill --assignee @me
elif git remote get-url origin | grep -q gitlab; then
  glab mr create --fill --yes --assignee @me
fi
```

### 6. The pipeline, on *this* commit: listen, don't watch

Don't sit on `gh pr checks --watch` or `gh run watch` for a PR: it holds the session on one PR and polls. Listen
to the PR's events in the background and carry on (dev-loop's step 7):

```bash
node .claude/skills/dev-loop/scripts/pr-listen.mts <pr-url>     # Bash with run_in_background; exits on an event
```

When it exits, read the checks of the commit you pushed, not the newest run on the branch. Right after a push,
the newest run can still be the previous commit's, and a PR reads as pending or BLOCKED while it's actually green:

```bash
gh api "repos/{owner}/{repo}/commits/$(git rev-parse HEAD)/check-runs" --jq '.check_runs[] | "\(.name) \(.conclusion)"'
gh pr view --json mergeStateStatus -q .mergeStateStatus          # CLEAN when mergeable
```

A run with no PR (the default branch's deploy) has no events to listen to: `gh run watch <id> --exit-status` in
the background is right there. *(Source: a session sat on `gh pr checks <n> --watch --interval 20`; the user:
"why are we still watching PR synchronously", 2026-12-25.)*

*(Source: a private app's first PR, 2026-11-29.)*

---

## Multi-Commit Pattern: Group and Ship

### 2. Review Changes

```bash
git status
git diff --stat
git diff --cached  # staged changes
```

### 3. Identify Logical Groups

Group related changes by:
- Feature/ticket
- Component or module
- Documentation section
- Tool or utility

### 4. Stage and Commit Each Group

```bash
# Group 1: Feature implementation
git add src/features/auth/
git add tests/features/auth/
git commit -m "feat: implement OAuth2 flow"

# Group 2: Bug fixes
git add src/utils/validation.ts
git commit -m "fix: handle edge case in date parsing"

# Group 3: Documentation
git add docs/api/auth.md
git commit -m "docs: add OAuth2 troubleshooting guide"
```

Each commit should be self-contained and make sense on its own.

### 5. Push

```bash
git push
# or
git push -u origin HEAD  # for new branch
```

---

## Commit Message Conventions

### Common Types

- **feat**: New feature or capability
- **fix**: Bug fix
- **docs**: Documentation updates
- **refactor**: Code restructuring (no behavior change)
- **test**: Test additions or updates
- **perf**: Performance improvements
- **chore**: Maintenance, dependencies, config
- **ci**: CI/CD pipeline changes

### With Ticket (if applicable)

```
type: [TICKET-123] brief description
```

### Without Ticket

```
type: brief description
```

### Component Scoping (optional)

```
type: [TICKET] component: description
type: fix: auth: prevent token expiry race condition
```

---

## Error Handling

**Rebase conflicts:**
1. View conflicts: `git diff`
2. Fix files manually
3. Stage resolved files: `git add <files>`
4. Continue rebase: `git rebase --continue`
5. Then proceed with commit/push

**Push rejected (force-with-lease failed):**
- Someone else pushed to your branch (a maintainer, automation, "update branch" merging the target in)
- Fetch and **look** at what the remote has: `git fetch && git log --oneline HEAD..origin/<branch>`
- If it carries work you don't have, don't force over it: rebuild on the remote tip
  (`git reset --hard origin/<branch>` on a scratch branch, `git cherry-pick <your commit>`), then push
- Don't fetch immediately before a lease push without inspecting: refetching refreshes the lease and defeats it
- **Rejected as `(stale info)` with nobody else pushing?** The clone has no remote-tracking ref for the branch (a
  `--single-branch` or shallow clone, a branch fetched by name into `FETCH_HEAD`), so the lease has nothing to
  compare. Name the commit you expect the remote to be on, the one your work was built on:
  `git push --force-with-lease=<branch>:<that sha> origin <branch>`. If you look it up with
  `git ls-remote origin refs/heads/<branch>`, check it's that commit first, for the reason above. *(Source: a
  single-branch clone's lease push was rejected as stale info; the explicit lease pushed, 2026-12-24.)*

**Diverged history:**
- Use `git push --force-with-lease` (safer than `--force`)
- Only overwrites remote if it matches expected state
- Use `--force` only if absolutely necessary (and you know why)

---

## Safety Rules

- **NEVER skip hooks** (`--no-verify`) unless explicitly requested
- **NEVER use `--force`** alone—always use `--force-with-lease` for safety
- **NEVER push directly to main/master/develop** (use feature branches + MR/PR workflow)
- **NEVER squash with `git reset --soft origin/<target>`**; reset to `git merge-base origin/<target> HEAD`, then rebase
- **NEVER merge automatically**; when asked, rebase-merge (no merge commits)
- **One writer per branch**: only rewrite or force-push branches you are driving
- **Test before pushing**: Run tests locally to catch issues early

---

## Quick Reference

```bash
# View staged changes
git diff --cached

# View all changes
git diff HEAD

# Amend last commit
git commit --amend

# Rebase on target
git rebase origin/main

# Squash your branch to one commit (non-interactive; agents can't use rebase -i)
git reset --soft "$(git merge-base origin/main HEAD)" && git commit

# Prove a rebase dropped nothing (one commit) / a squash changed nothing (same patch id before and after)
git range-diff <old-base>..<old-tip> origin/main..HEAD
git diff <old-base> <old-tip> | git patch-id --stable; git diff origin/main HEAD | git patch-id --stable

# Safe force push
git push --force-with-lease

# Push new branch
git push -u origin HEAD
```

---

## Contributing

Improvements to this skill should be raised as a PR against the `master` branch
of [`aljorhythm/devtools`](https://github.com/aljorhythm/devtools).

---

## Related Skills

- **Commit message generation**: Use `/commit-message` skill to format properly
- **Git conventions**: Check your repo's contributing guide for specific rules
- **MR/PR workflow**: Create and manage merge/pull requests for code review
- **gather-evidence**: screenshots for the PR body that render inline (Cloudinary)
