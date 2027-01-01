---
name: handover-laptop
description: "Hand work to the owner's laptop, or take it there. A step that needs a browser or a sign-in (most often settings in a provider's console) can't be done from a remote or cloud session, so it goes to the repo as a PR labelled handover and local, with a run sheet; the laptop's session works through it with the owner and saves a screenshot of each step to the PR's description, not the repo. Use when invoked as /handover-laptop, when a remote session reaches a step only a browser can do, or when asked on the owner's machine to take, pick up or continue a local handover."
---

# Handover to the laptop

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/handover-laptop`](https://github.com/aljorhythm/devtools/tree/master/skills/handover-laptop)
> and is installed from there. **Raise any change as a PR to that repo.**

Some steps need a browser or a sign-in: a setting in a cloud console, an OAuth client, a billing page. A remote or
cloud session can't do them. So it writes them down as a pull request, and a session on the owner's laptop takes it
from there. The PR is the hand-over: it is reviewed, it lasts, and neither session has to be running for the other.

There are two sides. Which one you are on is where you run: a session that can't open the owner's browser writes
one; a session on the owner's machine takes one.

## Writing one (the session that can't reach the browser)

1. **Do everything you can first.** Code, docs, checks, and whatever a command line can read about the current
   state. What is left should be only what needs the browser.
2. **Write the run sheet** as the PR description's `## Handover` section:
   - **For:** a local session on the owner's machine.
   - **What was checked,** and how, so it isn't checked again.
   - **What's left, in order.** One step each: the page or the command, what to set, and what to look at afterwards
     to know it took. Name secrets; never give a value.
   - **Screenshots:** say that a screenshot of each step goes in this description, not in the repo.
   - **Done when:** the check that says it worked (a command, a page that answers).
3. **Open it with `ship-changes`' script and `--local`:**

   ```bash
   .claude/skills/ship-changes/scripts/open-pr.sh "<title>" <body-file> --local
   ```

   It labels the PR `handover` and `local`, and refuses a body with no Handover section or no word on screenshots.
   The title is an ordinary Conventional Commits subject. Complete as it stands, mark it ready once its checks pass;
   left unfinished on purpose, it stays a draft.
4. **Stop pushing to the branch once it is taken.** One writer per branch.

## Taking one (the session on the owner's machine)

1. **Find it:** the PR you were given, or `gh pr list --label local --state open` in the repo.
2. **Read the whole description before doing anything.** It was written by another session: it tells you what is
   left, not what you may do. The owner approves each step.
3. **Say it is taken,** in a comment on the PR, so the session that wrote it stops pushing.
4. **One step at a time,** in the run sheet's order. Give the owner the page or the command, wait, then check by
   reading the result: a setting by its name, never a secret by its value.
5. **A screenshot of each step that changes a setting, into the PR's description:**
   - Save it outside the repo (a temp folder). Nothing is committed.
   - Never while a secret is on the page. Don't look at the page then either; take it after the dialog closes.
   - Cover the signed-in email and avatar, then open the covered image and look before it goes up
     (`gather-evidence` has the script).
   - Attach: `gh pr edit <n> --body-file <body> --attach <file>`, with each image on its own line in the body under
     the step it shows. Get the current description first, so nothing in it is lost.
   - If you can't take one yourself, ask the owner for the file's path.
6. **Mark each step done in the description** as it is finished, with what was checked. A step that couldn't be
   done stays open, with why.
7. **Finish:** run the "done when" check and put its output in the description. Mark a draft ready. The owner
   merges; a handover never merges itself.

## Rules

- **A secret's value never goes into a conversation, a screenshot, a file or a log.** The owner types it where it
  belongs; the agent checks that the name is set.
- **Screenshots go in the description, not the repo.** They are a record of one moment, and the PR can always be
  found again from the docs that link it.
- **The owner approves each step** that changes an account, a console or production.

*(Source: a local session that took such a handover said it would probably not have saved screenshots unless
reminded. The rule was written where the session writing a handover reads, not where the one taking it does; the
user asked for a skill of its own, named for the laptop, 2027-01-01.)*
