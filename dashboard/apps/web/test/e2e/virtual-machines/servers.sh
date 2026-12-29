#!/bin/sh
# Two real Incus servers on one Linux machine with KVM, each in a container of
# its own, for run.ts. The tokens are for servers that are gone with the
# machine. Usage: servers.sh <directory for the results>
set -eu
OUT=$1
mkdir -p "$OUT"

add_incus() {
    "$@" sh -c 'set -e
        export DEBIAN_FRONTEND=noninteractive
        apt-get update -q
        apt-get install -yq curl ca-certificates
        mkdir -p /etc/apt/keyrings
        curl -fsSL --retry 5 https://pkgs.zabbly.com/key.asc -o /etc/apt/keyrings/zabbly.asc
        . /etc/os-release
        echo "deb [signed-by=/etc/apt/keyrings/zabbly.asc] https://pkgs.zabbly.com/incus/stable $VERSION_CODENAME main" > /etc/apt/sources.list.d/zabbly-incus.list
        apt-get update -q
        apt-get install -yq incus'
}

add_incus sudo
sudo incus admin init --auto
# Docker drops everything it does not know, these containers' bridge included.
sudo iptables -P FORWARD ACCEPT

openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:secp384r1 -nodes -days 2 \
    -subj "/CN=polaris" -keyout "$OUT/client.key" -out "$OUT/client.crt" 2>/dev/null

for name in one two old; do
    sudo incus launch images:ubuntu/24.04 "$name" -c security.nesting=true -c security.privileged=true
    for device in kvm vsock vhost-vsock vhost-net; do
        [ -e "/dev/$device" ] || sudo modprobe "$(echo "$device" | tr - _)" || true
        sudo incus config device add "$name" "$device" unix-char source="/dev/$device" path="/dev/$device"
    done
    i=0
    until sudo incus exec "$name" -- getent hosts pkgs.zabbly.com >/dev/null; do
        i=$((i + 1))
        [ "$i" -lt 60 ] || { echo "$name has no network"; exit 1; }
        sleep 1
    done
    if [ "$name" = old ]; then
        # The distribution's own, with a machine on it, for the update.
        sudo incus exec old -- sh -c 'apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -yq incus && incus admin init --auto'
        sudo incus exec old -- incus launch images:alpine/edge keeps-running
        continue
    fi
    add_incus sudo incus exec "$name" --
    sudo incus exec "$name" -- incus admin init --auto
    sudo incus exec "$name" -- incus config set core.https_address :8443
    sudo incus exec "$name" -- incus config trust add polaris --quiet > "$OUT/$name.token"
    sudo incus list "$name" -c 4 -f csv | tr -d '"' | grep -oE '[0-9.]+ \(eth0\)' | cut -d' ' -f1 > "$OUT/$name.address"
    sudo incus exec "$name" -- incus version
done
