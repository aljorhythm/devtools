#!/usr/bin/env bash
# Create, rebuild and check the remote dev server, from any machine with Doppler logged in and an SSH key on
# your GitHub account (Hetzner), or with gcloud (Google Cloud). Which server: see target.sh.
#   [NAME=dev-hetzner] APPS=<apps.txt> ./rebuild.sh   # Hetzner: create (if missing), bootstrap, connect
#   PROJECT=<gcp project> APPS=<apps.txt> ./rebuild.sh # the same on Google Cloud
#   ./rebuild.sh create                                # only create the server (skips what exists)
#   APPS=<apps.txt> ./rebuild.sh apps [my-app]         # after the Claude login: add every app, or one
#   ./rebuild.sh health                                # services, logins, disk and memory
#   ./rebuild.sh skills                                # reinstall the global skills (my-skills.sh)
#   ./rebuild.sh services                              # install claude-rc@.service and restart every app's
#                                                      # service: live sessions drop
#   ./rebuild.sh keys [--dry-run]                      # Hetzner: root's SSH keys := your GitHub keys
#                                                      # (+ EXTRA_KEYS, Hetzner key names)
# Steps that need you: the server's Doppler login (a browser approval, during the first run) and the Claude login
# (one browser approval), between the first two runs.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/target.sh"
apps_file() { : "${APPS:?set APPS to your apps list}"; [ -f "$APPS" ] || { echo "no such file: $APPS" >&2; exit 1; }; }
create() { if [ "$TARGET" = gcp ]; then "$HERE/gcp-create.sh"; else "$HERE/hetzner-create.sh"; fi; }

case "${1:-}" in
health)
  vm 'echo "== services"; sudo -iu dev XDG_RUNTIME_DIR=/run/user/$(id -u dev) systemctl --user list-units "claude-rc@*" --no-legend --plain | awk "{print \"  \" \$1, \$3, \$4}"
      echo "== logins"
      sudo -iu dev bash -lc "claude auth status >/dev/null 2>&1 && echo \"  claude: logged in\" || echo \"  claude: NOT logged in\""
      sudo -iu dev bash -lc "doppler run -p remote-dev -c dev --no-check-version -- gh api user -q \"\\\"  github: \\\" + .login\"" 2>/dev/null || echo "  github: FAILED"
      echo "  tailscale: $(tailscale ip -4 2>/dev/null || echo down)"
      echo "== machine"; free -h | awk "/Mem/{print \"  memory: \" \$3 \" of \" \$2}"; df -h / | awk "NR==2{print \"  disk: \" \$3 \" of \" \$2}"
      [ -f /var/run/reboot-required ] && echo "  reboot required (security updates)" || true'
  exit ;;
apps)
  apps_file
  copy "$HERE/add-app.sh" "$APPS"
  vm "sudo install -o dev -g dev -m 755 /tmp/add-app.sh /home/dev/add-app.sh
      sudo install -o dev -g dev -m 644 /tmp/$(basename "$APPS") /home/dev/apps.txt"
  # Runs on the VM in tmux, so a dropped SSH connection doesn't stop long installs.
  vm "sudo -iu dev tmux new-session -d -s add-apps 'doppler run -p remote-dev -c dev --no-check-version -- bash /home/dev/add-app.sh /home/dev/apps.txt ${2:-} > /tmp/add-apps.log 2>&1'"
  echo "adding apps on the VM…"
  until vm 'sudo -iu dev tmux has-session -t add-apps 2>/dev/null || echo done' 2>/dev/null | grep -q done; do sleep 30; done
  vm 'cat /tmp/add-apps.log'
  exit ;;
skills)
  # From a file, with no stdin: piped into bash, the first npx reads the rest of the script and nothing installs.
  vm "sudo -iu dev bash -c 'curl -fsSL https://raw.githubusercontent.com/aljorhythm/devtools/master/my-skills.sh -o ~/.my-skills.sh && cd ~ && ~/.local/bin/mise exec -- bash ~/.my-skills.sh </dev/null >~/.my-skills.log 2>&1 || tail -20 ~/.my-skills.log'; echo 'global skills:'; sudo -iu dev ls ~dev/.claude/skills"
  exit ;;
services)
  # After changing claude-rc@.service. Restarting ends every live Remote Control session; work is on pushed branches.
  copy "$HERE/claude-rc@.service"
  vm 'sudo install -o dev -g dev -m 644 /tmp/claude-rc@.service ~dev/.config/systemd/user/claude-rc@.service
      u="sudo -iu dev XDG_RUNTIME_DIR=/run/user/$(id -u dev) systemctl --user"
      $u daemon-reload && $u restart "claude-rc@*" && sleep 5
      $u list-units "claude-rc@*" --no-legend --plain | awk "{print \"  \" \$1, \$3, \$4}"'
  exit ;;
create)
  create
  exit ;;
keys)
  # Every public key on your GitHub account, and only those, may log in as root: add a machine by adding its key
  # to GitHub, then run this. Hetzner only (Google Cloud logs in through OS Login). Break-glass if a key is
  # wrong: Hetzner's web console.
  [ "$TARGET" = hetzner ] || { echo "keys: Hetzner only" >&2; exit 1; }
  user="${GITHUB_USER:-$(doppler run -p remote-dev -c dev --no-check-version -- gh api user -q .login)}"
  keys=$(curl -fsSL "https://github.com/$user.keys" | grep -E '^(ssh-|ecdsa-|sk-)') || { echo "no SSH keys on github.com/$user" >&2; exit 1; }
  # Plus EXTRA_KEYS: Hetzner key names for controllers whose key isn't on GitHub (as in hetzner-create.sh).
  for n in ${EXTRA_KEYS:-}; do keys+=$'\n'"$(hc ssh-key describe "$n" -o 'format={{.PublicKey}}')"; done
  have=$(vm 'cat /root/.ssh/authorized_keys 2>/dev/null' | grep -E '^(ssh-|ecdsa-|sk-)' || true)
  field2() { awk '{print $2}' | sort; }
  echo "github.com/$user: $(wc -l <<<"$keys") key(s); add $(comm -13 <(field2 <<<"$have") <(field2 <<<"$keys") | grep -c . || true), remove $(comm -23 <(field2 <<<"$have") <(field2 <<<"$keys") | grep -c . || true)"
  comm -23 <(field2 <<<"$have") <(field2 <<<"$keys") | while read -r k; do grep -F "$k" <<<"$have" | awk '{print "  remove: " $1 " …" substr($2, length($2) - 11) " " $3}'; done
  [ "${2:-}" = --dry-run ] && exit 0
  vm 'f=/root/.ssh/authorized_keys; install -d -m 700 /root/.ssh; cat > $f.new && [ -s $f.new ] && chmod 600 $f.new && mv $f.new $f && echo "root keys: $(wc -l < $f)"' <<<"$keys"
  exit ;;
"") ;;
*) echo "usage: $0 [create | apps [app] | health | skills | services | keys [--dry-run]]" >&2; exit 1 ;;
esac

apps_file
create
echo "waiting for SSH…"; until vm true 2>/dev/null; do sleep 10; done
copy "$HERE/bootstrap.sh" "$HERE/claude-rc@.service"
vm 'sudo bash /tmp/bootstrap.sh > /tmp/bootstrap.log 2>&1 && echo "bootstrap: ok" || { echo "bootstrap failed:"; tail -20 /tmp/bootstrap.log; exit 1; }'
"$HERE/connect.sh"
cat <<MSG

Now log in to Claude on the server (one browser approval):
  $(login_cmd) claude auth login
Then add the apps:
  ${PROJECT:+PROJECT=$PROJECT }${NAME:+NAME=$NAME }APPS=$APPS $0 apps
MSG
