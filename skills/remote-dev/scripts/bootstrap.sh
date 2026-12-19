#!/usr/bin/env bash
# Turn a fresh Ubuntu 24.04 VM into a remote dev box. Run as an admin user with sudo:
#   sudo bash bootstrap.sh
# Replayable: safe to rerun. Creates a local `dev` user (no sudo) that runs Claude Code and owns the work.
set -euo pipefail
DEV=dev
export DEBIAN_FRONTEND=noninteractive

# ── system ────────────────────────────────────────────────────────────────────
apt-get update -q
apt-get upgrade -yq
apt-get install -yq git tmux build-essential curl ca-certificates gnupg jq unzip \
  bubblewrap socat unattended-upgrades
dpkg-reconfigure -f noninteractive unattended-upgrades   # automatic security updates

# GitHub CLI (apt repo)
if ! command -v gh >/dev/null; then
  install -dm 755 /etc/apt/keyrings
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg
  chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    > /etc/apt/sources.list.d/github-cli.list
  apt-get update -q && apt-get install -yq gh
fi

# Doppler CLI (apt repo)
if ! command -v doppler >/dev/null; then
  curl -sLf --retry 3 --tlsv1.2 --proto "=https" 'https://packages.doppler.com/public/cli/gpg.DE2A7741A397C129.key' \
    | gpg --dearmor --yes -o /usr/share/keyrings/doppler-archive-keyring.gpg
  echo "deb [signed-by=/usr/share/keyrings/doppler-archive-keyring.gpg] https://packages.doppler.com/public/cli/deb/debian any-version main" \
    > /etc/apt/sources.list.d/doppler-cli.list
  apt-get update -q && apt-get install -yq doppler
fi

# Tailscale (private network + SSH from phone and laptops). `tailscale up` is a manual login step.
command -v tailscale >/dev/null || curl -fsSL https://tailscale.com/install.sh | sh

# ── the dev user ──────────────────────────────────────────────────────────────
id "$DEV" >/dev/null 2>&1 || useradd -m -s /bin/bash "$DEV"
loginctl enable-linger "$DEV"      # its systemd user services run without a login, and start at boot

sudo -iu "$DEV" bash <<'USER'
set -euo pipefail
# mise → Node and pnpm
[ -x ~/.local/bin/mise ] || curl -fsSL https://mise.run | sh
# PATH for every shell, login or not (shims also work under systemd); full activation for interactive ones
grep -q 'mise/shims' ~/.profile || echo 'export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"' >> ~/.profile
grep -q 'mise activate' ~/.bashrc || echo 'eval "$(~/.local/bin/mise activate bash)"' >> ~/.bashrc
~/.local/bin/mise use -g node@26 pnpm@11.5.0
# Claude Code (native installer, auto-updates)
[ -x ~/.local/bin/claude ] || curl -fsSL https://claude.ai/install.sh | bash
mkdir -p ~/work
# The shared global skills (devtools my-skills.sh: ship-changes, check-prs, parallelize, …)
# From a file, with no stdin: npx reads stdin, and would swallow the rest of a piped script (this heredoc too)
curl -fsSL https://raw.githubusercontent.com/aljorhythm/devtools/master/my-skills.sh -o ~/.my-skills.sh
~/.local/bin/mise exec -- bash ~/.my-skills.sh </dev/null
# GitHub over HTTPS with gh's login, even for git@github.com: URLs (e.g. submodules)
git config --global url.https://github.com/.insteadOf git@github.com:
USER

# System libraries for Playwright's browsers (the browsers themselves install per app, as dev)
# (root can't use dev's mise shims, so call dev's Node directly)
NODE_BIN="$(sudo -iu "$DEV" mise where node)/bin"
PATH="$NODE_BIN:$PATH" npx -y playwright install-deps chromium webkit

# Sessions run in auto mode: Claude acts without asking, with a safety check on risky actions
# Not `sudo -i … bash -c '…'`: the login shell expands $f before the inner bash sets it (it broke on Hetzner).
sudo -u "$DEV" -H bash -c 'cd ~ && mkdir -p .claude && f=.claude/settings.json && { [ -f $f ] || echo {} > $f; } && jq ".permissions.defaultMode = \"auto\" | .permissions.allow = ((.permissions.allow // []) + [\"Bash(git push --no-verify:*)\",\"Bash(git push --force-with-lease --no-verify:*)\"] | unique)" $f > $f.new && mv $f.new $f'

# Terminal sessions get GitHub access from Doppler too, in memory only, like the services
grep -q 'remote-dev: GitHub' "/home/$DEV/.bashrc" || cat >> "/home/$DEV/.bashrc" <<'RC'
# remote-dev: GitHub access from Doppler, in memory only (like the Remote Control services)
claude() { doppler run -p remote-dev -c dev --no-check-version -- env -u DOPPLER_PROJECT -u DOPPLER_CONFIG -u DOPPLER_ENVIRONMENT "$(type -P claude)" "$@"; }
gh() { doppler run -p remote-dev -c dev --no-check-version -- "$(type -P gh)" "$@"; }
RC

# Remote Control service template, one instance per app
install -d -o "$DEV" -g "$DEV" "/home/$DEV/.config/systemd/user"
[ -f /tmp/claude-rc@.service ] && install -o "$DEV" -g "$DEV" -m 644 /tmp/claude-rc@.service "/home/$DEV/.config/systemd/user/claude-rc@.service"

echo
echo "Bootstrap done. Next, the one-time logins (see the skill): tailscale, then as $DEV: gh, doppler, claude."
