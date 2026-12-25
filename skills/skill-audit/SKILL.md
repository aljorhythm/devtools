---
name: skill-audit
description: "Read through a folder of shared skills to find what to improve: an instruction a script, a check or a hook could do instead, a command or name that's gone stale, a script with no test, the same rule said twice, a skill grown too long. A script gathers the facts; you read and judge; it reports in one table and changes nothing until the user picks. Use when asked to audit, review or improve the skills, or whether any rule could be made deterministic."
---

# Skill audit

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/skill-audit`](https://github.com/aljorhythm/devtools/tree/master/skills/skill-audit)
> and is installed from there. **Raise any change as a PR to that repo.**

Skills grow a rule at a time, each added after something went wrong. Nobody reads them all together, so
instructions pile up that a script could carry out, and text goes stale. This is that read-through. *(Source: the
user, 2026-12-25: "is there an audit skill that checks if any rules can be deterministic", then "not about every
rule, but rather a read through of our shared skills, to find areas of improvement".)*

It covers the shared skills and their scripts, not every rule in every repo.

## 1. Gather the facts

```bash
node "$SKILL_DIR/scripts/skill-audit.mts" [skills-folder ...]   # default: ./skills
```

Read-only. Per skill it prints its size, its scripts and which have no test, a script it names that isn't there
or has and never names, other skills it names, a link to a skill that isn't there, and every **standing
instruction**: a line of prose that says always, never, must, every time, by hand. Those lines are where to look
first, nothing more: the script decides nothing.

## 2. Read each skill, with these questions

- **Could this be deterministic?** For each standing instruction, and each step a session carries out the same
  way every time:
  - **A script** when it's something to do: several commands always run together, a format always produced.
  - **A check** (a test, a lint rule, a CI step, a conform rule) when it's something a file can show.
  - **A hook** when it must happen, or not happen, at a moment: before a command runs, when a session starts or
    stops.
  - It's worth it when the instruction has been skipped before (its own Source often says so), or when it's
    followed by hand in every session. A rule that needs judgement stays a sentence.
- **Is it stale?** Run the commands as written. A flag, path, script name or output format that changed since
  the text was written misleads every session that reads it.
- **Is it said twice, or two ways?** The same rule in two skills drifts. Keep it in one and point to it.
- **Is it too long to be read?** A rule a hook or script now enforces can shrink to a line. Sources that only
  repeat each other can go; the first one stays.
- **Does a script only advise where it could act,** or act with no test? A script changed without a test is
  the next stale command.
- **What's missing?** What this session, and the ones the user corrected, did by hand more than once and no
  skill covers. That's `capture-learnings`' question too: use what it found.

## 3. Report, then stop

One table, strongest first, and at most ten rows: a longer list doesn't get read.

```markdown
| # | Skill | Finding | Kind | Proposed change |
| --- | --- | --- | --- | --- |
| 1 | ship-changes | "never push with --force alone" is a sentence | hook | block it before the command runs |
| 2 | check-prs | check-prs.sh has no test | test | cover the table's cells |
```

**Kind:** `script`, `check`, `hook`, `stale`, `duplicate`, `shorten`, `test`, `missing`. Each finding names its
line, and says why it's worth doing: what was skipped, or how often it's done by hand.

Ask which numbers to apply. **Change nothing until the user picks.**

## 4. Apply what was picked

One PR per repo at the skill's source, following that repo's rules (`ship-changes`): test first for anything
executable, and the skill's text shortened to say what the script, check or hook now does. A finding the user
puts off becomes a work item in that repo's `todo/`.

## Rules

- **Read-only until the user picks.** The audit never edits a skill, an installed copy or a setting.
- **Evidence for every finding:** the line, and the command you ran or the Source that shows it was skipped.
  "Could be shorter" with nothing to point at isn't a finding.
- **Don't automate judgement.** A hook that blocks a sensible exception costs more than the sentence did.
- **A public repo gets no private details** in its findings, PRs or work items.
