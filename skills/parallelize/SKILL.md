---
name: parallelize
description: "Before a multi-part task, list its parts, mark which are independent (different repos or files, no shared state, no need for another part's output), run those at the same time (parallel tool calls, background subagents, separate worktrees) and keep the dependent ones in order, then integrate and verify at the end. Use when invoked as /parallelize, or on your own whenever a task has several parts: many repos, many files, many lookups."
---

# Parallelize

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/parallelize`](https://github.com/aljorhythm/devtools/tree/master/skills/parallelize)
> and is installed from there. **Raise any change as a PR to that repo.**

Don't do independent work one part after another. Find it, run it at the same time, and keep the rest in order.

## 1. List the parts

Write the task down as parts, one line each: what it changes or finds, and where (repo, files).

## 2. Mark dependencies

A part is **independent** if it:
- touches different repos or files from every other part,
- shares no state (no common branch, working tree, lock file or running service), and
- needs no other part's output.

Everything else is dependent. Put the dependent parts in order.

## 3. Run the independent parts at the same time

- **Quick lookups** (reads, searches, status checks): several tool calls in **one message**.
- **Long parts** (a change plus its PR in one repo): one **background subagent** per repo or part. Brief each
  like a peer, since the brief is all it knows: the goal, the constraints, what's already ruled out, the files
  to read, how to verify, and what to report.
- **Parts in the same repo:** a separate `git worktree` and branch for each.

## 4. Avoid collisions

- Parts that would edit the **same shared file** (an index list, a skills list in `CLAUDE.md`, a lock file) are
  **not** independent. Give that edit to one part, or do it in the final integration step.
- **One writer per branch.** Never let two agents commit to the same branch or worktree.
- **Memory is shared too.** Two full test suites at once (yours and an agent's) can exhaust a small machine. Run one
  full suite at a time; agents run single test files with few workers.
  *(Source: a remote dev VM restarted twice while two full suites ran together, 2026-12-20.)*
- **Parts that should produce the same file** (a script every repo gets): have one part write it and the others
  copy it verbatim, or write it yourself first and hand it out. Separate briefs give separate versions.
  *(Source: three repos' `doc-check.sh`, written by three agents, differed until two copied the third, 2026-12-08.)*

## 5. Integrate at the end

- **Wait for results without polling or watching:** task notifications for subagents; for a PR, its events,
  with dev-loop's listener in the background (`node .claude/skills/dev-loop/scripts/pr-listen.mts <pr-url>`),
  not `gh pr checks --watch`, which holds the session on one PR. *(Source: a session sat on
  `gh pr checks <n> --watch --interval 20`; the user: "why are we still watching PR synchronously", 2026-12-25.)*
- **Verify each claim against the source.** A subagent's report is model output: open the PR, read the diff, check
  the CI run before relying on it.
- Then do the dependent steps, in order.

## 6. Don't over-parallelize

- A handful of tool calls you could just run doesn't need an agent; run them yourself.
- Every agent costs tokens and a lossy hand-off. Keep the number small: one per repo or real part, not one per file.
- If you can't write a clear brief for a part, you don't understand it well enough to hand it off.

## Example

Moving five repos to a new work-item layout (one file per item in `todo/`):

1. **Parts:** five repo migrations, then the parent repo's update: move its submodule pointers to the new commits
   and update its docs, including a shared index file that lists every repo's work items.
2. **Dependencies:** the five migrations are independent (different repos, no shared state). The parent repo's
   update needs their merged commits, so it waits.
3. **Run:** one background agent per repo, each opening its own PR. Nothing else touches those repos meanwhile.
4. **Collisions:** each agent was told not to touch the shared index file; five PRs editing it would conflict.
   It was edited once, in the final step.
5. **Integrate:** after all five notifications, check each PR and its CI, then move the pointers, update the docs
   and the index in one PR.
