#!/usr/bin/env bash
# Create the remote dev VM on Google Cloud. Replayable: safe to rerun; skips what exists.
#   PROJECT=<id> ./gcp-create.sh
# SSH is reachable only through Google's IAP tunnel (no public port 22); Tailscale is added by bootstrap.sh.
set -euo pipefail
: "${PROJECT:?set PROJECT}"
NAME="${NAME:-dev}"
ZONE="${ZONE:-asia-southeast1-b}"
MACHINE="${MACHINE:-e2-medium}"        # 2 vCPU (shared), 4 GB
DISK_GB="${DISK_GB:-50}"
g() { gcloud --project "$PROJECT" "$@"; }

# Firewall: drop the default open SSH/RDP rules, allow SSH from IAP only.
for r in default-allow-ssh default-allow-rdp; do
  g compute firewall-rules describe "$r" >/dev/null 2>&1 && g compute firewall-rules delete "$r" --quiet
done
g compute firewall-rules describe allow-ssh-from-iap >/dev/null 2>&1 ||
  g compute firewall-rules create allow-ssh-from-iap --network default --direction INGRESS \
    --allow tcp:22 --source-ranges 35.235.240.0/20

g compute instances describe "$NAME" --zone "$ZONE" >/dev/null 2>&1 ||
  g compute instances create "$NAME" --zone "$ZONE" --machine-type "$MACHINE" \
    --image-family ubuntu-2404-lts-amd64 --image-project ubuntu-os-cloud \
    --boot-disk-size "${DISK_GB}GB" --boot-disk-type pd-balanced \
    --metadata enable-oslogin=TRUE --shielded-secure-boot

g compute instances describe "$NAME" --zone "$ZONE" --format='value(name,status,networkInterfaces[0].accessConfigs[0].natIP)'
echo "Connect: gcloud compute ssh $NAME --project $PROJECT --zone $ZONE --tunnel-through-iap"
