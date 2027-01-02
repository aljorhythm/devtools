---
name: ship-changes
description: "Commit and push changes following repo conventions. Detects repo pattern (single-commit vs grouped) and platform (GitLab/GitHub). Handles amend, rebase, and force-push safely."
compatibility: "Requires git. Optional: glab CLI (GitLab) or gh CLI (GitHub) for MR/PR creation"
---

# Ship Changes

Interactive workflow for committing and pushing changes following repository conventions.
**Platform-agnostic:** `git remote get-url origin` names the host. Use `gh` for GitHub, `glab` for GitLab, and
plain git commands (and the web interface or the platform's own CLI) for Gitea or any other host.

## Workflow Detection

`git log --oneline -5` shows which pattern the repo follows:

- **Single-commit repos** (services, libraries, feature branches): one commit per branch, amend, force-push.
- **Multi-commit repos** (documentation, notes, monorepos): several logical commits, grouped, regular push.

## Single-Commit Pattern: Amend Workflow

### 1. Updating an existing PR/MR? Confirm it's still open

Before amending, rebasing or force-pushing a branch that already has a PR/MR, check that it hasn't been merged
or closed meanwhile. The platform is the source of truth; your local branch goes stale the moment someone merges.
If it's merged or closed, stop: start a fresh branch from the latest target instead of rewriting merged history.

```bash
gh pr view --json state,mergedAt        # GitHub
glab mr view                            # GitLab
```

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
you're about to follow. Read any skill or doc change the script flags before editing. *(Source: the user, after
requiring branches to be up to date was turned off in every repo, 2026-12-09.)*

```bash
.claude/skills/ship-changes/scripts/pull-base.sh   # rebase onto the target; list what landed, flag skill/doc changes
```

**A PR stacked on another conflicts once that one is rebase-merged:** the base's commits land on the target with
new hashes, and the stacked branch still carries the old ones. Replay only its own commits:
`git rebase --onto origin/<target> <the base PR's old head>`, then `--force-with-lease`. *(Source: a private app's
stacked PR went "dirty" when the PR under it merged; the `--onto` rebase was clean, 2026-12-14.)*

### 2. Check Current State

```bash
git fetch origin
git rev-list --left-right --count origin/$(target_branch)...HEAD   # e.g. origin/main...HEAD
```

| Output | Meaning | Next Step |
|--------|---------|-----------|
| `0 0` | No commits yet | Create new commit |
| `0 1` | 1 commit exists | Amend & update |
| `N 1` | Behind target by N | Rebase first |
| `N 2+` | Multiple commits | Squash to 1 |

**When a script made the edits, read `git diff --stat` before committing,** and see each file you meant to change
in it. A script that stops halfway (a failed assertion, a pattern that matched nothing) leaves some files
untouched, and the commit after it goes through all the same. *(Source: a PR was pushed with only its test,
because the script that edited the code had stopped on an assertion and the commit ran anyway, 2027-01-02.)*

### 3. Generate Commit Message

Follow the style of `git log --oneline -10`. If the repo uses JIRA or issue tickets, take the ticket from the
branch name (`git rev-parse --abbrev-ref HEAD`: `feat/PROJ-123-description` gives `[PROJ-123]`). Formats:
[Commit Message Conventions](#commit-message-conventions).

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

**No commit exists (0 0):** `git add -A`, `git commit -m "type: [TICKET] description"`, `git push -u origin HEAD`.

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

**Multiple commits (N 2+) - Squash, then rebase** (non-interactive: agents can't use `rebase -i`):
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
  nothing is lost. Compare **patch IDs** instead. The same ID means the combined change is identical. If you
  resolved conflicts during the rebase, the IDs will differ; review `git diff origin/$(target_branch) HEAD`.

```bash
git diff "$(git merge-base origin/$(target_branch) "$OLD_TIP")" "$OLD_TIP" | git patch-id --stable   # before
git diff "origin/$(target_branch)" HEAD | git patch-id --stable                                       # after
```

### 5. Create/Update Merge/Pull Request (Optional)

```bash
glab mr create --fill --yes --assignee @me     # GitLab
glab mr update --assignee @me                  # GitLab, update existing
gh pr create --fill --assignee @me             # GitHub
gh pr edit --add-assignee @me                  # GitHub, update existing
```

If `gh pr create` says "you must first push the current branch" right after a push that succeeded (seen from a
shallow clone), name the branch: `gh pr create --head <branch> --repo <owner/repo> …`. *(Source: aljorhythm/devtools
#49, 2026-12-14.)*

**On GitHub, open it with the script,** after pushing: `scripts/open-pr.sh <title> <body-file> [--base <branch>]
[--repo <owner/repo>]`. It checks the body has its Problem and Sequence sections and passes the repo's doc-check,
checks the branch is on the remote at this commit, opens the PR as a draft assigned to you, and prints its URL and
the listener to start. Run twice, it opens one PR: the second run prints the open one. *(Source: a read of the
shared skills found these were five separate instructions, each missed at least once, 2026-12-26.)*

**A big PR gets a word on splitting it, and still opens.** Over 400 changed lines, with tests, snapshots and lock
files aside, the script says how many and in how many files, and to split it if it holds more than one behaviour.
`OPEN_PR_MAX_LINES` moves the line. *(Source: the user, of a PR of about 2,200 added lines: "split it a little more
aggresively it's hard to review", "i think each small functionality is also ok", 2027-01-02.)*

**A PR that hands work to another repo's session is opened with `--handover`.** The body then needs a
`## Handover` section (who it is for, what was checked, what is left in order, how to tell it is done), and the PR
gets the `handover` label, so `gh pr list --label handover` in a repo lists what was handed to it. Add `--local`
when a step needs a browser or a sign-in and so can't be done from a remote session (most often settings in a
provider's console): it adds the `local` label too. The title stays an ordinary Conventional Commits subject; the
label says it is a handover. Complete as it stands (a work item), it is marked ready once its checks pass; left
unfinished on purpose, it stays a draft for whoever takes it. *(Source: two handovers to one app were told apart
from its own PRs only by reading them; the user asked for the title, label and draft state to be written down,
2027-01-01.)*

**A `local` handover's browser steps leave screenshots in the PR's description, not in the repo.** One of each
step that changes a setting, attached with `gh pr edit <n> --body-file <body> --attach <file>` (`gather-evidence`
has the rest): the signed-in email and avatar covered, and never a page while a secret is on it. They are a record
of one moment, and a description keeps them without adding files to the repo. The Handover section says so, and
`--local` refuses a body that doesn't mention screenshots, so the session that takes it needn't be reminded.
`handover-laptop` has both sides of a `local` handover: writing the run sheet, and taking it on the owner's machine.
*(Source: a local session that took such a handover said it would probably not have saved screenshots unless
reminded; the rule was written only where that session didn't read, 2027-01-01.)*

- **Merging:** don't merge automatically; opening and assigning the PR/MR ends this workflow. When asked to
  merge, use **rebase** (`gh pr merge <n> --rebase`) so history stays linear; never create a merge commit.
- **Stack PRs/MRs only when they'd conflict or one must merge first.** Otherwise branch every one off the
  target (`main`/`master`). When two of your own will change the same lines, or one needs the other merged
  first, branch the second from the first, set its base to it, and say the order in both bodies: each shows only
  its own change, nothing is resolved twice, and no pipeline minutes go on a branch that must be redone. Not
  when they only share a file in different places, or the first may not merge; never onto a contributor's.
  The merge order is best effort: say it, and hold nothing up to keep it. Once the lower one merges, a repo
  that deletes head branches moves the upper one's base to the target (without that setting its diff can land
  in the dead branch: move the base by hand). Rebase the upper one only if it then needs it: it conflicts, or
  the repo requires branches up to date; the `--onto` replay is above. A rebase nobody needed is another
  pipeline run. *(Source: the user, 2026-12-28: "if we know that PRs are going to conflict we attempt to stack
  them if it makes sense", to save pipeline minutes as well; "for the merging sequence it should be best
  effort"; "no need to rebase the upper after the lower merge if not needed". This replaces "don't stack".)*
- **Issues:** if the repo tracks work in issues, reference the one this resolves in the body (`Closes #N`).

**Problem and sequence:** every PR body has a `## Problem, and if we don't do this` section (the problem it
solves, and what goes wrong if it isn't merged: who notices, and what) and a `## Sequence` section (the flow it
changes, as a Mermaid `sequenceDiagram`: who calls whom, in order; "No flow change" for docs, config or a
template). Fill in the repo's PR template where it has these sections. *(Source: a private app's PR template
added both; the user had them made the rule for every repo, 2026-12-23.)*
  - **Show what changed, not only how it ends up.** When the flow was already there, a reader needs the old one
    to see the difference. Either way works; pick by how much changed:
    - **A step added, removed or replaced:** one diagram, using what Mermaid has for it rather than words alone:
      - `rect rgb(255, 245, 200)` ... `end` shades the changed steps.
      - `Note over A,B: new` inside it names the change. Keep it to a few words: a long note runs past its box.
        What it was goes in the sentence under the diagram.
      - `autonumber` numbers the steps, so that sentence can say "steps 2 and 3 are new".
      - `box rgb(230, 245, 255) new` ... `end` round a `participant` marks one that wasn't there before.
    - **The shape itself changed** (another order, another participant): two diagrams, under **Before** and
      **After**, with the same participant names in both so they can be compared.
    - A new flow has no before: one plain diagram.

    *(Source: the user, on the diagrams in PR descriptions: "sometimes a before and after, or in the diagram we
    highlight before and after is good", "using appropriate mermaid features", 2027-01-01. The four above were
    rendered together with Mermaid 11 before being written here.)*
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

### 6. The pipeline, on *this* commit: listen, don't watch

Don't sit on `gh pr checks --watch` or `gh run watch` for a PR: it holds the session on one PR and polls. Listen
to the PR's events in the background and carry on (dev-loop's step 7):

```bash
node .claude/skills/dev-loop/scripts/pr-listen.mts <pr-url>     # Bash with run_in_background; exits on an event
```

When it exits, read the checks of the commit you pushed, not the newest run on the branch. Right after a push,
the newest run can still be the previous commit's, and a PR reads as pending or BLOCKED while it's actually green.
*(Source: a private app's first PR, 2026-11-29.)*

```bash
gh api "repos/{owner}/{repo}/commits/$(git rev-parse HEAD)/check-runs" --jq '.check_runs[] | "\(.name) \(.conclusion)"'
gh pr view --json mergeStateStatus -q .mergeStateStatus          # CLEAN when mergeable
```

A run with no PR (the default branch's deploy) has no events to listen to: `gh run watch <id> --exit-status` in
the background is right there. *(Source: a session sat on `gh pr checks <n> --watch --interval 20`; the user:
"why are we still watching PR synchronously", 2026-12-25.)*

## Multi-Commit Pattern: Group and Ship

1. **Review Changes:** `git status`, `git diff --stat`, and `git diff --cached` for what's staged.
2. **Identify Logical Groups:** by feature or ticket, component or module, documentation section, tool or utility.
3. **Stage and Commit Each Group:** `git add <the group's paths>`, then `git commit -m "type: description"`, once
   per group (the feature with its tests, a bug fix, a doc). Each commit should be self-contained and make sense
   on its own.
4. **Push:** `git push`, or `git push -u origin HEAD` for a new branch.

## Commit Message Conventions

Conventional Commit types: feat, fix, docs, refactor (no behavior change), test, perf, chore, ci.

```
type: brief description                    # no ticket system: feat: add user preferences panel
type: [TICKET-123] brief description       # with a ticket: feat: [PROJ-123] add user preferences panel
type: [TICKET] component: description      # optional component scope: fix: auth: prevent token expiry race condition
```

## Error Handling

**Rebase conflicts:** see them with `git diff`, fix the files, `git add <files>`, `git rebase --continue`, then
carry on with the commit and push.

**Push rejected (force-with-lease failed):**
- Someone else pushed to your branch (a maintainer, automation, "update branch" merging the target in). Fetch
  and **look** at what the remote has: `git fetch && git log --oneline HEAD..origin/<branch>`
- If it carries work you don't have, don't force over it: rebuild on the remote tip
  (`git reset --hard origin/<branch>` on a scratch branch, `git cherry-pick <your commit>`), then push
- Don't fetch immediately before a lease push without inspecting: refetching refreshes the lease and defeats it
- **Rejected as `(stale info)` with nobody else pushing?** The clone has no remote-tracking ref for the branch (a
  `--single-branch` or shallow clone, a branch fetched by name into `FETCH_HEAD`), so the lease has nothing to
  compare. Name the commit you expect the remote to be on, the one your work was built on:
  `git push --force-with-lease=<branch>:<that sha> origin <branch>`. If you look it up with
  `git ls-remote origin refs/heads/<branch>`, check it's that commit first, for the reason above. *(Source: a
  single-branch clone's lease push was rejected as stale info; the explicit lease pushed, 2026-12-24.)*

**Diverged history:** push with `git push --force-with-lease`, never `--force` alone: the lease only overwrites
the remote if it matches the state you expect. Use `--force` only if absolutely necessary (and you know why).

## Safety Rules

- **NEVER skip hooks** (`--no-verify`) unless explicitly requested
- **NEVER push directly to main/master/develop** (use feature branches + MR/PR workflow)
- **One writer per branch**: only rewrite or force-push branches you are driving
- **Test before pushing**: Run tests locally to catch issues early

**A hook refuses four commands before they run,** and says what to run instead: `scripts/push-guard-hook.mts`
(a push with `--force` and no lease, a push to `main`/`master`/`develop`, `git reset --soft origin/<branch>`, and
`gh pr create`, which `scripts/open-pr.sh` replaces). `--no-verify` stays a judgement: it's allowed where the
conditions allow it, so the hook lets it through. Text that only mentions one of them (a commit message, a
here-document) passes. When the user asked for exactly that command, put `SHIP_GUARD=off` in front of it.
*(Source: a read of the shared skills found these were only lines in this file, with nothing behind them,
2026-12-26; a session opened two PRs with `gh pr create`, so neither was assigned or checked by the script,
2027-01-02.)* Each repo wires it in its committed
`.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "timeout": 10,
      "command": "f=\"$CLAUDE_PROJECT_DIR/.claude/skills/ship-changes/scripts/push-guard-hook.mts\"; [ -f \"$f\" ] || f=\"$(dirname \"$(git -C \"$CLAUDE_PROJECT_DIR\" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)\")/.claude/skills/ship-changes/scripts/push-guard-hook.mts\"; [ -f \"$f\" ] && node \"$f\" || true" }] }]
  }
}
```

## Contributing

Improvements to this skill should be raised as a PR against the `master` branch
of [`aljorhythm/devtools`](https://github.com/aljorhythm/devtools).

## Related Skills

- **Commit message generation**: Use `/commit-message` skill to format properly
- **Git conventions**: Check your repo's contributing guide for specific rules
- **gather-evidence**: screenshots for the PR body that render inline (Cloudinary)
