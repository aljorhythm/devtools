---
name: dev-loop
description: "The engineering loop for an app repo: pick a work item from todo/, branch, test first, check, look, ship one commit as a PR, then keep it mergeable until the user merges. Names each step's command by convention (<app>-todo, <app>-check, <app>-e2e, <app>-tdd, <app>-preview) and when to parallelize, check PRs and wait. Use at the start of any change in an app, or when asked how work is done here."
---

# Dev loop

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/dev-loop`](https://github.com/aljorhythm/devtools/tree/master/skills/dev-loop)
> and is installed from there. **Raise any change as a PR to that repo.**

The same loop in every app. Each app names its own commands with its prefix (`tack-check`, …);
`<app>` below stands for it. The app's CLAUDE.md (or AGENTS.md) lists them and anything particular to the app:
where the two differ, the app wins.

## The loop

0. **Sync first**, at the start of every item, with the `sync-trunk` skill, in the session's own checkout:
   `node .claude/skills/sync-trunk/scripts/sync-trunk.mts`. It fast-forwards `main` (or leaves a branch whose PR
   merged for it), installs dependencies and skills only if they changed, and reports what landed: read its
   **Needs action** and updated skills before starting. A checkout left on a merged branch keeps its old lock, so
   new or updated skills never arrive. *(Source: the remote dev VM's tack checkout sat on merged tack #79 without
   `parallelize`, and another app's had no skills installed, 2026-12-11.)*
   Without the skill: `git switch main && git pull --ff-only`, then the app's skills install
   (`npx skills install --frozen-lockfile`; skills 1.11 dropped `-y` on `install`).
   **In a worktree**, `main` is checked out elsewhere and `git switch main` fails: `git fetch origin main`, then
   branch from `origin/main` (`git switch -c <branch> origin/main`); sync-trunk does the same. *(Source: a private
   app's worktree sessions, 2026-12-14.)*
   A SessionStart hook does most of it: `scripts/session-start-hook.sh` fast-forwards a session that has no commits
   of its own and nothing uncommitted (the default branch, or a new session's worktree branch) to `origin`'s default
   branch, and says what changed that needs a step: the app's install, agent docs to re-read.
   On a branch whose PR merged or closed, it says to switch. **It installs the skills itself:** when the installed
   ones aren't those `skills-lock.json` pins, in this checkout and in the main checkout of a linked worktree, it
   runs the install and remembers the lock it installed (its SHA-256, in the git dir), so a current checkout costs
   one hash. It also names a pinned skill that has a different copy in the user's own skills folder, since
   `/<name>` can load that old one. Otherwise it passes silently. *(Source: asked "are installed skills in sync",
   two sessions each found stale copies in a worktree, a checkout nobody had pulled and the user's own folder, and
   waited to be told to refresh them; the user: "can we make it auto", 2026-12-25.)* *(Source: the hook only
   covered the default branch and merged PRs, so a new Remote Control session's worktree branch, taken from the
   served checkout, was never synced; devtools #54, 2026-12-20.)* Each
   repo wires it in its committed `.claude/settings.json`. A new session's worktree has no `.claude/skills/` (it's
   git-ignored, and Remote Control's worktrees don't copy it), so each hook command falls back to the main
   checkout's installed copy. *(Source: a private app's session worktree on the remote dev VM had no skills, so none of these
   hooks ran there; devtools #54, 2026-12-20.)*

   ```json
   { "hooks": { "SessionStart": [{ "hooks": [{ "type": "command", "timeout": 30,
     "command": "f=\"$CLAUDE_PROJECT_DIR/.claude/skills/dev-loop/scripts/session-start-hook.sh\"; [ -f \"$f\" ] || f=\"$(dirname \"$(git -C \"$CLAUDE_PROJECT_DIR\" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)\")/.claude/skills/dev-loop/scripts/session-start-hook.sh\"; [ -f \"$f\" ] && bash \"$f\" || true" }] }] } }
   ```
1. **Pick** an item from `<app>-todo`'s **now** list, or the one the user names. Work items are one file each in
   `todo/` (`status: now | next | later`). Add new findings as new files as you go; the PR that finishes an item
   deletes its file.
   **What waits on the owner is a line in the item, not a list kept by hand.** An item that holds a step only the
   owner can take (a console click, a secret, approving wording, paying) or a decision that's theirs says the ask
   in its front matter, on one line: `owner: Choose the domain`. `<app>-todo owner` lists every such line, most
   urgent first, as links (the repo's copy of devtools' `shared/todo.mts`). Add the line when you find the step,
   and take it out when it's done. *(Source: one app kept a hand-written "waiting on the owner" item; writing the
   same for three more took three readers of about 95 items, each judging what counted; the user: "rethink if
   these can be more deterministic and shared", 2026-12-27.)*
   Before starting, look at the open PRs, drafts included (`gh pr list --state open`): if one already covers the
   item, say so and pick another, or ask its session. *(Source: a session built a change another session's draft
   PR already covered, 2026-12-24.)*
2. **Branch** from the latest `main`: `feat/…`, `fix/…`, `test/…`, `dev/…` (tooling and docs), unless the app
   says otherwise. **One PR per concern:** a bug found along the way gets its own branch. **One behaviour per PR,**
   split before it is opened and not after a review: `open-pr.sh` says so when a PR is over 400 changed lines,
   tests and lock files aside, and still opens it.
3. **Test first** with the app's TDD skill (`<app>-tdd`): load it before any code change. One failing test at the
   right level, seen failing for the right reason, then the smallest change that passes; not tests in a batch, and
   not a test written after. The session-start hook says this and the line above to every session. *(Source: a
   session opened one PR of about 2,200 added lines across 30 files, with its tests written in three batches and
   one passing before its code existed; the user had to ask for a split and whether the TDD skill was used,
   2027-01-02.)*
4. **Check:** `<app>-check` (typecheck, lint, unit tests, as the app defines it). When a page or endpoint changed,
   run only the browser specs it touches (`<app>-e2e <spec>`, where the command takes one) and leave the full
   suite to the PR's CI. Format with the app's own pinned formatter, never the latest. Quote the results.
   *(Source: a full suite took over 20 minutes on the remote dev VM and about 2 in CI, where every PR runs it
   anyway; pipeline-time audit, 2026-12-13.)*

   **A hook keeps the formatter pinned:** `scripts/formatter-hook.mts` refuses `prettier`, `eslint`, `oxlint`,
   `dprint` or `biome` run as `@latest`, through `pnpm dlx`, `bunx` or `yarn dlx` with no version, or through
   `npx` when it isn't installed in the folder (each downloads the newest release), and says to use the pinned
   one. *(Source: a read of the shared skills found "never the latest" had nothing behind it, 2026-12-26.)* Each
   repo wires it in its committed `.claude/settings.json`:

   ```json
   {
     "hooks": {
       "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "timeout": 10,
         "command": "f=\"$CLAUDE_PROJECT_DIR/.claude/skills/dev-loop/scripts/formatter-hook.mts\"; [ -f \"$f\" ] || f=\"$(dirname \"$(git -C \"$CLAUDE_PROJECT_DIR\" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)\")/.claude/skills/dev-loop/scripts/formatter-hook.mts\"; [ -f \"$f\" ] && node \"$f\" || true" }] }]
     }
   }
   ```
5. **Look** with the app's preview skill (`<app>-preview`) when anything visible changed, and report anything odd,
   related or not. UI PRs carry desktop and phone screenshots (`gather-evidence`).
   A state the fixtures can't reach (an error, an empty or loading state) is no exception: force it with
   `page.route()` and say in the PR what you forced. *(Source: a private app's PR, an error screen shipped first
   without screenshots, 2026-12-14.)*
6. **Ship** with `ship-changes`: one commit, push, open the PR assigned to the user. **The user merges:** never
   push to `main`, never merge a PR, never start a prod deploy.
   **Commands, not prose:** hand-offs, PR bodies, docs, work items and error messages give the exact runnable
   command, the app's `<app>-*` one where it exists (`<app>-secret-set prod GOOGLE_CLIENT_SECRET`), not prose
   naming the project, config and key. A step done by hand more than once becomes an `<app>-*` command first.
   *(Source: a private app's PR, "instead of saying which project, what key, just use a command example or command
   script", 2026-12-20.)*
   **A draft until it's ready to review:** open the PR as a draft (`gh pr create --draft`) whenever something is
   still to come: the pipeline deploying its preview, screenshots to collect from it, a check to pass, another PR
   it depends on. Mark it ready (`gh pr ready <n>`) only when the user could review and merge it as it stands:
   checks green, evidence in the body. A PR that's complete when opened (docs, a work item) opens ready. Draft or
   not, it's still listened to and finished: a draft is a PR on its way, never one parked. *(Source: the user,
   2026-12-24: "when we are waiting for pipeline to deploy, waiting to collect screenshot and not ready to review,
   the MR should be in a draft status".)*
7. **Listen, don't stop.** Opening the PR isn't the end of the item. Right after, listen to its events in the
   background, then read the PR once (events from before the listener started are missed):

   ```bash
   node .claude/skills/dev-loop/scripts/pr-listen.mts <pr-url>
   ```

   It exits after one event: read the PR, act, and listen again. It doesn't exit for "marked ready for review":
   there's nothing to act on, so it says so and keeps listening. *(Source: every `gh pr ready` woke the session
   that ran it, to start the same listener again, 2026-12-26.)* It runs `gh event listen` with one fixed set of
   events (merged or closed, checks done, a conflict, a review), so a PR's listens share one subscription, and
   once the PR has merged or closed it deletes that PR's subscriptions. Each subscription outlives the command by
   24 hours and the account has a limit. *(Source: sessions listening after every PR hit "HTTP 422: Subscription
   limit exceeded" with 97 subscriptions, 93 of them for merged or closed PRs, 2026-12-20.)*

   An event comes for each check suite, not once when the last one ends. To wait for more than the next event:

   ```bash
   node .claude/skills/dev-loop/scripts/pr-listen.mts <pr-url> --until checks   # every check has finished
   node .claude/skills/dev-loop/scripts/pr-listen.mts <pr-url> --until merged   # merged or closed, or it needs you
   ```

   `--until checks` ends with "checks passed" or "checks failed: <names>": mark the PR ready, or fix it. It exits 0
   only for "checks passed" (3 otherwise), so a draft is marked ready in one line, and only when it should be:

   ```bash
   node .claude/skills/dev-loop/scripts/pr-listen.mts <pr-url> --until checks && gh pr ready <pr-url>
   ```

   *(Source: a session's own line ran `gh pr ready` when the listener returned, and marked five PRs ready whose
   checks had finished, failed; every listener after that carried a hand-written test for "passed", 2026-12-30.)*
   `--until merged` also stops for a failed check, a conflict or a review asking for changes. Don't write a
   shell loop round the listener. *(Source: a session wrote that loop three times in a day, 2026-12-26.)*
   Started on a PR that has already merged or closed, it says so and exits at once. *(Source: a listener started
   after its PR merged waited out its two hours, 2026-12-26.)*
   - **Merged:** sync (step 0), clean up what the item left behind (`clean-up`: its worktree and branch, its
     listener, a server still running, temp folders), say so, and pick the next item.
     Use `clean-up`'s report rather than deleting by hand: the repo has usually deleted the merged branch
     already. To see the merge's deploy finish, watch its run, with no `sleep`:
     `gh run watch <id> --exit-status` in the background (the id from
     `gh run list --branch <trunk> --limit 1 --json databaseId --jq '.[0].databaseId'`), then check the
     deployed commit once. The hook says so after a `sleep` followed by a look at workflow runs. *(Source: a
     session, after a merge, deleted the branch's remote by hand (already gone), then ran "sleep 240, then
     list main's runs and read the deployed commit", 2026-12-25.)*
   - **Checks failed, a conflict, a review:** fix it as below, push, listen again.
   - **Closed without merging:** say so and stop.

   *(Source: sessions opened a PR and sat waiting until the user came back to tell them it had merged,
   2026-12-13.)*

   **Hooks make it happen every time,** since an instruction alone was skipped (no listeners were running on the
   remote dev VM with PRs open, 2026-12-13). `scripts/pr-listen-hook.sh`: after `gh pr create` it says to start the
   listener; after a `sleep` followed by a look at a PR or its checks, it says to listen instead; when the session
   tries to stop with an open PR on one of its branches and no listener, it blocks the stop and gives the commands.
   *(Source: a session ran "sleep 110, then read the branch's check runs" in a loop; the user: "if we listen to
   the PR's events there's no need", 2026-12-24.)* It says the same after a look at a PR's checks, with no
   sleep, while a listener for that repo is running: the read right after starting a listener or right after it
   exits is the only one needed. And after `gh pr checks --watch`, which holds the session on one PR. *(Source: a session with a listener running ran its local check, then read the
   commit's check runs in the same command; the user: "I thought we already settled with only subscribing to
   GitHub events", 2026-12-25.)* Each repo wires it in its committed `.claude/settings.json`:

   ```json
   {
     "hooks": {
       "PostToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "timeout": 10,
         "command": "f=\"$CLAUDE_PROJECT_DIR/.claude/skills/dev-loop/scripts/pr-listen-hook.sh\"; [ -f \"$f\" ] || f=\"$(dirname \"$(git -C \"$CLAUDE_PROJECT_DIR\" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)\")/.claude/skills/dev-loop/scripts/pr-listen-hook.sh\"; [ -f \"$f\" ] && bash \"$f\" opened || true" }] }],
       "Stop": [{ "hooks": [{ "type": "command", "timeout": 20,
         "command": "f=\"$CLAUDE_PROJECT_DIR/.claude/skills/dev-loop/scripts/pr-listen-hook.sh\"; [ -f \"$f\" ] || f=\"$(dirname \"$(git -C \"$CLAUDE_PROJECT_DIR\" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)\")/.claude/skills/dev-loop/scripts/pr-listen-hook.sh\"; [ -f \"$f\" ] && bash \"$f\" stop || true" }] }]
     }
   }
   ```
8. **Keep it mergeable** until it's merged or closed:
   - **CI** on the PR is the result that counts: wait for it on *this* commit and fix failures before handing
     over.
   - **Re-run a failed job once,** and only when its log says the cause is outside the PR (a host's error, a
     network timeout). When it fails again, above all at a different step, stop re-running: what the first run
     left behind (a half-made environment, a stale cache) is now the cause, so read that, and say what you
     found. *(Source: a private app's preview deploy, re-run twice in 15 minutes; the first failure had left an
     environment that every later run reused, 2026-12-26.)*
   - **Behind `main` is fine:** don't rebase just to catch up.
   - **A conflict needs a rebase** by hand, understanding both sides, then `--force-with-lease`.
   - **Before editing the branch again** (a fix, review feedback, a new change), pull the latest `main` into it
     and read the skill and doc changes that landed (`ship-changes`' `pull-base.sh`).
   - **One writer per branch:** don't push to or rebase another session's branch.
   - **A new gate in the deploy pipeline** is checked against production as it is today, not only against the
     state the change wants. Read what production holds now (variable names only) and say in the PR what the gate
     does on the first deploy after merge. *(Source: a private app's deploy gate, 2026-12-24.)*
   - **Force-pushed a branch other PRs are stacked on?** Rebase them onto it straight away: until then GitHub
     shows the whole stack as their changes. *(Source: a private app's stacked PRs; a reviewer was confused by a
     PR's diff listing files from the PR beneath it, 2026-12-20.)*
   - **The PR beneath merged?** Rebase onto the remote's main: `git fetch origin && git rebase origin/main`. After a
     rebase merge, main has the same patch, so git drops the carried commit itself. After a squash merge, name
     the old base instead: `git rebase --onto origin/main origin/<base branch>`, while that remote-tracking ref
     is still there (a `fetch --prune` removes it once the branch is deleted). Fetch again just before pushing:
     main may have moved meanwhile, and GitHub then shows a conflict and runs no checks. *(Source: a private
     app's stacked PR, rebased after the PR beneath merged; main gained another merge before the push,
     2026-12-23. Both commands tried in a throwaway repo.)*

## When idle

A session with nothing in flight doesn't wait to be told that trunk moved. The Stop hook (`pr-listen-hook.sh stop`,
wired above) does the asking: when the session is about to stop with a listener on each of its PRs, and trunk has
moved since it last looked, it blocks the stop once and says to:

1. **Sync** (step 0).
2. **See to its own PRs:** rebase one that conflicts, or that's behind where the repo requires up to date. Its own
   branches only.
3. **Work toward the repo's north star** when nothing of its own is in flight: read `northstar.md` when the
   repo has one, list the work items, and do what most moves the repo toward it. That may be a work item, and
   it may as well be research, using the app as its users would and writing up what got in the way, reading
   what users said, or writing a new work item: anything that points there. It says what and why in one line,
   and doesn't ask first: the user still merges what comes of it. *(Source: the user woke to six hours with no
   updates; the step had said "Don't start it unasked", so every session finished, asked and waited. And of
   the first fix, which said to start the next item: "not necessary start on the next item, it might be a
   todo, or research, anything that points to northstar", 2027-01-02.)*
   **A work item it takes** is one that is `next` and has no `owner:` line.
   **What still waits for the user:** anything that spends money, is posted or changed outside the repo, or is
   a product choice. The session writes it up as a work item with an `owner:` line and goes on to something
   else.
   **List them each time:** run `<app>-todo` (or read the statuses in `todo/`) before saying which is next, or
   that none is left. Never from memory: items are added and change status between turns. *(Source: a session
   told the user no `next` item was left when two were, going by what it remembered, 2027-01-02.)*

It says nothing the first time, when trunk hasn't moved, or when the checkout already has trunk's tip; what it
last saw is kept in the worktree's git dir (`idle.trunk`). It runs when a turn ends, so a session nobody has
spoken to since trunk moved hears it at the end of its next turn, not before. *(Source: the user asked for
sessions to "sync and check and rebase if needed when idle, also recommend todo", 2026-12-27.)*

## What the user never types

The user shouldn't have to type `sync-trunk` or `check-prs`, or tell a session how to end a turn. The hooks do it,
because they reach every session and this skill only the ones that load it:

- **At the start of a session,** `session-start-hook.sh` syncs trunk and the skills, then tells the session the
  routine in a few lines: trunk is synced for it, each PR gets a listener, each message brings its PRs' state,
  and how a turn ends. After a long conversation is summarised it is told again.
  - **A repo with a `northstar.md` at its root has that named first:** what the repo is for and what comes
    first, read by every session and not only an idle one, so what the user asks for is weighed against it
    too, and worked toward in small, lean steps. What the file says is the repo's own. *(Source: the user woke
    to six hours with no updates and asked for a north star in each repo that every session is aware of,
    2027-01-02.)*
- **With each message from the user,** `pr-listen-hook.sh prompt` hands the session its open PRs (those on a branch
  checked out in this repo) as `check-prs` reads them at that moment. The closing table is then fresh without
  anyone asking. It says nothing with no open PR, or when `check-prs` fails or takes too long.
- **When a turn ends,** `pr-listen-hook.sh stop` sees to the listeners and the idle step, above.

*(Source: the user typed check-prs and sync-trunk many times a day, and other sessions ended their turns
differently: "it's not standardised across other sessions", "i should need as little typing", "or is it also
that dev-loop is not run in the sessions", 2027-01-02.)* Each repo wires the message hook in its committed
`.claude/settings.json`, beside the two above:

```json
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "timeout": 30,
      "command": "f=\"$CLAUDE_PROJECT_DIR/.claude/skills/dev-loop/scripts/pr-listen-hook.sh\"; [ -f \"$f\" ] || f=\"$(dirname \"$(git -C \"$CLAUDE_PROJECT_DIR\" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)\")/.claude/skills/dev-loop/scripts/pr-listen-hook.sh\"; [ -f \"$f\" ] && bash \"$f\" prompt || true" }] }]
  }
}
```

## Ending a turn

End every turn the same way: one table, then at most two lines. The details are in the PR; the user reads this
on a phone, between other sessions. The table is `check-prs`'s, so every session's report looks the same: it
arrives with each message (above); run it yourself on a PR you changed this turn, and show its output. *(Source: the user, 2026-12-25: "every session has too much prose like
this at the end of a turn ... can we make it concise and standardise ... maybe a table is good", with the
columns "PR", "description", "rebased", "conflict", "CI passed".)*

```markdown
| PR | Description | Rebased | Conflicts | CI | Next |
| --- | --- | --- | --- | --- | --- |
| [app #12](https://github.com/owner/app/pull/12 ) | fix: pause the server through pm2 | yes | none | passed | merge |
| [app #13](https://github.com/owner/app/pull/13 ) | fix: the deploy's secrets [draft] | yes | none | running | mark ready |
| [app #9](https://github.com/owner/app/pull/9 ) | docs: the work item | - | - | - | merged |

**Needs you:** merge #12.
**Question:** delete the three old branches? I'd delete them.
```

- **A space after each link's URL,** as `check-prs` prints it: where the raw text is shown, the clickable URL then
  ends at the space, not at the bracket.
- **One row per PR that changed this turn or still needs someone.** A PR that merged or closed this turn gets a
  row with `-` in the middle columns and `merged` or `closed` under Next. Leave out a PR that merged in an
  earlier turn, and anything said before.
- **Every PR you name is a link, everywhere:** `[app #12](https://github.com/owner/app/pull/12 )`, in the table, in
  **Needs you** and in a sentence, never a bare `#12`. The user acts by pressing it. The listener prints the link
  when it exits; copy it.
- **A turn a listener woke ends the same way:** the table, with the PR that changed and what's next. "Ready to
  merge" in a sentence with no link is not something the user can act on. *(Source: a session woken by its
  listener wrote "PR #100's checks passed too, so it's ready to merge", with no link and no table; the user: "not
  actionable", 2026-12-27.)*
- **Needs you:** every action that's the user's, in one line; leave the line out when there's none.
- **Question:** at most one, in one line, with your recommendation. Leave it out when there's none.
  - **Ask it so that a plain "yes" means your recommendation.** Never an either/or ("this, or that?"), and never a
    "shall I…?" that you then recommend against: say what you'd do, and ask whether to. *(Source: a session asked
    "part of this item, or a separate decision?" and got "yes", and asked "shall I…? I recommend no" and got "yes";
    it had to guess both times, 2027-01-02.)*
- **No PRs this turn?** One or two sentences with the answer, and nothing else.
- **Nothing more:** no recap, no reasons the PR body already gives, no list of what you'll do next beyond the
  Next column. A failure that needs the user gets one sentence under the table with its cause.

## Along the way

- **Several independent parts** (many repos, files or lookups)? Run them at the same time: `parallelize`.
- **Where do my PRs stand** (checks, behind, conflicts, what's next)? `check-prs`.
- **Waiting for a PR** to be merged, closed or reviewed, or for its checks: `pr-listen.mts <pr-url>` (step 7), not
  a polling loop and not `sleep` then a look.
  Before amending, check it's still open.
- **Learned something worth keeping** (a mistake and its fix, a correction)? `capture-learnings`.
- **Finished an item, or ending the session?** `clean-up`: it reports what's left over (worktrees, branches,
  listeners for PRs that merged or closed, servers, temp folders) and removes only what's provably finished.
- **Secrets** live in Doppler: never print, log, commit or store a value; check presence by name.
