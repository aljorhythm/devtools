---
status: next
---

# Rename the capture-learnings skill to retro

The user asked for the shorter name, 2026-12-25: "rename capture-learnings as retro". The skill already
answers to "run a retro"; this makes that its name, so `/retro` invokes it.

What changes, in this order so nothing points at a skill that isn't there:

1. **Here:** move `skills/capture-learnings/` to `skills/retro/`; change `name:` and the "Skill home" note in its
   `SKILL.md`; update the mentions in `CLAUDE.md`, `my-skills.sh` and `skills/dev-loop/SKILL.md`.
2. **Each repo that pins it:** its `skills-lock.json` entry, re-installed under the new name with the old
   installed copy removed, and the mention in its agent docs. One PR per repo.
3. **The playbook:** the skill list its conform check expects of every app, its own agent guide, and the
   README's mentions.
4. **Installed copies outside a repo** (a user-level skills folder): remove the old one by hand, or it keeps
   answering to the old name.

**Done when:** no tracked file in any repo that pins the skill names `capture-learnings`, and the playbook's
conform check passes.
