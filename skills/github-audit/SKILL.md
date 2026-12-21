---
name: github-audit
description: "Audit a GitHub repo's settings against my style — only linear history (rebase-merge only, linear history required, no force pushes) and the pipeline must pass (CI on PRs, required status checks, auto-merge) — report PASS/FAIL per setting, and fix them only after confirmation. Use when asked to audit, check or set up a repo's GitHub settings, branch protection, merge methods, required checks, or to make a repo match my conventions."
compatibility: "Requires gh (authenticated, with admin rights on the repo to apply fixes). Branch protection on private repos needs GitHub Pro or an org with a paid plan."
---

# GitHub Audit — My Repo Style

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/github-audit`](https://github.com/aljorhythm/devtools/tree/master/skills/github-audit)
> and is installed from there. **Raise any change as a PR to that repo**, not to a project that merely uses
> the skill.

## The style

The reference repo is `shiponlywhat/nolja`, which passes every check.

**Only linear history**
- Rebase is the one merge method: no merge commits, no squash merges.
- `required_linear_history` is on for the default branch.
- No force pushes or deletions on the default branch, and admins are included (`enforce_admins`).
- Branches land as **one commit**, rebased onto the latest default branch. This is a workflow rule (see
  `ship-changes`), helped by a CI rebase check (below).

**Pipeline must pass**
- A CI workflow runs on `pull_request`.
- Its job(s) are **required status checks**, **not strict**: a PR needn't be up to date with the default
  branch. Strict made every merge force the other open PRs to rebase and rerun CI; the CI run on pushes to
  the default branch catches two PRs that pass alone but break together, and GitHub still refuses PRs with
  merge conflicts. *(Source: turned off in five repos after it slowed merging down, 2026-12-08.)*
- PRs are required (0 approvals is fine), so checks always run. "Update branch" is on, so a PR can still
  catch up when wanted.
- Auto-merge is on, so a PR marked `gh pr merge --auto --rebase` merges itself once its checks pass.
- **Head branches are deleted on merge** (`delete_branch_on_merge`). GitHub then retargets PRs stacked on
  the merged branch to the default branch. Branch protection only guards the default branch, so without
  this a stacked PR can merge into its stale base, past failing checks, and never reach the default branch.
  *(Source: shiponlywhat/nolja #504, #505 and #470 merged into a merged PR's leftover branch, 2026-12-21.)*

**Run it when a repo is created, or the first time you touch it, before its first PR merges.** Until the
settings are applied, PRs can land as merge commits that can only be removed by rewriting the default branch.
*(Source: aljorhythm/devtools #8 and #9 merged as merge commits before the settings were applied, 2026-11-29.)*

## 1. Audit (read-only)

```bash
~/.claude/skills/github-audit/scripts/audit.sh <owner/repo>   # or run inside the repo with no argument
```

It prints one line per setting (`PASS` / `FAIL` / `WARN` / `BLOCKED`) and exits 1 if anything is off-style.
Show the user the report as a table: **setting | now | want | fix**.

- **BLOCKED:** branch protection isn't available, usually a private repo on a free personal plan (HTTP 403
  "Upgrade to GitHub Pro"). Say so plainly, then offer the options: make the repo public, upgrade, or move it to
  an org with a paid plan. Otherwise fall back to merge settings plus the CI rebase check, and note that nothing
  then *enforces* passing checks.
- **Past merge commits are only a WARN.** Never rewrite a shared default branch to remove them; the settings
  stop new ones.

## 2. Fix — only after the user confirms

These change a live repo, so **list exactly what will change and get a yes first**. Apply in this order.

**a. Merge settings**

```bash
gh api -X PATCH repos/<owner/repo> \
  -F allow_merge_commit=false -F allow_squash_merge=false -F allow_rebase_merge=true \
  -F allow_update_branch=true -F allow_auto_merge=true -F delete_branch_on_merge=true
```

**b. CI first, if it's missing.** You can't require a check that never runs: a required name with no matching
job blocks every PR forever.
- Add a workflow that runs the repo's own check command (`on: pull_request` + `push` to the default branch).
  Ask what the command is; don't invent one.
- Open it as a PR, let it run once, and read the exact job names:

  ```bash
  gh pr checks <n>    # or: gh api repos/<owner/repo>/commits/<sha>/check-runs --jq '.check_runs[].name'
  ```

- Optional, and recommended where protection is BLOCKED: a rebase check job (as in nolja's `ci.yml`):

  ```yaml
  rebase-check:
    name: Verify branch is rebased on <default>
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - run: |
          git fetch origin <default>
          [ "$(git merge-base origin/<default> HEAD)" = "$(git rev-parse origin/<default>)" ] \
            || { echo "Branch is behind <default>: git fetch && git rebase origin/<default> && git push --force-with-lease"; exit 1; }
  ```

**c. Branch protection.** Use the check names from step b, exactly as shown:

```bash
gh api -X PUT repos/<owner/repo>/branches/<default>/protection --input - <<'EOF'
{
  "required_status_checks": { "strict": false, "contexts": ["<check name>"] },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 0, "dismiss_stale_reviews": true },
  "restrictions": null,
  "required_linear_history": true,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true
}
EOF
```

**d. Re-run the audit and show the result.** Done means the audit reports "matches the style", or only
BLOCKED/WARN items the user has accepted.

## Rules

- **Read-only by default.** Never PATCH or PUT repo settings without an explicit yes for that repo.
- **Only require checks that exist and pass**, or PRs block forever.
- `enforce_admins: true` binds the owner too: direct pushes to the default branch stop working. Mention this
  before applying.
- **Don't rewrite published default-branch history** to remove old merge commits.
