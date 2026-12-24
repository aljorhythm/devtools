---
name: remote-dev
description: "Create, rebuild, add apps to and health-check a remote dev server (Hetzner Cloud, or Google Cloud) that serves each app as a Claude Code Remote Control session, so you can code from the Claude phone app. Use when asked to set up, rebuild, recreate or check the remote dev VM, add an app to it, or work out why a Remote Control session is down."
compatibility: "Requires Doppler (logged in, with project remote-dev, config dev, holding HCLOUD_TOKEN, TAILSCALE_AUTHKEY and GH_TOKEN), mise, ssh, and an SSH key on your GitHub account (Hetzner); or gcloud (Google Cloud). A Claude account with Remote Control."
---

# Remote dev VM

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/remote-dev`](https://github.com/aljorhythm/devtools/tree/master/skills/remote-dev)
> and is installed from there. **Raise any change as a PR to that repo**, not to an installed copy.

One small Ubuntu server (Hetzner Cloud, or a Google Cloud VM). Each app is cloned into `~/work/<app>` and served by a `claude-rc@<app>` systemd
service running `claude remote-control`, so it shows up as its own entry in the Claude app. Sessions run on
the VM; the phone is the remote. Each session gets its own git worktree.

## Sources of truth

- **GitHub:** these scripts, and your apps list in a private repo (`APPS=<path>`, format in
  [apps.example.txt](apps.example.txt)).
- **Doppler** project `remote-dev`, config `dev`: `HCLOUD_TOKEN` (Hetzner, read and write), `TAILSCALE_AUTHKEY`
  (reusable) and `GH_TOKEN`.
- The VM is disposable: nothing on it is the only copy. Work always goes to a pushed branch.

## Control it from any machine

No machine is special: anything with these can run every command, and nothing is kept on it.

- **Doppler logged in.** `HCLOUD_TOKEN`, `TAILSCALE_AUTHKEY` and `GH_TOKEN` all come from `remote-dev/dev`.
- **An SSH key on your GitHub account** (Hetzner). The server's root keys are your GitHub keys:
  `rebuild.sh keys` syncs them, so adding a machine is adding its key to GitHub, then one run from a machine that
  already has access. A controller whose key isn't on GitHub (an automation box) is named in `EXTRA_KEYS`, a
  Hetzner key name. Break-glass: Hetzner's web console.
- **git, ssh and mise.** `hcloud` runs through `mise exec hcloud@latest`, so there's nothing to install.
- The server is found by name (`NAME`, default `dev-hetzner`) through Hetzner's API, never a stored address;
  the apps list comes from your private repo; the scripts from devtools master.

`PROJECT=<id>` switches every command to Google Cloud (SSH through IAP, see `target.sh`). *(Source: the
Hetzner trial was run from one VM holding the only script-usable key, and the scripts knew only gcloud,
2026-12-19.)*

## Commands

From `scripts/`, on any controller (above), or [Cloud Shell](#from-the-phone-cloud-shell) for Google Cloud:

1. `APPS=<apps.txt> ./rebuild.sh`: creates the server if missing (`hetzner-create.sh`), bootstraps it and
   connects it. Safe to rerun.
   Its connect step prints a Doppler link and code: approve the server's own Doppler login in your browser.
2. Log in to Claude on the server (a browser approval): the command step 1 prints,
   `ssh -t root@<ip> sudo -iu dev claude auth login` on Hetzner.
3. `APPS=<apps.txt> ./rebuild.sh apps`: clones and installs every app, trusts each folder, and starts its
   service. Runs in tmux on the server; the output is printed when it finishes.

- **Add an app:** add its line to the apps list, then `rebuild.sh apps <app>`.
- **Global skills:** `rebuild.sh skills` reinstalls devtools' `my-skills.sh` for `dev`
  (bootstrap does it too), so every app session has `ship-changes`, `check-prs`, `parallelize`, ….
- **Service file changed:** `rebuild.sh services` installs `claude-rc@.service` and restarts
  every app's service. Live sessions drop (work is on pushed branches); new ones start with the new settings.
  *(Source: devtools #39 changed the service, and there was no command to apply it, 2026-12-13.)*
- **Health:** `rebuild.sh health`: services, Claude, GitHub and Tailscale logins,
  memory, disk, and whether a reboot is pending.
- **Who can log in:** `rebuild.sh keys --dry-run` shows the keys it would add and remove; without
  `--dry-run` it applies them.
- **Just the server:** `rebuild.sh create`.
- Defaults, Hetzner: `NAME=dev-hetzner`, `TYPE=cx33` (4 vCPU, 8 GB; rescale to `cx43` in the console),
  `LOCATION=hel1`, firewall `ssh-only`. Google Cloud: `NAME=dev`, `ZONE=asia-southeast1-b`, `MACHINE=e2-medium`,
  `DISK_GB=50`.

## From the phone (Cloud Shell)

[Cloud Shell](https://shell.cloud.google.com) runs in the phone's browser with `gcloud` logged in as you,
and keeps `$HOME` between sessions (the rest of its machine is reset). Everything above works there.

1. Once: `git clone https://github.com/aljorhythm/devtools ~/devtools && bash ~/devtools/skills/remote-dev/scripts/cloudshell-setup.sh`.
   It installs the Doppler CLI into `~/.local/bin` (gh, jq and tmux come with Cloud Shell); rerun it to
   update the scripts.
2. Once: `doppler login`. Answer `n` to opening a browser, open the printed link, approve the code.
3. Fetch the apps list (rerun after changing it), read with `GH_TOKEN` from Doppler, so no `gh` login:
   `APPS_SRC=<owner>/<private-repo>:<path>/apps.txt bash ~/devtools/skills/remote-dev/scripts/cloudshell-setup.sh`
   writes `~/apps.txt`.
4. Then as usual, from `~/devtools/skills/remote-dev/scripts`: `PROJECT=<id> ./rebuild.sh health`, or
   `PROJECT=<id> APPS=~/apps.txt ./rebuild.sh [apps [app] | skills]`, and the Claude login over
   `gcloud compute ssh … -t sudo -iu dev claude auth login` (open its link on the phone, paste the code back).

- The first `gcloud compute ssh` makes an SSH key in `~/.ssh` and adds it to your OS Login profile.
- Cloud Shell stops a session that sits idle, and after 12 hours; it deletes a `$HOME` unused for 120 days
  (rerun step 1 and 2). `apps` runs on the VM in tmux, so a stopped Cloud Shell doesn't stop it: check
  with `rebuild.sh health`. A full rebuild's bootstrap doesn't: keep the page open until it ends.

## What each script does

- `cloudshell-setup.sh`: readies Cloud Shell (above); never logs in.
- `target.sh`: which server and how to reach it (sourced): Hetzner by name over SSH, or Google Cloud with
  `PROJECT` over IAP.
- `hetzner-create.sh`: the server, the `ssh-only` firewall (inbound 22 only) and your GitHub keys (plus
  `EXTRA_KEYS`), each skipped if it exists.
- `gcp-create.sh`: the VM, with SSH only through Google's IAP range (default open SSH/RDP rules removed)
  and OS Login.
- `bootstrap.sh` (as root on the VM): packages, `gh`, Doppler, Tailscale, automatic security updates; a
  `dev` user without sudo with mise (Node, pnpm), Claude Code and the global skills; Playwright's system libraries; the
  service template; Claude settings and shell wrappers (below).
- `connect.sh`: gives `dev` its own Doppler login (you approve it in the browser; never a copy of yours), joins
  Tailscale with `TAILSCALE_AUTHKEY`,
  makes `gh` the git credential helper, and sets `dev`'s global git identity to `GH_TOKEN`'s user (GitHub's
  noreply address), keeping one already set.
- `add-app.sh <list> [app]` (as `dev`): clone, `mise trust`, `doppler setup`, the app's install command,
  restore tracked files installs rewrite, answer the folder-trust prompt once, start the service.
- `claude-rc@.service`: runs under `doppler run`, so sessions get `GH_TOKEN` in memory only;
  `--spawn worktree --permission-mode ${RC_PERMISSION_MODE}` (default `auto`), named `<app>${RC_NAME_SUFFIX}`
  (default no suffix); restarts on exit.

## Sessions behave the same from the app and a terminal

- **Auto mode:** the service passes `--permission-mode auto`; `~/.claude/settings.json` sets the same
  default for terminal sessions. `defaultMode` in settings alone doesn't reach Remote Control sessions.
- **Another mode for one app:** `permission-mode=<mode>` on its line in the apps list (see
  [apps.example.txt](apps.example.txt)), then `rebuild.sh apps <app>`. add-app.sh writes
  `claude-rc@<app>.service.d/permission-mode.conf` and restarts the service if the mode changed (live sessions
  drop); taking the option off goes back to `auto`. `bypassPermissions` skips every check: use it only where the
  sessions' Doppler and GitHub tokens can't reach production.
- **Two servers at once:** a drop-in setting `Environment=RC_NAME_SUFFIX=-hz` in `claude-rc@.service.d/` on one
  of them names its sessions `<app>-hz`, so the app tells them apart.
- **GitHub:** `.bashrc` wraps `claude` and `gh` in `doppler run`. Wrap the binary's path
  (`"$(type -P claude)"`), not `command claude`: `doppler run` can't execute a shell builtin.
- **Push past a failing pre-push hook:** auto mode refuses `git push --no-verify` unless allowed;
  settings allow `git push --no-verify` and `git push --force-with-lease --no-verify`.
- A new session reads the current settings and skills; one already open keeps those it started with. After
  installing an app's skills (its install command, or a skills pin moving), restart its service,
  `systemctl --user restart claude-rc@<app>`, so the app's sessions start with them. *(Source: an app's session
  started before its skills were installed and had no `sync-trunk`; a restart fixed it, 2026-12-24.)*

## Retire a server

From a controller other than the server being retired, in this order, so control is never lost:

1. `./rebuild.sh health` against the server that stays: this controller can reach it.
2. `./rebuild.sh keys --dry-run`, then `./rebuild.sh keys`: drops the retiring server's key from the one that stays
   (expect "remove 1"). Delete its Hetzner key too (`hcloud ssh-key delete <name>`).
3. Copy what exists only there: Claude memory files (`~/.claude/projects/*/memory`) into a folder on the server that
   stays, then merge them in, never overwriting a file that's already there. Check each checkout for unpushed
   commits, uncommitted changes and stashes; a local commit that looks like one on the trunk, compare by content.
4. Stop and disable its `claude-rc@*` services.
5. Revoke only its own logins. Before `doppler logout`, compare its `doppler me --json` `token_preview` with every
   other machine's: the same preview is the same token, and revoking it logs them all out. `claude auth logout` and
   `tailscale logout` touch only that machine.
6. Delete it: on Google Cloud, list the project's resources first (`gcloud compute instances list`, disks, buckets),
   then `gcloud projects delete` (recoverable for 30 days).

*(Source: retiring the GCP VM, 2026-12-20: a `doppler logout` there also logged out the laptop and the server that
stayed, which held copies of its token.)*

## Gotchas

- The Claude login lasts about four weeks: renew it before it ends, or every session stops.
- Run a script that calls `npx` from a file with `</dev/null`, never piped into `bash` (`curl … | bash`): `npx`
  reads stdin and swallows the rest of the script. `my-skills.sh` piped in removed every global skill and
  installed none. *(Source: devtools #29, 2026-12-09.)*
- Remote Control asks once per VM to be enabled and once per app to trust the folder; `add-app.sh`
  answers both in tmux. Only one Remote Control server can serve a folder.
- `doppler run` exports `DOPPLER_PROJECT`/`DOPPLER_CONFIG`, which beat an app's `doppler.yaml`: the service, the
  `claude` wrapper and `add-app.sh`'s `doppler setup` unset them, or a session's plain `doppler run` reads
  `remote-dev` and the app's secrets look missing. *(Source: an app's secrets check said its keys were missing on
  the VM, 2026-12-13.)*
- IAP SSH fails for about a minute after the VM is created.
- Long installs over one SSH connection drop after about half an hour: they run in tmux on the VM.
- mise in `.bashrc` doesn't reach systemd or scripts: the shims go on `PATH` in `.profile`. Root can't use
  `dev`'s shims: call its Node with `mise where node`.
- Commits take their author from git config, not from `GH_TOKEN`: without a global identity, a session sets a
  repo-local one of its own choosing. `connect.sh` sets the global one; a session never sets `user.name` or
  `user.email` itself. *(Source: an app's commits on the VM were authored "Claude", pushed with the user's token,
  2026-12-23.)*
- Submodule URLs are SSH; with `gh`'s HTTPS login, `git config --global url.https://github.com/.insteadOf git@github.com:`.
- Doppler's self-update needs gpg: pass `--no-check-version`.
- Give each machine its own Doppler login. A token copied to a server is the same token: `doppler logout` on the
  retired GCP VM also logged out the laptop and `dev-hetzner`, which had copies. *(Source: retiring the GCP VM,
  2026-12-20.)*
- Billing accounts take five linked projects at most.
- e2-medium runs a large Playwright suite slowly (over 20 minutes); a pre-push hook that runs it makes
  every push slow.
