---
name: check-prs
description: "Report, in one fixed table, whether each open PR is ready to merge or needs a rebase, conflict resolution, a check fixed, or another PR merged first — a row per PR, with CI, commits behind the base branch, conflicts now and after other open PRs merge, and the next step. Read-only. By default it covers the session's own PRs. Use when asked to check PR status, which PRs are ready, what's blocking my PRs, or whether PRs need rebasing."
compatibility: "Requires gh (authenticated) and jq."
---

# Check PRs — Is Each Open PR Ready to Merge?

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/check-prs`](https://github.com/aljorhythm/devtools/tree/master/skills/check-prs)
> and is installed from there. **Raise any change as a PR to that repo**, not to a project that merely uses
> the skill.

## Run it

By default, report **this session's PRs**: the ones it opened or pushed to. Pass them by URL or
`owner/repo#number`; merged and closed ones are left out of the report, and listed after it in one line each.
*(Source: a report on three PRs showed one, the other two having merged, 2026-12-14.)*

The script is in this skill's own `scripts/` folder. Each repo installs its skills with `npx skills` from its own
`skills-lock.json`, so that's `.claude/skills/check-prs/` in the repo: use the skill's base directory, not a fixed
path. *(Source: a project-level install had no `~/.claude/skills/check-prs`, and the documented command failed
with "no such file", 2026-12-20; skills are repo-local, the user said, 2026-12-23.)*

```bash
<skill dir>/scripts/check-prs.sh <pr-url | owner/repo#n> [...]   # these PRs (the default for a session)
<skill dir>/scripts/check-prs.sh owner/repo [...]               # every open PR in these repos
<skill dir>/scripts/check-prs.sh                                # all my open PRs across GitHub
```

- **This session's PRs** unless the user asks for more ("all my PRs", a repo). If the session has none, say
  so and offer the wider report. *(Source: the user asked for "only this session" when every open PR was
  listed, 2026-12-09, and again for this skill's default, 2026-12-13.)*
- **Other PRs**, in one line after the report, only if they block or conflict with this session's.

Show the user the script's output as it is, **as Markdown, not in a code block**, so each PR's link can be
clicked: the format is fixed so answers look the same every time. *(Source: the user couldn't click PR links
in a fenced report, 2026-12-11.)* Add a short summary after it only if asked, or to point at the PRs that
need the user (conflicts, failing checks).

## The format

One table, a row per PR, sorted by repo then PR number. *(Source: the user asked for a table with these
columns, the same in every session's report, 2026-12-25.)*

```markdown
| PR | Description | Rebased | Conflicts | CI | Next |
| --- | --- | --- | --- | --- | --- |
| [repo #24](https://github.com/owner/repo/pull/24 ) | docs: some change | yes | none | passed | merge |
```

The space after each URL is on purpose: it's still a link as Markdown, and where the raw text is shown (a terminal's
collapsed command output) the clickable URL ends at the space, not at the bracket. *(Source: the user pressed a link
in the raw output and the URL had the closing bracket on it, 2026-12-26.)*

When a PR changes a document, the table gains a last column, **pocketdiff**:

```markdown
| PR | Description | Rebased | Conflicts | CI | Next | pocketdiff |
| --- | --- | --- | --- | --- | --- | --- |
| [repo #24](https://github.com/owner/repo/pull/24 ) | docs: some change | yes | none | passed | merge | [guide.md](https://pocketdiff.dev/github/owner/repo/pull/24/files/docs/guide.md ) |
```

- **Rebased:** `yes` | `N behind, fine` | `no: N behind, required` (the repo requires up to date)
- **Conflicts:** `none` | `yes: files` | `after #N merges (files)` | `#N after this (files)`
- **CI:** `passed` | `running` | `failed: names` | `none`
- **Next:** `merge` | `mark ready` | `rebase` | `resolve conflicts` | `fix the check` | `wait for CI` |
  `wait on #N, then rebase` | ...

- **pocketdiff:** a link to read the PR's documents on a phone | empty (the PR has none). No PR with a document, no
  column.

What each column means:

- **CI.** A failing check that also fails on the tip of the base branch is marked
  `also on main: pipeline?`: the failure is probably the pipeline's (a runner image, a secret, a
  flaky deploy), not the PR's. Look at the logs before saying which (`gh run view --log-failed`).
  A check that failed in seconds with **no steps and no log** never started: `gh run view <run id>` says why
  under ANNOTATIONS. "Recent account payments have failed or your spending limit needs to be increased" blocks
  every workflow on the account until its owner fixes billing: say so, rather than re-run or call it the PR's.
  *(Source: a private app's checks and production deploy didn't start for an hour; the log fetch said
  `BlobNotFound`, the annotation said why, 2026-12-23.)*
- **Rebased.** Commits on the base branch since the PR's merge base (`gh api repos/R/compare/<head>...<base>`).
  Being behind only blocks a merge in a repo that requires branches to be up to date (GitHub then says
  `BEHIND`); otherwise it's reported as "fine", for information. A clean rebase is
  `gh pr update-branch <n> --rebase --repo R`.
- **Conflicts.** `yes` is GitHub's own verdict (`mergeable` CONFLICTING / `mergeStateStatus` DIRTY);
  the files named are the ones both the PR and the base changed since the merge base. Conflicts need a
  hand rebase that understands both sides. "After #N merges" means two open PRs edit the same
  file; the one closer to ready (ready, waiting, behind, failing, conflicting, draft; then lower number)
  should merge first and the other rebases after.
- **pocketdiff.** A document is a Markdown or HTML file the PR adds or changes: what a person reads rather than runs.
  One document links to that file, several to the whole PR, on pocketdiff.dev, which lays a GitHub change out for
  a phone, documents first. The reader signs in there with GitHub and sees only what their account can; without a
  sign-in the page answers 401, so don't fetch a link to check it. Reviewing and merging stay on GitHub. When you
  name such a PR in a sentence instead, put the same link after it: `([pocketdiff](https://pocketdiff.dev/github/... ))`.
  *(Source: the user wanted the link only where a PR has documents to review, Markdown and HTML, 2026-12-28.)*
- **Next.** Every step that applies, most urgent first, joined by `;`. "Blocked by a branch rule" means
  GitHub says BLOCKED with nothing else visibly wrong: usually a required review or a required check that
  never ran.

## Rules

- **Read-only.** The skill never rebases, pushes, comments or merges. Rebasing a branch is its own
  session's job (one writer per branch); report the step and let the user or that session do it.
- **To wait** for a PR to merge, close or get reviewed, listen instead of polling:

  ```bash
  node .claude/skills/dev-loop/scripts/pr-listen.mts <pr-url>
  ```

  It exits after the first event; read the PR again then, and run it again for the next one. It's dev-loop's:
  one fixed event set, so a PR's listens share one subscription, and it deletes the PR's subscriptions once it
  has merged or closed (each outlives the command by 24 hours, and the account has a limit). Without dev-loop,
  use `gh event listen` with the same four events and delete a finished PR's subscriptions with
  `gh event subscription delete`.
