#!/usr/bin/env bash
# atm10-plc webapp: create a Debian 13 LXC on a Proxmox VE host and install the webapp in it.
# Run in the Proxmox host's shell (as root):
#
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/VLDG2712/atm10-plc/main/webapp/deploy/proxmox-lxc.sh)"
#
# Defaults can be changed with environment variables, e.g.
#   CTID=150 IP=192.168.1.50/24 GW=192.168.1.1 STORAGE=local-zfs bash -c "$(curl -fsSL ...)"
#
#   CTID       container id (default: next free)     HOSTNAME   atm10-plc
#   STORAGE    disk storage (local-lvm)               TSTORAGE   template storage (local)
#   BRIDGE     network bridge (vmbr0)                 IP / GW    dhcp, or 192.168.1.50/24 + gateway
#   CORES 1    RAM 1024 (MB)   SWAP 512   DISK 6 (GB) REF        branch or tag to install (main)
#
# Update later from the host:  pct exec <CTID> -- atm10-plc-webapp
set -euo pipefail

CTID=${CTID:-}
CT_HOSTNAME=${HOSTNAME_CT:-${CT_NAME:-atm10-plc}}
STORAGE=${STORAGE:-local-lvm}
TSTORAGE=${TSTORAGE:-local}
BRIDGE=${BRIDGE:-vmbr0}
IP=${IP:-dhcp}
GW=${GW:-}
CORES=${CORES:-1}
RAM=${RAM:-1024}
SWAP=${SWAP:-512}
DISK=${DISK:-6}
REF=${REF:-main}
RAW=https://raw.githubusercontent.com/VLDG2712/atm10-plc/$REF/webapp/deploy/install.sh

say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root on the Proxmox host"
command -v pct >/dev/null && command -v pveam >/dev/null || die "pct/pveam not found: run this on a Proxmox VE host"
[ -n "$CTID" ] || CTID=$(pvesh get /cluster/nextid)
pct status "$CTID" >/dev/null 2>&1 && die "container $CTID already exists (set CTID=...)"

say "looking for the Debian 13 template"
pveam update >/dev/null || true
TEMPLATE=$(pveam available --section system | awk '/debian-13-standard/ {print $2}' | sort -V | tail -1)
[ -n "$TEMPLATE" ] || die "no debian-13-standard template offered by pveam"
if ! pveam list "$TSTORAGE" | grep -q "$TEMPLATE"; then
  say "downloading $TEMPLATE to $TSTORAGE"
  pveam download "$TSTORAGE" "$TEMPLATE" >/dev/null
fi

NET="name=eth0,bridge=$BRIDGE,ip=$IP"
[ -n "$GW" ] && NET="$NET,gw=$GW"
say "creating container $CTID ($CT_HOSTNAME: $CORES core, $RAM MB, $DISK GB on $STORAGE, $IP)"
pct create "$CTID" "$TSTORAGE:vztmpl/$TEMPLATE" \
  --hostname "$CT_HOSTNAME" --cores "$CORES" --memory "$RAM" --swap "$SWAP" \
  --rootfs "$STORAGE:$DISK" --net0 "$NET" --unprivileged 1 --features nesting=1 \
  --onboot 1 --ostype debian --description "atm10-plc webapp (control room for CC:Tweaked PLCs)" >/dev/null
pct start "$CTID"

say "waiting for the network"
for _ in $(seq 1 60); do
  pct exec "$CTID" -- getent hosts raw.githubusercontent.com >/dev/null 2>&1 && break
  sleep 1
done
pct exec "$CTID" -- getent hosts raw.githubusercontent.com >/dev/null 2>&1 || die "container $CTID has no network/DNS"

say "installing the webapp inside the container"
pct exec "$CTID" -- bash -c "apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl ca-certificates >/dev/null"
pct exec "$CTID" -- bash -c "curl -fsSL '$RAW' | REF='$REF' bash"

say "done. Container $CTID; update with: pct exec $CTID -- atm10-plc-webapp"
