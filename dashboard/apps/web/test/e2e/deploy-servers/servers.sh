#!/bin/sh
# Two real Linux servers on one machine, each a system container with SSH and nothing
# else, for moves.e2e.ts: Polaris installs Docker and its edge on them itself. The key
# is for servers that are gone with the machine. Usage: servers.sh <directory>
set -eu
OUT=$1
mkdir -p "$OUT"
[ -f "$OUT/key" ] || ssh-keygen -q -t ed25519 -N "" -f "$OUT/key"

sudo apt-get update -q
sudo DEBIAN_FRONTEND=noninteractive apt-get install -yq incus
sudo incus admin init --auto
# The runner's own Docker drops everything it does not know.
sudo iptables -P FORWARD ACCEPT
# Loaded by nobody inside a container.
sudo modprobe -a wireguard overlay br_netfilter ip_tables ip6_tables

for name in one two; do
    sudo incus launch images:ubuntu/24.04 "$name" -c security.nesting=true \
        -c security.privileged=true -c raw.lxc=lxc.apparmor.profile=unconfined
    i=0
    until sudo incus exec "$name" -- getent hosts archive.ubuntu.com >/dev/null; do
        i=$((i + 1))
        [ "$i" -lt 60 ] || { echo "$name has no network"; exit 1; }
        sleep 1
    done
    sudo incus exec "$name" -- sh -c 'apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -yq openssh-server curl ca-certificates && mkdir -p -m 700 /root/.ssh && systemctl enable --now ssh'
    sudo incus file push "$OUT/key.pub" "$name/root/.ssh/authorized_keys" --uid 0 --gid 0 --mode 600
    sudo incus list "$name" -c 4 -f csv | tr -d '"' | grep -oE '[0-9.]+ \(eth0\)' | cut -d' ' -f1 > "$OUT/$name.address"
    echo "$name is ready"
done
