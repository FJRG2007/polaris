# A pretend machine for `lib/registries/mirror-script.ts`: its own root folder, and an
# engine that reads its settings file when it is sent a HUP. Nothing real is touched.
#
#   mirror-machine.sh <script> <folder> <case>
#
# Prints what the script said, then the settings file and what the engine ended with.
set -u
script=$1; M=$2; case=$3
W=https://mirror.example.com
R=$M/root; B=$M/bin
rm -rf "$M"; mkdir -p "$R/etc/docker" "$R/var/lib/polaris" "$B"
F=$R/etc/docker/daemon.json
# The names the script looks for.
cat > "$B/pidof" <<'E'
#!/bin/sh
cat "$MACHINE/pid" 2>/dev/null
E
cat > "$B/readlink" <<'E'
#!/bin/sh
if [ -e "$MACHINE/inside" ] && [ "$1" != /proc/1/ns/mnt ]; then echo other; else echo same; fi
E
cat > "$B/chroot" <<'E'
#!/bin/sh
shift
case "$1 $2" in
"dockerd --validate")
    [ -e "$MACHINE/old-engine" ] && { echo 'unknown flag: --validate'; exit 125; }
    ! grep -q bad-key "$MACHINE/root$4" ;;
"docker info") cat "$MACHINE/live" ;;
esac
E
chmod +x "$B"/*
export MACHINE=$M PATH=$B:$PATH
cat > "$M/engine" <<'E'
#!/bin/bash
read_it() { echo hup >> "$MACHINE/hups"; [ -e "$MACHINE/deaf" ] || jq -c '(."registry-mirrors" // []) | map(rtrimstr("/") + "/")' "$MACHINE/root/etc/docker/daemon.json" > "$MACHINE/live.new" 2>/dev/null && mv "$MACHINE/live.new" "$MACHINE/live"; }
trap read_it HUP
while :; do sleep 0.1; done
E
echo null > "$M/live"; : > "$M/hups"
start() { bash "$M/engine" "$@" > /dev/null 2>&1 & echo $! > "$M/pid"; sleep 0.3; }
run() { sh -c "$(sed "s#^H=/host#H=$R#" "$script")" polaris "$@"; }

case $case in
new) start; run $W; run $W ;;
keeps) echo '{"log-driver":"local","registry-mirrors":["https://own.example.com/"]}' > "$F"; echo '["https://own.example.com/"]' > "$M/live"; start; run $W ;;
off) echo '{"log-driver":"local","registry-mirrors":["https://own.example.com/"]}' > "$F"; start; run $W; run ;;
changed) start; run https://first.example.com; run $W ;;
untouched) echo '{"log-driver":"local"}' > "$F"; start; run ;;
already) echo '{"registry-mirrors":["https://mirror.example.com"]}' > "$F"; echo '["https://mirror.example.com/"]' > "$M/live"; start; run $W; run ;;
invalid) echo '{"bad-key":1}' > "$F"; start; run $W ;;
broken) echo '{ // a note' > "$F"; start; run $W ;;
link) echo '{}' > "$M/elsewhere"; ln -s "$M/elsewhere" "$F"; start; run $W ;;
flags) start --registry-mirror=https://x.example.com; run $W ;;
inside) touch "$M/inside"; start; run $W ;;
none) run $W ;;
deaf) echo '{"log-driver":"local"}' > "$F"; touch "$M/deaf"; start; run $W ;;
old-engine) touch "$M/old-engine"; start; run $W ;;
esac
# The engine hears a HUP between two of its naps: let the last one be heard.
sleep 0.5
[ -e "$M/pid" ] && kill "$(cat "$M/pid")"
echo "file=$(jq -c . "$F" 2>/dev/null)"
echo "live=$(cat "$M/live")"
echo "hups=$(wc -l < "$M/hups" | tr -d ' ')"
echo "left=$(ls "$R/etc/docker" | tr '\n' ' ')"
echo "kept=$(cat "$R/var/lib/polaris/registry-mirrors.json" 2>/dev/null)"
