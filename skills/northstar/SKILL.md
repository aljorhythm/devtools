---
name: northstar
description: "Read this repo's northstar.md and work toward it: what the repo is for, the numbers that say it is getting there, and a nested list that leads from the goal down to the work items that come first. Says how to choose work from it in small, lean steps, and how to write or update the file, with an example. Use at the start of a session, when idle with nothing in flight, when choosing what to do next, when asked what this repo is for or what matters most, or when asked to write or change a north star."
---

# North star

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/northstar`](https://github.com/aljorhythm/devtools/tree/master/skills/northstar)
> and is installed from there. **Raise any change as a PR to that repo.** A repo's own `northstar.md` is that
> repo's: change it there.

Every repo has a `northstar.md` at its root. What it says is the repo's own; that it exists, and that every
session reads it, is the same everywhere. *(Source: the user woke to six hours with no updates from sessions
that finished, asked and waited, and asked for a north star in each repo so there is always something to do,
2027-01-02.)*

## 1. Read it

Read `northstar.md` before anything else. Weigh what you're asked against it, and say so when a request pulls
away from it.

## 2. Work toward it

- **With nothing in flight, do what most moves the repo toward it.** A work item, research, using the app as
  its users would and writing up what got in the way, reading what users said, or writing a new work item:
  anything that points there. Say what and why in one line, then do it. Don't ask first.
- **In small steps.** Each is one change a person can review in one sitting, and useful merged by itself.
- **Leanly.** Take the smallest step that could move the number before a larger one that surely would.
- **Measure before building more.** After a step ships, look at the number. If it didn't move, don't build the
  next layer on it.
- **Nothing ahead of need.** No dashboard, queue, vendor or abstraction until something concrete calls for it.
- **What still waits for the user:** anything that spends money, is posted or changed outside the repo, or is
  a product choice. Write it up as a work item with an `owner:` line and go on to something else.

## 3. Keep it true

- **It reads as one nested list, from the goal down to the work items.** Each level answers "how?" for the
  one above it: the goal, then the number that says it is happening, then what stands in the way of that
  number, then the work item that removes it. Anyone can read off why an item is there by reading upward, and
  an item that hangs from nothing doesn't belong.
- **A work item is a link into `todo/`, not a copy.** The detail stays in the item. A few per branch, in the
  order to do them.
- **It keeps itself honest.** A finished item's file is deleted, so its link here breaks and the link check
  fails until the list is updated. Whoever finishes an item updates this file in the same PR: drop the line,
  and promote or write the next.
  - **The link check only sees a finished item.** A PR that makes an "In the way" line untrue without deleting
    a file (what was missing is now live, a number can now be read) changes that line in the same PR.
    *(Source: one app's list still said "nothing is charged" on the day its production began taking payments,
    found by another session's read, 2027-01-02.)*
- **A branch with no work item says so,** in words ("no work item yet: write one first"). That is the next
  thing to do on it.
- **Say whether making money is a goal.** Where it is, paying is a number of its own, after use. Where it
  isn't, say what must never be proposed (a paywall, a limit, an ad).
- **Changing the direction is the owner's.** Propose it as a PR to `northstar.md`; don't work from a direction
  the file doesn't hold.

## Example

A made-up app, to show the shape. Yours says what is true of your repo.

```markdown
# North star: potluck

- **The goal: a group of friends plans a shared meal without a long chat thread.**
  - **Used: groups that planned a meal this week.** Read it with `potluck-usage`.
    - **In the way: a new person can't join without an account.**
      - [Join from a link, no account](todo/join-from-link.md)
    - **In the way: people forget what they said they'd bring.**
      - [A reminder the day before](todo/reminder.md)
      - [The list on one screen](todo/one-screen-list.md)
    - **In the way: we don't know where groups come from.**
      - No work item yet: write one first.
  - **Paid: groups on the paid plan.** Money is a goal here, after use: nobody pays for a meal they didn't plan.
    - **In the way: nothing is charged for.**
      - [Decide what the paid plan holds](todo/paid-plan.md): the owner's.
  - **Not:** accounts created, or features for one person planning alone.
- **How:** in small, lean steps; look at the number after each; nothing ahead of need.
```
