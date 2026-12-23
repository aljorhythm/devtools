#!/usr/bin/env bash
# Run on any controller after bootstrap.sh: hands the server its logins, with values piped, never shown.
#   [NAME=dev-hetzner] ./connect.sh        or   PROJECT=<gcp project> ./connect.sh   (which server: target.sh)
# - Doppler: the server's own login for its `dev` user, approved in your browser (the one bootstrap credential).
# - Tailscale: joins with TAILSCALE_AUTHKEY from Doppler remote-dev/dev.
# - GitHub: sessions get GH_TOKEN from Doppler at run time (see claude-rc@.service); gh is the git helper.
# - Git identity: the global user.name and user.email are GH_TOKEN's user, with GitHub's noreply address, so commits
#   carry your name and no session picks its own. One already set is kept.
set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd)/target.sh"

# Never a copy of this machine's token: every copy is the same token, so logging out one machine logs out all of them
# (the retired GCP VM's `doppler logout` logged out the laptop and dev-hetzner, 2026-12-20). A login the server already
# has is kept, unless it is such a copy.
mine=$(doppler me --json --no-check-version | jq -r .token_preview)
theirs=$(vm 'sudo -iu dev doppler me --json --no-check-version 2>/dev/null | jq -r .token_preview' || true)
if [ -z "$theirs" ] || [ "$theirs" = null ] || [ "$theirs" = "$mine" ]; then
  echo "doppler: approve the server's own login: open the link below and enter the code (it waits 5 minutes)"
  vm 'sudo -iu dev doppler login --yes --overwrite --scope / --no-copy --no-check-version'
fi
vm 'sudo -iu dev doppler me --json --no-check-version | jq -r "\"doppler: \" + .workplace.name + \", its own login\""'

doppler secrets get TAILSCALE_AUTHKEY --plain --project remote-dev --config dev --no-check-version |
  vm 'sudo tailscale up --ssh --hostname '"$NAME"' --auth-key "$(cat)" && echo "tailscale: $(tailscale ip -4)"'

vm 'sudo -iu dev bash -lc "gh auth setup-git >/dev/null 2>&1 || git config --global credential.https://github.com.helper \"!gh auth git-credential\"; doppler run -p remote-dev -c dev --no-check-version -- gh api user -q \"\\\"github: \\\" + .login\""'
# Without a global identity each session sets its own: one committed as "Claude <noreply@anthropic.com>", 2026-12-23.
vm 'sudo -iu dev bash -ls' <<'IDENTITY'
if [ -z "$(git config --global user.email)" ]; then
  u=$(doppler run -p remote-dev -c dev --no-check-version -- gh api user)
  git config --global user.name "$(jq -r '.name // .login' <<<"$u")"
  git config --global user.email "$(jq -r '"\(.id)+\(.login)@users.noreply.github.com"' <<<"$u")"
fi
echo "git: commits as $(git config --global user.name)"
IDENTITY
echo "Next: log in to Claude on the VM (claude auth login), then add the apps."
