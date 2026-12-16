#!/usr/bin/env bash
# Create, rebuild and check the remote dev VM, from a machine with gcloud and Doppler logged in.
#   PROJECT=<gcp project> APPS=<apps.txt> ./rebuild.sh          # create (if missing), bootstrap, connect
#   PROJECT=<gcp project> APPS=<apps.txt> ./rebuild.sh apps     # after the Claude login: add every app
#   PROJECT=<gcp project> APPS=<apps.txt> ./rebuild.sh apps my-app  # add or reinstall one app
#   PROJECT=<gcp project> ./rebuild.sh health                   # services, logins, disk and memory
#   PROJECT=<gcp project> ./rebuild.sh skills                   # reinstall the global skills (my-skills.sh)
#   PROJECT=<gcp project> ./rebuild.sh sync                     # every app's checkout to its trunk, installing what
#                                                               # changed, and the global skills (sync-trunk)
#   PROJECT=<gcp project> ./rebuild.sh services                 # install claude-rc@.service and restart every app's
#                                                               # service: live sessions drop
# Steps that need you: the Claude login (one browser approval), between the first two runs.
set -euo pipefail
: "${PROJECT:?set PROJECT}"
export NAME="${NAME:-dev}" ZONE="${ZONE:-asia-southeast1-b}"
HERE="$(cd "$(dirname "$0")" && pwd)"
vm() { gcloud compute ssh "$NAME" --project "$PROJECT" --zone "$ZONE" --tunnel-through-iap --quiet --command "$1" 2> >(grep -vE "NumPy|increasing_the_tcp|^WARNING: *$|^\s*$|private SSH key|Warning: Permanently added" >&2); }
copy() { gcloud compute scp "$@" "$NAME:/tmp/" --project "$PROJECT" --zone "$ZONE" --tunnel-through-iap --quiet >/dev/null 2>&1 || { echo "copy failed" >&2; exit 1; }; }
apps_file() { : "${APPS:?set APPS to your apps list}"; [ -f "$APPS" ] || { echo "no such file: $APPS" >&2; exit 1; }; }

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
sync)
  # sync-trunk over every checkout in ~dev/work, as dev, with GitHub access from Doppler. In tmux on the VM, since
  # installs can outlast one SSH connection; the report is printed when it finishes.
  vm "sudo -iu dev tmux new-session -d -s sync-trunk 'doppler run -p remote-dev -c dev --no-check-version -- bash ~/.claude/skills/sync-trunk/scripts/sync-trunk.sh --all ~/work --global-skills > /tmp/sync-trunk.md 2>&1'"
  echo "syncing every app on the VM…"
  until vm 'sudo -iu dev tmux has-session -t sync-trunk 2>/dev/null || echo done' 2>/dev/null | grep -q done; do sleep 20; done
  vm 'cat /tmp/sync-trunk.md'
  exit ;;
services)
  # After changing claude-rc@.service. Restarting ends every live Remote Control session; work is on pushed branches.
  copy "$HERE/claude-rc@.service"
  vm 'sudo install -o dev -g dev -m 644 /tmp/claude-rc@.service ~dev/.config/systemd/user/claude-rc@.service
      u="sudo -iu dev XDG_RUNTIME_DIR=/run/user/$(id -u dev) systemctl --user"
      $u daemon-reload && $u restart "claude-rc@*" && sleep 5
      $u list-units "claude-rc@*" --no-legend --plain | awk "{print \"  \" \$1, \$3, \$4}"'
  exit ;;
"") ;;
*) echo "usage: $0 [apps [app] | health | skills | sync | services]" >&2; exit 1 ;;
esac

apps_file
"$HERE/gcp-create.sh"
echo "waiting for SSH…"; until vm true 2>/dev/null; do sleep 10; done
copy "$HERE/bootstrap.sh" "$HERE/claude-rc@.service"
vm 'sudo bash /tmp/bootstrap.sh > /tmp/bootstrap.log 2>&1 && echo "bootstrap: ok" || { echo "bootstrap failed:"; tail -20 /tmp/bootstrap.log; exit 1; }'
"$HERE/connect.sh"
cat <<MSG

Now log in to Claude on the VM (one browser approval):
  gcloud compute ssh $NAME --project $PROJECT --zone $ZONE --tunnel-through-iap -- -t sudo -iu dev claude auth login
Then add the apps:
  PROJECT=$PROJECT APPS=$APPS $0 apps
MSG
