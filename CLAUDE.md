# devtools

Personal dev tools: shell config, setup scripts, per-tool notes and shared agent skills. The repo is **public** — never add secrets, tokens, internal hostnames or anything personal.

## Layout

- `install.sh` / `init.sh` run `01_install_softwares.sh`, `02_install_packages.sh` and `03_set_up_bash_profile.sh`; the last one writes `.zshrc.out` with lines that source `.this_profile.sh` (local, gitignored) and `my_bash_profile.sh`, for the user's `~/.zshrc` to pick up. Shell aliases, functions and env vars go in `my_bash_profile.sh`, under the matching `# Section` header.
- Notes are one Markdown file per tool (`git.md`, `docker.md`, `go.md`, …). Add to the existing file for that tool; create a new `<tool>.md` only for a new tool.
- `skills/` is the source of the shared agent skills.
- `shared/` holds files the apps copy as they are (`doppler.mts`, `post-merge.mts`, `doc-check.mts`, `docs-only.mts`, `heavy.mts`, `todo.mts`, `change-scope.mts` → each app's `scripts/`), with
  their tests (`node --test 'shared/*.test.mts'`, in CI). Change one here, then copy it to every app; the playbook's
  `agent-conform` checks each copy's SHA-256 against this file at the playbook's pinned commit. TypeScript, run directly
  by Node 26, with no dependencies.
- Work items are one file each in `todo/` (format in `todo/README.md`); the PR that finishes one deletes its file.

## Shared skills

`skills/<name>/SKILL.md` — currently `ship-changes`, `gather-evidence`, `capture-learnings`, `github-audit`, `remote-dev`,
`check-prs`, `parallelize`, `dev-loop`, `daily-audit`, `sync-trunk`, `exploratory-farm`, `clean-up`, `skill-audit`, `handover-laptop` and `northstar`.

- Projects install them with `npx skills add aljorhythm/devtools -s <skill>` and pin the version in their `skills-lock.json`.
- `my-skills.sh` installs them for the user globally: it removes all global skills, then runs `npx skills add "https://github.com/aljorhythm/devtools/tree/master/skills/<skill>" -g -y` for each one listed (currently `ship-changes`, `capture-learnings`, `check-prs` and `parallelize`: the ones about how to work in any repo). The remote dev VM runs it for its `dev` user.
- Change a shared skill here, as a PR to this repo — never by editing a project's (or the global) installed copy. Projects pick up the change by updating their pin.

## Conventions

- Branch from latest `master`, one Conventional Commits commit per PR, open a PR to `master`; the repo allows rebase merges only.
- Syntax-check edited shell files (`bash -n` / `zsh -n`) before committing; CI (`Check`) runs the same on every PR.
- The TypeScript scripts (`shared/`, `skills/*/scripts/`) are type-checked and linted, with strict flags and no type assertions: `pnpm install`, then `pnpm typecheck` and `pnpm lint` before committing; CI runs both. The dev dependencies are for checking only: the scripts still run with nothing installed.
