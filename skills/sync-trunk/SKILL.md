---
name: sync-trunk
description: "Bring this app repo's checkout up to date with its trunk, from the session working in it, and report what landed since its common ancestor with it: commits, dependency and skill changes, migrations, new env var names, CI and agent-doc changes, and overlap with your branch. Installs only what changed. Never stashes, discards or rebases, and touches no other repo. Use at the start of work in an app, or when asked to sync with trunk/main, update the checkout, or see what changed upstream."
compatibility: "Requires git and Node 26. Uses gh (merged-PR check), mise and npx when present."
---

# Sync trunk: catch up, and see what changed

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/sync-trunk`](https://github.com/aljorhythm/devtools/tree/master/skills/sync-trunk)
> and is installed from there. **Raise any change as a PR to that repo**, not to a project that merely uses
> the skill.

Each app pins this skill, and the session working in an app runs it on that app's own checkout, nothing else.
*(Source: the user, 2026-12-20: "meant to be a skill from each app repo session to sync their trunks", after a
first version also synced every checkout on a server from a controller.)*

A checkout left behind keeps its old dependencies and its old skills, so new practices never arrive. *(Source:
the remote dev VM's tack checkout sat on merged tack #79 without `parallelize`, and another app's had no skills
installed, 2026-12-11.)* Pulling isn't enough on its own either: what matters is what the new commits change
for the work ahead.

## Run it

From the app's checkout (or the session's worktree of it):

```bash
node .claude/skills/sync-trunk/scripts/sync-trunk.mts                  # sync, report, install what changed
node .claude/skills/sync-trunk/scripts/sync-trunk.mts --no-install     # sync and report only
node .claude/skills/sync-trunk/scripts/sync-trunk.mts --trunk <branch> # when the trunk isn't the remote's default
```

Show the script's output as it is, **as Markdown, not in a code block**. Then add a short **What this means**
section, the only part that's yours (below).

## What it does (the script, deterministic)

After `git fetch`:

1. **Finds the trunk:** `--trunk`, else what the remote says its default branch is (`git ls-remote --symref`; a
   local `origin/HEAD` can be stale), else `main` or `master`.
2. **Moves the checkout only when it's safe:**
   - On the trunk: fast-forward only. Local commits not on origin are reported, not touched.
   - On a branch whose PR merged or closed (`gh`): switch to the trunk. In a worktree, where the trunk is
     checked out elsewhere, move to `origin/<trunk>` detached, to branch from there.
   - On a branch with an open PR or none: not moved. Behind trunk is fine; see **Overlap**.
   - Uncommitted changes to tracked files: skipped. It never stashes, resets or discards.
3. **Reports what landed** between the common ancestor (`git merge-base`) and the trunk's tip, even when it
   didn't move:
   - **Commits:** counted by Conventional Commits type, newest first; identical subjects (automated pointer
     bumps) collapse into one line with a count.
   - **Submodules moved**, from which commit to which.
   - **Dependencies:** which manifests and lockfiles changed; packages added, removed and changed from every
     `package.json`, with major bumps marked; runtime changes from `mise.toml` and friends.
   - **Skills:** from the two `skills-lock.json` versions: added, removed, updated (content changed), and
     pin moved only (same content); plus the repo's own skills whose files changed.
   - **Needs action:** files in fixed buckets: migrations, secrets and env (with the *names* of new
     variables, never values), CI and deploy config, agent docs and workflow (`CLAUDE.md`, `AGENTS.md`,
     `development.md`, `commands.sh`, `.claude/settings.json`).
   - **Overlap with your branch:** files both your branch and the trunk changed. If any, run `ship-changes'`
     `pull-base.sh` before editing the branch again.
4. **Installs only what changed**, once the checkout moved: the app's `<app>-install` from `commands.sh` (else
   the lockfile's package manager) if dependencies changed; `npx skills install --frozen-lockfile` if the
   skills lock changed; submodules if there are any. Then it restores tracked files installs rewrite
   (`skills-lock.json`, `pnpm-workspace.yaml`), so the checkout stays clean.
5. **Keeps the installed skills the pinned ones, even when nothing landed.** `.claude/skills/` is git-ignored, so
   a new worktree, or a pull made without this script, leaves old copies. The script remembers the lock it last
   installed (its SHA-256, in the git dir, the same file dev-loop's session-start hook uses) and installs again
   when the lock isn't that one. It also reports **Old copies outside the repo:** a pinned skill with a different
   copy in the user's own skills folder, which `/<name>` can load instead. Those are the user's to remove; the
   line gives the command. *(Source: two sessions, asked whether their installed skills were in sync, found stale
   copies and waited for a go-ahead; the user: "can we make it auto" and "should we add something in sync-trunk",
   2026-12-25.)*

The heading says what happened: **synced**, **already current**, **not moved** (why), **skipped**
(uncommitted changes), or **failed** (why). The exit code is 1 if it failed.

## What this means (yours, judgement)

After the report, a few lines, only what matters for the work at hand:

- **Relevant to what you're doing:** a new rule in an updated skill or agent doc that changes how to work
  (read the diff: `git diff <old> <new> -- <file>`), a CI change that explains a failing PR, a new command.
- **What landed**, in a line or two of plain words, not the commit list again.
- **Real conflict risk:** overlapping files may be touched in unrelated places; say whether they clash.
- **Follow-ups the buckets don't capture:** a migration that needs a backfill, a breaking change in a major
  bump, a new secret to set in Doppler (the user sets values).

Nothing relevant? Say so in one line.

## Rules

- **This repo only.** It syncs the checkout it's run in. Other apps sync themselves, in their own sessions.
- **Never** stash, reset, discard, rebase or push. A dirty or diverged checkout is reported for its owner.
- **Secrets:** report variable names only; never print a value.
