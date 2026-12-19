#!/usr/bin/env bash
# Where the remote dev server is and how to reach it, for rebuild.sh and connect.sh (sourced, not run).
# Works from any machine with Doppler logged in and an SSH key on your GitHub account: nothing is stored locally.
#
#   Hetzner (default):  NAME=dev-hetzner (default). The address is looked up by name through Hetzner's API,
#                       with HCLOUD_TOKEN from Doppler remote-dev/dev; SSH as root with your own key.
#   Google Cloud:       PROJECT=<id> [NAME=dev ZONE=asia-southeast1-b]. SSH through the IAP tunnel.
#
# Provides: vm '<commands>' (run as the admin user, who has sudo), copy <files...> (to /tmp/), login_cmd (a
# terminal on the server as dev), hc <hcloud args> (Hetzner's CLI with the token, via mise).

if [ -n "${PROJECT:-}" ]; then
  TARGET=gcp
  export NAME="${NAME:-dev}" ZONE="${ZONE:-asia-southeast1-b}"
  vm() { gcloud compute ssh "$NAME" --project "$PROJECT" --zone "$ZONE" --tunnel-through-iap --quiet --command "$1" 2> >(grep -vE "NumPy|increasing_the_tcp|^WARNING: *$|^\s*$|private SSH key|Warning: Permanently added" >&2); }
  copy() { gcloud compute scp "$@" "$NAME:/tmp/" --project "$PROJECT" --zone "$ZONE" --tunnel-through-iap --quiet >/dev/null 2>&1 || { echo "copy failed" >&2; exit 1; }; }
  login_cmd() { echo "gcloud compute ssh $NAME --project $PROJECT --zone $ZONE --tunnel-through-iap -- -t sudo -iu dev"; }
else
  TARGET=hetzner
  export NAME="${NAME:-dev-hetzner}"
  # hcloud through mise, so a controller needs nothing installed; the token only in this command's environment.
  hc() { doppler run -p remote-dev -c dev --no-check-version -- mise exec hcloud@latest -- hcloud "$@"; }
  # The address, looked up once per run (HOST= skips the lookup).
  resolve_host() {
    [ -n "${HOST:-}" ] && return
    HOST=$(hc server ip "$NAME" 2>/dev/null) && [ -n "$HOST" ] ||
      { echo "no Hetzner server named $NAME (create it: rebuild.sh create)" >&2; exit 1; }
  }
  # Host keys change when a server is recreated: accept a new one only for an address we haven't seen.
  SSH_OPTS=(-o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR)
  vm() { resolve_host; ssh "${SSH_OPTS[@]}" "root@$HOST" "$1"; }
  copy() { resolve_host; scp -q "${SSH_OPTS[@]}" "$@" "root@$HOST:/tmp/" || { echo "copy failed" >&2; exit 1; }; }
  login_cmd() { resolve_host; echo "ssh -t root@$HOST sudo -iu dev"; }
fi
