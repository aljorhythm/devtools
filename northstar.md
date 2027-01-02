# North star: devtools

First draft, 2027-01-02, for the owner to correct: what this repo is for, and what comes first. Every
session reads it. This file is the repo's own: change it here, by a PR, when the direction changes.

## The goal

- **For whom, and what they get:** the owner, and each session working in the owner's repos: the shared skills,
  hooks and scripts that make a session work well without being told.
- **The number:** the owner's time. Hours a session works usefully with nobody typing, and how few PRs wait on
  the owner.
- **Money is not a goal,** except what it saves: CI minutes and compute.
- **Not:** more skills or more rules. A rule earns its place when a hook or a check enforces it.

## How to work toward it

- **In small steps.** Each is one change a person can review in one sitting, and useful merged by itself.
- **Leanly.** Take the smallest step that could move the number before a larger one that surely would.
- **Measure before building more.** After a step ships, look at the number. If it did not move, do not build
  the next layer on it.
- **Nothing ahead of need.** No dashboard, queue, vendor or abstraction until something concrete calls for it.
- **It need not be a work item.** Research, using the app as its users would and writing up what got in the
  way, or reading what users said all count, when they point here.

## What comes first

In order. An item leaves this list when its file is deleted; whoever finishes one promotes the next.

1. **Something wakes an idle session.** The idle step fires only when the trunk moves. No work item yet: write
   one first.
2. **A session that works unattended stops at a few PRs waiting for the owner.** No work item yet.
3. [Rename capture-learnings to retro](todo/rename-capture-learnings-to-retro.md).
