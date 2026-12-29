/**
 * Memory in reserve on every server Polaris manages.
 *
 * A machine with no swap has nothing between "full" and "processes are being ended",
 * and most cloud machines ship without any. Each one gets a file for it, half its
 * memory and 4 GB at most, used only once memory runs short - enough for the overload
 * guard to act while the machine still answers. It is never made where there is swap
 * already, where the disk has less than 10 GB to spare besides, or on a file system
 * it is not safe on. A machine that dies in a kernel panic restarts by itself.
 *
 * Server-only.
 */

import { upkeep } from "./upkeep";
import { parseReserve } from "./report";

export const RESERVE_SCRIPTS = {
    "reserve-on": `D=/var/lib/polaris; F=$D/reserve.swap; C=/etc/sysctl.d/90-polaris-reserve.conf; total=$(awk '/^SwapTotal:/{print $2}' /proc/meminfo); mem=$(awk '/^MemTotal:/{print $2}' /proc/meminfo); if [ "$(cat /proc/sys/kernel/panic 2>/dev/null)" = 0 ]; then mkdir -p /etc/sysctl.d && echo 'kernel.panic = 10' > $C && sysctl -q -w kernel.panic=10 >/dev/null 2>&1; fi; if grep -qs "^$F " /proc/swaps; then echo "POLARIS_RESERVE=own $((total/1024))"; exit 0; fi; if [ "\${total:-0}" -gt 0 ] || grep -Eqs '^[^#[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+swap[[:space:]]' /etc/fstab; then echo "POLARIS_RESERVE=other $((\${total:-0}/1024))"; exit 0; fi; size=$((mem/2048)); [ $size -lt 1024 ] && size=1024; [ $size -gt 4096 ] && size=4096; mkdir -p $D || { echo 'POLARIS_RESERVE=unsupported 0'; exit 0; }; case $(stat -f -c %T $D 2>/dev/null) in ext2/ext3|xfs) ;; *) echo 'POLARIS_RESERVE=unsupported 0'; exit 0 ;; esac; free=$(df -Pm $D | awk 'NR==2{print $4}'); [ "\${free:-0}" -ge $((size+10240)) ] || { echo 'POLARIS_RESERVE=no-room 0'; exit 0; }; umask 077; rm -f $F; slow='nice -n 19'; command -v ionice >/dev/null 2>&1 && slow="$slow ionice -c3"; if $slow dd if=/dev/zero of=$F bs=1M count=$size conv=fsync 2>/dev/null && { chcon -t swapfile_t $F 2>/dev/null || true; } && mkswap $F >/dev/null 2>&1 && swapon $F 2>/dev/null; then [ -n "$(tail -c1 /etc/fstab 2>/dev/null)" ] && echo >> /etc/fstab; echo "$F none swap sw,nofail 0 0" >> /etc/fstab; echo 'vm.swappiness = 10' >> $C; sysctl -q -w vm.swappiness=10 >/dev/null 2>&1; echo "POLARIS_RESERVE=own $size"; else rm -f $F; echo 'POLARIS_RESERVE=unsupported 0'; fi`,
    "reserve-off": `D=/var/lib/polaris; F=$D/reserve.swap; C=/etc/sysctl.d/90-polaris-reserve.conf; if grep -qs "^$F " /proc/swaps; then used=$(awk -v f=$F '$1==f{print $4}' /proc/swaps); left=$(awk '/^MemAvailable:/{print $2}' /proc/meminfo); if [ "\${left:-0}" -le $((\${used:-0}+262144)) ] || ! swapoff $F 2>/dev/null; then echo 'POLARIS_RESERVE=in-use 0'; exit 0; fi; fi; [ -f $F ] && sed -i "\\|^$F |d" /etc/fstab; rm -f $F; [ -f $C ] && sed -i '/^vm.swappiness/d' $C; echo 'POLARIS_RESERVE=off 0'`
} as const;
export const reserve = upkeep({
    key: "servers.reserve",
    what: "memory reserve",
    on: "reserve-on",
    off: "reserve-off",
    scripts: RESERVE_SCRIPTS,
    parse: parseReserve
});
