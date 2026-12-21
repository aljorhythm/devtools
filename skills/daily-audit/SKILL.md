---
name: daily-audit
description: "Once a day, check a set of repos for what slipped through: a failing default branch, stale or failing PRs, PRs merged with failing checks, UI changes merged without screenshots, an own skill edited without its skills-lock.json, devtools pins behind. Reports in one fixed format and fixes only what's clear-cut, as PRs. Use when asked for the daily audit, or from a daily schedule."
---

# Daily audit

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/daily-audit`](https://github.com/aljorhythm/devtools/tree/master/skills/daily-audit)
> and is installed from there. **Raise any change as a PR to that repo.**

Some rules are worth checking but not worth a gate on every PR: a miss is rare, cheap, and fine to catch a day later,
and some need judgement a CI step can't make. Check them here once a day instead, the same way for every repo.
*(Source: per-PR CI checks for screenshots and skills-lock.json were added to three repos and reverted the same day as
too much machinery, 2026-12-13.)*

## 1. Gather the facts

```bash
"$SKILL_DIR/scripts/daily-audit.sh" owner/repo [owner/repo ...]     # SINCE=24h by default; e.g. SINCE=3d after a break
```

Read-only. Per repo it prints the default branch's latest run of each workflow, the open PRs (age, checks, merge
state), the PRs merged since then (files, images, a "No UI change" line, and checks that failed on the merged head),
whether `skills-lock.json` matches the repo's own `skills/`, and which devtools pins are behind, and which repo
settings fail `github-audit` (merge methods, branch protection, required checks, the production environment, deleting
head branches on merge). A setting is a rule GitHub enforces, so it's checked here rather than written down and
remembered. *(Source: the user asked for rules like "delete head branches on merge" to be deterministic, 2026-12-21.)*

## 2. Judge

- **Default branch failing:** read the log (`gh run view <id> --log-failed`). Say whether it's the code, a flaky test,
  or the pipeline (a secret, a runner, a deploy).
- **Open PRs:** call out the ones failing, conflicting, or more than two days old.
- **Merged without screenshots:** for each merged PR with no images and no "No UI change" line, look at its diff and
  decide whether it changed what the app shows. Docs, todos, locks, CI and pure logic with tests don't. Name the ones
  that did.
- **Merged with failing checks:** a merged PR whose head commit has a check that failed or timed out. It merged
  because that check isn't required; name the PRs and checks, and say whether the check should be required (see
  `github-audit`) or was a close-time job such as a teardown. *(Source: a private app's PRs merged with a failing
  preview deploy because only some of its checks were required, 2026-12-21.)*
- **skills-lock.json differs:** an own skill was edited without the lock.
- **Pins behind:** devtools changed a skill after the repo's lock did.
- **Settings off:** a repo setting differs from `github-audit`'s style.

## 3. Act on the clear-cut, report the rest

- **Fix by PR, in that repo, following its rules:** a lock that differs (run its skills-own command, commit the lock).
- **Report, don't fix:** everything else, settings included (`github-audit` fixes them once the user says yes). A failing default branch, a UI PR without screenshots or a stale PR is the
  repo's own session's to fix, or the user's call. Add a todo in that repo only if the user asks.
- **Never** merge, push to a default branch, change repo settings or deploy.

## 4. Report

One block per repo, in this order; leave out a line with nothing to say, and say "nothing to report" for a repo that's
all clear:

```markdown
## owner/repo
- **main:** failing: CI on abc1234, a flaky browser test (link) | all passing
- **PRs:** #12 failing check e2e; #9 open 4 days
- **Merged without screenshots:** #14 changed the profile header (components/header.tsx)
- **Merged with failing checks:** #13, #11 (Deploy preview): not a required check
- **Skills:** skills-lock.json differs (tack-tdd): opened #15 | devtools pins behind: dev-loop, check-prs
- **Settings:** delete_branch_on_merge = false (want true)
```

End with the PRs you opened, if any.
