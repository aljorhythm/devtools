---
name: github-audit
description: "Audit a GitHub repo's settings against my style — only linear history (rebase-merge only, linear history required, no force pushes), the pipeline must pass (CI on PRs, every PR check required, auto-merge) and production secrets only reach the default branch — report PASS/FAIL per setting, and fix them only after confirmation. Use when asked to audit, check or set up a repo's GitHub settings, branch protection, merge methods, required checks, or to make a repo match my conventions."
compatibility: "Requires gh (authenticated, with admin rights on the repo to apply fixes). Branch protection on private repos needs GitHub Pro or an org with a paid plan."
---

# GitHub Audit — My Repo Style

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/github-audit`](https://github.com/aljorhythm/devtools/tree/master/skills/github-audit)
> and is installed from there. **Raise any change as a PR to that repo**, not to a project that merely uses
> the skill.

## The style

The style below is what a reference repo of the user's passes in full.

**Only linear history**
- Rebase is the one merge method: no merge commits, no squash merges.
- `required_linear_history` is on for the default branch.
- No force pushes or deletions on the default branch, and admins are included (`enforce_admins`).
- Branches land as **one commit**, rebased onto the latest default branch. This is a workflow rule (see
  `ship-changes`), helped by a CI rebase check (below).

**Pipeline must pass**
- A CI workflow runs on `pull_request`.
- Its job(s) are **required status checks**, and **strict**: a PR must be up to date with the default branch
  before it merges, so its checks ran on what will land. A PR's checks run on its own branch, so two PRs that
  each pass can break the default branch together, and then nothing deploys until someone fixes it. The cost:
  after each merge, the next PR is rebased and runs its checks again. *(Source: turned off in five repos after
  it slowed merging down, 2026-12-08; turned on again in every repo after two green PRs left a private app's
  default branch not compiling and its deploys stopped, 2026-12-28.)*
- PRs are required (0 approvals is fine), so checks always run. "Update branch" is on, so a PR that is behind
  catches up with one press, or `gh pr update-branch <n> --rebase`.
- Auto-merge is on, so a PR marked `gh pr merge --auto --rebase` merges itself once its checks pass.
- **Head branches are deleted on merge** (`delete_branch_on_merge`). GitHub then retargets PRs stacked on
  the merged branch to the default branch. Branch protection only guards the default branch, so without
  this a stacked PR can merge into its stale base, past failing checks, and never reach the default branch.
  *(Source: three PRs in a private app merged into a merged PR's leftover branch, 2026-12-21.)*
- **Every check that runs on PRs is required.** A check that runs but isn't required can fail and the PR still
  merges, so "the pipeline must pass" only holds for the checks listed. The audit samples the last five open or
  merged PRs and fails on any check name that ran on them but isn't required; checks skipped on every sampled PR,
  and runs that start when a PR closes (a teardown), don't count. *(Source: a private app's PRs merged with a
  failing preview deploy because only some of its checks were required, 2026-12-21.)*

**Production secrets only reach the default branch**
- An environment named `production` (any case) only accepts deployments from the default branch: custom branch
  policies listing exactly the default branch, or protected branches only. An environment any branch can use lets
  a workflow on any pushed branch read production's secrets, before review. *(Source: a private app's production
  environment accepted every branch until it was limited to its default branch, 2026-12-21.)*
- **A package published on a GitHub Release** runs on the release's tag, not a branch, so an environment limited
  to the default branch refuses the publish. Prefer publishing from a manual run (`workflow_dispatch`) on the
  default branch, which keeps the rule as it is. Otherwise add a tag policy for the release tags (`v*`): any
  writer who can push a tag can then reach production's secrets, so the audit still reports it, and the repo
  records it as a known exception. *(Source: a public npm package's publish workflow ran on releases; limiting
  its production environment to the default branch would have refused every publish, 2026-12-24.)*

**Run it when a repo is created, or the first time you touch it, before its first PR merges.** Until the
settings are applied, PRs can land as merge commits that can only be removed by rewriting the default branch.
*(Source: aljorhythm/devtools #8 and #9 merged as merge commits before the settings were applied, 2026-11-29.)*

## 1. Audit (read-only)

```bash
.claude/skills/github-audit/scripts/audit.sh <owner/repo>   # from the repo root; with no argument, audits this repo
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

- Optional, and recommended where protection is BLOCKED: a rebase check job:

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
  "required_status_checks": { "strict": true, "contexts": ["<check name>"] },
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

**d. Require every check that runs on PRs.** Replace the list with every name the audit found plus the ones
already required (the list is the whole set, not an addition):

```bash
gh api -X PATCH repos/<owner/repo>/branches/<default>/protection/required_status_checks --input - <<'EOF'
{ "strict": true, "contexts": ["<check name>", "<another check name>"] }
EOF
```

A check gated by `paths` (on the workflow's trigger) can't be required: on a PR that doesn't touch those paths it
never reports, and the PR waits forever. Make its workflow run on every PR and skip the job instead (a job-level
`if:` on a scope job's output); a skipped required check counts as passed. Then require it.

**e. Limit production to the default branch:**

```bash
gh api -X PUT repos/<owner/repo>/environments/production --input - <<'EOF'
{ "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
EOF
gh api -X POST repos/<owner/repo>/environments/production/deployment-branch-policies -f name=<default> -f type=branch
```

Drop any other branch policy it lists (`gh api repos/<owner/repo>/environments/production/deployment-branch-policies`,
then `-X DELETE .../deployment-branch-policies/<id>`).

**f. Re-run the audit and show the result.** Done means the audit reports "matches the style", or only
BLOCKED/WARN items the user has accepted.

## Rules

- **Read-only by default.** Never PATCH or PUT repo settings without an explicit yes for that repo.
- **Only require checks that exist and pass**, or PRs block forever: check names on a recent PR before requiring them.
- `enforce_admins: true` binds the owner too: direct pushes to the default branch stop working. Mention this
  before applying.
- **Don't rewrite published default-branch history** to remove old merge commits.
