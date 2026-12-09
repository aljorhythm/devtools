#!/usr/bin/env bash
# Set up Google Cloud Shell to run rebuild.sh, so the VM can be rebuilt and checked from a phone's browser.
#   git clone https://github.com/aljorhythm/devtools ~/devtools && bash ~/devtools/skills/remote-dev/scripts/cloudshell-setup.sh
#   APPS_SRC=<owner>/<private-repo>:<path/to/apps.txt> bash ~/devtools/skills/remote-dev/scripts/cloudshell-setup.sh
# Run it from a file, not piped into bash (a command inside could read the rest of the script). Safe to
# rerun. Cloud Shell keeps only $HOME between sessions, so everything goes there: the Doppler CLI in
# ~/.local/bin and devtools in ~/devtools. gcloud (logged in), gh, jq, tmux and gpg come with Cloud Shell.
# It never logs in: run `doppler login` yourself (it prints a link to approve on the phone), then rerun it
# with APPS_SRC to fetch your apps list, read with GH_TOKEN from Doppler (no separate gh login).
set -euo pipefail
BIN="$HOME/.local/bin"
DEVTOOLS="${DEVTOOLS:-$HOME/devtools}"
export PATH="$BIN:$PATH"

for t in gcloud gh jq gpgv git curl; do command -v "$t" >/dev/null || echo "warning: $t is missing" >&2; done

# Doppler CLI, signature-checked by its installer, into $HOME (the rest of the machine is reset each session).
if ! command -v doppler >/dev/null; then
  mkdir -p "$BIN"
  tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
  curl -fsSL https://cli.doppler.com/install.sh -o "$tmp/install.sh"
  sh "$tmp/install.sh" --install-path "$BIN" >/dev/null
fi
echo "doppler: $(doppler --version --no-check-version)"

# ~/.profile adds ~/.local/bin only if it existed at login; make new terminals find it either way.
grep -qs 'remote-dev: local bin' "$HOME/.bashrc" ||
  printf '\n# remote-dev: local bin\ncase ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) PATH="$HOME/.local/bin:$PATH" ;; esac\n' >>"$HOME/.bashrc"

# The scripts, kept up to date.
if [ -d "$DEVTOOLS/.git" ]; then
  git -C "$DEVTOOLS" pull -q --ff-only
else
  git clone -q https://github.com/aljorhythm/devtools "$DEVTOOLS"
fi
echo "scripts: $DEVTOOLS/skills/remote-dev/scripts"

if ! doppler me --no-check-version >/dev/null 2>&1; then
  echo "next: doppler login   (answer n, open the printed link on this phone, approve), then rerun this with APPS_SRC"
  exit 0
fi
echo "doppler: logged in"

# The apps list from a private repo, read with Doppler's GH_TOKEN (in memory only). It holds no secrets.
if [ -n "${APPS_SRC:-}" ]; then
  doppler run -p remote-dev -c dev --no-check-version -- \
    gh api "repos/${APPS_SRC%%:*}/contents/${APPS_SRC#*:}" -H 'Accept: application/vnd.github.raw' >"$HOME/apps.txt.new" || { rm -f "$HOME/apps.txt.new"; exit 1; }
  mv "$HOME/apps.txt.new" "$HOME/apps.txt"
  echo "apps list: $HOME/apps.txt ($(grep -cvE '^\s*(#|$)' "$HOME/apps.txt") apps)"
fi
