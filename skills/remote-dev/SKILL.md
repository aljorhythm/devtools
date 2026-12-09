---
name: remote-dev
description: "Create, rebuild, add apps to and health-check a remote dev VM on Google Cloud that serves each app as a Claude Code Remote Control session, so you can code from the Claude phone app. Use when asked to set up, rebuild, recreate or check the remote dev VM, add an app to it, or work out why a Remote Control session is down."
compatibility: "Requires gcloud (logged in, a project with billing), Doppler (logged in, with project remote-dev, config dev, holding TAILSCALE_AUTHKEY and GH_TOKEN) and a Claude account with Remote Control."
---

# Remote dev VM

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/remote-dev`](https://github.com/aljorhythm/devtools/tree/master/skills/remote-dev)
> and is installed from there. **Raise any change as a PR to that repo**, not to an installed copy.

One small Ubuntu VM. Each app is cloned into `~/work/<app>` and served by a `claude-rc@<app>` systemd
service running `claude remote-control`, so it shows up as its own entry in the Claude app. Sessions run on
the VM; the phone is the remote. Each session gets its own git worktree.

## Sources of truth

- **GitHub:** these scripts, and your apps list in a private repo (`APPS=<path>`, format in
  [apps.example.txt](apps.example.txt)).
- **Doppler** project `remote-dev`, config `dev`: `TAILSCALE_AUTHKEY` (reusable) and `GH_TOKEN`.
- The VM is disposable: nothing on it is the only copy. Work always goes to a pushed branch.

## Commands

Run from a machine with `gcloud` and Doppler logged in (a laptop, or Google Cloud Shell):

1. `PROJECT=<id> APPS=<apps.txt> scripts/rebuild.sh`: creates the VM if missing, bootstraps it and
   connects it. Safe to rerun.
2. Log in to Claude on the VM (the one manual step, a browser approval):
   `gcloud compute ssh dev --project <id> --zone <zone> --tunnel-through-iap -- -t sudo -iu dev claude auth login`
3. `PROJECT=<id> APPS=<apps.txt> scripts/rebuild.sh apps`: clones and installs every app, trusts each
   folder, and starts its service. Runs in tmux on the VM; the output is printed when it finishes.

- **Add an app:** add its line to the apps list, then `rebuild.sh apps <app>`.
- **Global skills:** `PROJECT=<id> scripts/rebuild.sh skills` reinstalls devtools' `my-skills.sh` for `dev`
  (bootstrap does it too), so every app session has `ship-changes`, `check-prs`, `parallelize`, ….
- **Health:** `PROJECT=<id> scripts/rebuild.sh health`: services, Claude, GitHub and Tailscale logins,
  memory, disk, and whether a reboot is pending.
- Defaults: `NAME=dev`, `ZONE=asia-southeast1-b`, `MACHINE=e2-medium`, `DISK_GB=50`.

## What each script does

- `gcp-create.sh`: the VM, with SSH only through Google's IAP range (default open SSH/RDP rules removed)
  and OS Login.
- `bootstrap.sh` (as root on the VM): packages, `gh`, Doppler, Tailscale, automatic security updates; a
  `dev` user without sudo with mise (Node, pnpm), Claude Code and the global skills; Playwright's system libraries; the
  service template; Claude settings and shell wrappers (below).
- `connect.sh`: pipes your Doppler login to `dev` (never shown), joins Tailscale with `TAILSCALE_AUTHKEY`,
  makes `gh` the git credential helper.
- `add-app.sh <list> [app]` (as `dev`): clone, `mise trust`, `doppler setup`, the app's install command,
  restore tracked files installs rewrite, answer the folder-trust prompt once, start the service.
- `claude-rc@.service`: runs under `doppler run`, so sessions get `GH_TOKEN` in memory only;
  `--spawn worktree --permission-mode auto`; restarts on exit.

## Sessions behave the same from the app and a terminal

- **Auto mode:** the service passes `--permission-mode auto`; `~/.claude/settings.json` sets the same
  default for terminal sessions. `defaultMode` in settings alone doesn't reach Remote Control sessions.
- **GitHub:** `.bashrc` wraps `claude` and `gh` in `doppler run`. Wrap the binary's path
  (`"$(type -P claude)"`), not `command claude`: `doppler run` can't execute a shell builtin.
- **Push past a failing pre-push hook:** auto mode refuses `git push --no-verify` unless allowed;
  settings allow `git push --no-verify` and `git push --force-with-lease --no-verify`.
- A new session reads the current settings; one already open keeps those it started with.

## Gotchas

- The Claude login lasts about four weeks: renew it before it ends, or every session stops.
- Remote Control asks once per VM to be enabled and once per app to trust the folder; `add-app.sh`
  answers both in tmux. Only one Remote Control server can serve a folder.
- IAP SSH fails for about a minute after the VM is created.
- Long installs over one SSH connection drop after about half an hour: they run in tmux on the VM.
- mise in `.bashrc` doesn't reach systemd or scripts: the shims go on `PATH` in `.profile`. Root can't use
  `dev`'s shims: call its Node with `mise where node`.
- Submodule URLs are SSH; with `gh`'s HTTPS login, `git config --global url.https://github.com/.insteadOf git@github.com:`.
- Doppler's self-update needs gpg: pass `--no-check-version`.
- Billing accounts take five linked projects at most.
- e2-medium runs a large Playwright suite slowly (over 20 minutes); a pre-push hook that runs it makes
  every push slow.
