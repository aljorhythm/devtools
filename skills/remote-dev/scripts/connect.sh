#!/usr/bin/env bash
# Run on any controller after bootstrap.sh: hands the server its logins, with values piped, never shown.
#   [NAME=dev-hetzner] ./connect.sh        or   PROJECT=<gcp project> ./connect.sh   (which server: target.sh)
# - Doppler: your laptop's Doppler login, for the VM's `dev` user (the one bootstrap credential).
# - Tailscale: joins with TAILSCALE_AUTHKEY from Doppler remote-dev/dev.
# - GitHub: sessions get GH_TOKEN from Doppler at run time (see claude-rc@.service); gh is the git helper.
set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd)/target.sh"

doppler configure get token --plain --scope / --no-check-version |
  vm 'sudo -iu dev doppler configure set token --scope / --silent --no-check-version >/dev/null && sudo -iu dev doppler me --json --no-check-version | jq -r "\"doppler: \" + .workplace.name"'

doppler secrets get TAILSCALE_AUTHKEY --plain --project remote-dev --config dev --no-check-version |
  vm 'sudo tailscale up --ssh --hostname '"$NAME"' --auth-key "$(cat)" && echo "tailscale: $(tailscale ip -4)"'

vm 'sudo -iu dev bash -lc "gh auth setup-git >/dev/null 2>&1 || git config --global credential.https://github.com.helper \"!gh auth git-credential\"; doppler run -p remote-dev -c dev --no-check-version -- gh api user -q \"\\\"github: \\\" + .login\""'
echo "Next: log in to Claude on the VM (claude auth login), then add the apps."
