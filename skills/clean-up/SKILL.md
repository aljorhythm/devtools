---
name: clean-up
description: "Find what's left over after work, in a git repo and on the machine, and remove only what's provably finished: worktrees and branches whose commits are all in the default branch, remote branches with nothing unmerged and no open pull request, listeners for pull requests that merged or closed, processes whose folder is gone, stale temp folders. Reports first in one fixed format, deletes after, and leaves alone anything in use or not its own. Use when asked to clean up, tidy, free space, remove stale branches or worktrees, or at the end of a session."
---

# Clean up

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/clean-up`](https://github.com/aljorhythm/devtools/tree/master/skills/clean-up)
> and is installed from there. **Raise any change as a PR to that repo.**

Work leaves things behind: a worktree per change, a branch per pull request, a listener per PR, temp folders from
tests, a server someone forgot. Cleaning up by memory misses some and risks others. So look first, with one command
that changes nothing, then remove what it shows is finished.

## 1. Report

```bash
"$SKILL_DIR/scripts/clean-up.sh"                      # this repo, and this machine
"$SKILL_DIR/scripts/clean-up.sh" <repo-dir> [...]     # these repos
CLEAN_UP_REMOTE=0 "$SKILL_DIR/scripts/clean-up.sh"    # skip remote branches (that part fetches each one)
```

Read-only. It needs `git`; with `gh` it also knows pull request states. It works on Linux and macOS. Every line is
one of:

- **done:** provably finished, with the command that removes it.
- **keep:** not provably finished, with the reason.

What it calls done:

- **A worktree:** clean, nothing running inside it, and every commit of its branch already in the default branch
  (compared by patch, so a rebase-merge counts) or its pull request merged.
- **A local or remote branch:** the same test; a remote branch also has no open pull request.
- **A pull request listener** (`gh event listen`) whose pull request has merged or closed.
- **A process whose working folder was deleted.**

What it never calls done, only lists:

- **A server listening on a port,** with its folder and how long it's been up.
- **A process manager** (pm2): one that runs nothing may hold paused servers, which is a way of working (start a
  server, check or collect evidence, pause it to free the port and CPU, resume later), not a leftover.
- **Temp folders** untouched for a day or more, grouped by name.

## 2. Decide

- **Yours and done:** remove it. "Yours" is what this session made: its worktrees, branches, listeners and servers.
- **Someone else's and done** (another session's worktree, a branch you didn't push): list it and ask once. A folder
  being clean doesn't say its owner has finished with it.
- **Keep lines:** leave them, and say why in the report. A branch with unmerged commits and a closed pull request is
  the user's call: it may be abandoned, or parked.
- **Servers, process managers and temp folders:** ask, unless they're this session's own. Say how long each has been
  idle; that's what the user decides on.
- **Never** remove something in use, force-delete a branch with unmerged commits, or stop a process to make a
  worktree removable.

## 3. Remove, then report

Run the commands from the done lines you decided on. Then say, in this order: what was removed (counts, and the
space freed if it matters), what was kept and why, and what's waiting on the user.

## Rules

- **Report before deleting,** every time: the state changes between sessions.
- **Provably finished means a check, not a guess:** the commits are in the default branch, the pull request is
  merged, the folder is gone. "Looks old" is a reason to ask, not to delete.
- **One removal per thing:** a worktree with `git worktree remove` (never `rm -rf`, which leaves git's record
  behind), a branch with `git branch -D` or `git push origin --delete`, a process with `kill` (not `kill -9` first).
  - **A repo with submodules needs `git worktree remove --force`:** without it git answers "working trees
    containing submodules cannot be moved or removed". The report prints `--force` for such a worktree, and only
    once it has found it clean. *(Source: the printed command failed on a merged, clean worktree of a repo with
    submodules, 2027-01-02.)*
- **Delete only what's still there.** Most repos delete a pull request's branch when it merges, so a
  `git push origin --delete` after a merge fails with "remote ref does not exist". Take the commands from the
  report, which lists only what exists; by hand, look first:
  `git ls-remote --exit-code --heads origin <branch> >/dev/null && git push origin --delete <branch>`.
  *(Source: a session deleted a merged branch's remote by hand and got "failed to push some refs"; the user:
  "don't delete if already missing", 2026-12-25.)*
- **A cache isn't rubbish:** a tool's cache folder in the temp directory makes the next run faster. Leave it unless
  space is the problem.

*(Source: a shared server's session ended with 69 merged branches on the remote, 110 stale temp entries and an idle
process manager; the first version of the script called another session's clean worktree done, and a process
manager holding a paused server a leftover, 2026-12-24.)*
