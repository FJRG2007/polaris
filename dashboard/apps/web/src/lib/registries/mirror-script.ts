/**
 * Puts the Docker Hub mirror on a machine, or takes it away again.
 *
 * Only the engine's list of mirrors is touched. One that was already there stays, and
 * what Polaris added is written down apart, so taking it away never takes anybody
 * else's. The engine checks the file before it is used, reads it without restarting -
 * no container notices - and is asked afterwards what it has; when that is not what
 * was wanted, the file goes back to how it was.
 *
 * Prints `POLARIS_MIRROR=on|off|unsupported|refused`. An engine inside a container or a
 * sandboxed package, one told its settings on its command line, and a settings file that
 * is a link or not plain JSON are "unsupported": writing there could keep the engine
 * from starting again. Prints nothing when `jq` could not be fetched, which is tried
 * again later.
 *
 * The daemon carries the same script (`crates/polaris-hostd/src/host_security.rs`).
 */
export const MIRROR_SCRIPT = `H=/host; F=$H/etc/docker/daemon.json; K=$H/var/lib/polaris/registry-mirrors.json; T=$F.polaris; O=$F.polaris-old; say() { rm -f $T $O; echo "POLARIS_MIRROR=$1"; exit 0; }; p=; for q in $(pidof dockerd); do [ "$(readlink /proc/$q/ns/mnt)" = "$(readlink /proc/1/ns/mnt)" ] && p=$q && break; done; [ -n "$p" ] || say unsupported; tr '\\0' '\\n' < /proc/$p/cmdline | grep -Eq '^--?(registry-mirror|config-file)(=|$)' && say unsupported; [ -L $F ] && say unsupported; [ $# -eq 0 ] && [ ! -s $K ] && say off; command -v jq >/dev/null 2>&1 || apk add --no-cache --quiet jq >/dev/null 2>&1 || exit 20; old='{}'; if [ -s $F ]; then old=$(jq -cse 'select(length == 1) | .[0] | select(type == "object")' $F 2>/dev/null) || say unsupported; fi; mine=$(jq -ce 'select(type == "array")' $K 2>/dev/null) || mine='[]'; own=$(printf '%s' "$old" | jq -c --argjson mine "$mine" '((."registry-mirrors" // []) | map(rtrimstr("/"))) - $mine') || say unsupported; next=$(printf '%s' "$old" | jq -c --argjson own "$own" '($own + ($ARGS.positional - $own)) as $all | if ($all | length) > 0 then ."registry-mirrors" = $all else del(."registry-mirrors") end' --args "$@") || say refused; kept=$(jq -nc --argjson own "$own" '$ARGS.positional - $own' --args "$@") || say refused; want=$(printf '%s' "$next" | jq -c '(."registry-mirrors" // []) | unique'); settled() { [ "$(timeout 20 chroot $H docker info -f '{{json .RegistryConfig.Mirrors}}' 2>/dev/null | jq -c '(. // []) | map(rtrimstr("/")) | unique' 2>/dev/null)" = "$want" ]; }; finish() { mkdir -p \${K%/*}; if [ "$kept" = '[]' ]; then rm -f $K; else printf '%s' "$kept" > $K; fi; if [ $# -gt 0 ]; then say on; else say off; fi; }; [ "$next" = "$old" ] && settled && finish "$@"; mkdir -p \${F%/*} || say refused; if [ -e $F ]; then cp -p $F $O && cp -p $F $T || say refused; fi; printf '%s' "$next" | jq --indent 4 . > $T || say refused; if ! v=$(chroot $H dockerd --validate --config-file /etc/docker/daemon.json.polaris 2>&1); then case $v in *'unknown flag'*) ;; *) say refused ;; esac; fi; mv -f $T $F || say refused; kill -HUP $p; n=0; while [ $n -lt 10 ]; do settled && finish "$@"; sleep 1; n=$((n + 1)); done; if [ -e $O ]; then mv -f $O $F; else rm -f $F; fi; kill -HUP $p; say refused`;
