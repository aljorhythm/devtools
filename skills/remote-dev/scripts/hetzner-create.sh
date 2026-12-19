#!/usr/bin/env bash
# Create the remote dev server on Hetzner Cloud. Replayable: safe to rerun; skips what exists.
#   ./hetzner-create.sh        (from any machine with Doppler logged in; hcloud runs through mise)
# - SSH keys: every public key on your GitHub account (GITHUB_USER, default: GH_TOKEN's user), so any machine
#   whose key is on GitHub can log in. Hetzner adds keys only when a server is created: for a server that
#   exists, rebuild.sh keys syncs them.
# - EXTRA_KEYS: names of SSH keys already in the Hetzner project to add too, space-separated (a controller whose
#   key isn't on GitHub, e.g. an automation box).
# - Firewall `ssh-only`: inbound port 22 only. Remote Control and Tailscale connect out.
# - Server: Ubuntu 24.04, x86 (Playwright and Docker images just work), IPv4 kept (GitHub has no IPv6).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
unset PROJECT
. "$HERE/target.sh"
TYPE="${TYPE:-cx33}"                 # 4 vCPU, 8 GB; cx43 for 16 GB (rescale later in place)
LOCATION="${LOCATION:-hel1}"         # the CX line is offered in fsn1, nbg1 and hel1, at one price
FIREWALL="${FIREWALL:-ssh-only}"

if hc server describe "$NAME" >/dev/null 2>&1; then
  echo "server $NAME exists: $(hc server ip "$NAME")"; exit 0
fi

# SSH keys from GitHub, registered once each (Hetzner refuses a duplicate fingerprint).
user="${GITHUB_USER:-$(doppler run -p remote-dev -c dev --no-check-version -- gh api user -q .login)}"
keys=$(curl -fsSL "https://github.com/$user.keys" | grep -E '^(ssh-|ecdsa-|sk-)') || { echo "no SSH keys on github.com/$user" >&2; exit 1; }
names=()
i=0
while IFS= read -r k; do
  i=$((i + 1))
  fp=$(ssh-keygen -E md5 -lf <(echo "$k") | awk '{print $2}' | sed 's/^MD5://')
  name=$(hc ssh-key list -o noheader -o columns=name,fingerprint | awk -v fp="$fp" '$2 == fp {print $1}')
  if [ -z "$name" ]; then
    name="github-$user-$i"
    hc ssh-key create --name "$name" --public-key "$k" >/dev/null
  fi
  names+=(--ssh-key "$name")
done <<<"$keys"
for n in ${EXTRA_KEYS:-}; do names+=(--ssh-key "$n"); done

if ! hc firewall describe "$FIREWALL" >/dev/null 2>&1; then
  rules=$(mktemp); trap 'rm -f "$rules"' EXIT
  echo '[{"direction":"in","protocol":"tcp","port":"22","source_ips":["0.0.0.0/0","::/0"]}]' > "$rules"
  hc firewall create --name "$FIREWALL" --rules-file "$rules" >/dev/null
fi

hc server create --name "$NAME" --type "$TYPE" --image ubuntu-24.04 --location "$LOCATION" \
  "${names[@]}" --firewall "$FIREWALL" --label role=remote-dev >/dev/null
echo "created $NAME ($TYPE, $LOCATION): $(hc server ip "$NAME")"
