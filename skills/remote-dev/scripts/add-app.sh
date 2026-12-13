#!/usr/bin/env bash
# Add apps to the remote dev VM: clone, install, trust, and serve each with Remote Control.
# Run as `dev` on the VM, with GitHub access from Doppler:
#   doppler run -p remote-dev -c dev -- bash add-app.sh apps.txt            # every app in the list
#   doppler run -p remote-dev -c dev -- bash add-app.sh apps.txt my-app     # just one
# Replayable: skips clones that exist, reruns installs, re-enables services.
set -euo pipefail
LIST="$1"; ONLY="${2:-}"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"

grep -vE '^\s*(#|$)' "$LIST" | while IFS='|' read -r repo install; do
  repo="$(echo "$repo" | xargs)"; install="$(echo "$install" | sed 's/^ *//')"
  app="${repo##*/}"; dir="$HOME/work/$app"
  [ -n "$ONLY" ] && [ "$ONLY" != "$app" ] && continue
  echo "== $app"
  [ -d "$dir" ] || gh repo clone "$repo" "$dir" -- -q
  cd "$dir"
  { [ -f mise.toml ] || [ -f .mise.toml ]; } && mise trust -q || true
  # Unset what the surrounding `doppler run` exports, or setup links the folder to remote-dev, not doppler.yaml's project.
  [ -f doppler.yaml ] && { env -u DOPPLER_PROJECT -u DOPPLER_CONFIG -u DOPPLER_ENVIRONMENT doppler setup --no-interactive --no-check-version >/dev/null 2>&1 || true; }
  if [ -n "$install" ]; then
    bash -lc "cd '$dir' && $install" > "/tmp/install-$app.log" 2>&1 < /dev/null \
      || { echo "   install failed: see /tmp/install-$app.log"; continue; }
  fi
  # Installs that rewrite tracked files (skills CLI, pnpm) shouldn't leave the clone dirty.
  for f in skills-lock.json pnpm-workspace.yaml; do git ls-files --error-unmatch "$f" >/dev/null 2>&1 && git checkout -- "$f"; done
  [ -d .agents ] && ! git ls-files --error-unmatch .agents >/dev/null 2>&1 && rm -rf .agents
  [ -z "$(git status --short)" ] || { echo "   left changes:"; git status --short | sed 's/^/     /'; }

  # The first Remote Control run here asks to trust the folder; answer it once.
  if ! systemctl --user is-enabled -q "claude-rc@$app" 2>/dev/null; then
    tmux kill-session -t "rc-$app" 2>/dev/null || true
    tmux new-session -d -s "rc-$app" -x 200 -y 50 -c "$dir" "claude remote-control --name $app --spawn worktree"
    sleep 10; tmux send-keys -t "rc-$app" y Enter; sleep 6; tmux send-keys -t "rc-$app" y Enter; sleep 10   # trust; and, first app only, enable Remote Control
    tmux kill-session -t "rc-$app"; sleep 3
  fi
  systemctl --user enable --now "claude-rc@$app" 2>/dev/null
  echo "   served as claude-rc@$app"
done
