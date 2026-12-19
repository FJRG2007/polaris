/**
 * What a server is asked over SSH to learn how its disks are doing: the same
 * kinds of evidence the host daemon reads for this machine (the drive's own
 * health report where `smartctl` is installed, the kernel's I/O errors, each
 * filesystem's error count), from tools every Linux has.
 *
 * Prints `dh_*` lines and never fails: what could not be read is not printed.
 * `report.ts` reads them.
 */

/** The words of a kernel line that mean a disk or its filesystem is in trouble.
 *  Mirrors `is_disk_trouble` in `crates/polaris-hostd/src/disk_health.rs`. */
export const KERNEL_TROUBLE_PATTERN =
    "critical medium error|medium error|unrecovered read error|buffer i/o error|blk_update_request: i/o error|i/o error, dev |remounting filesystem read-only|ext4-fs error|xfs_do_force_shutdown|xfs: log i/o error|btrfs: error|failed command: (read|write)|exception emask|hard resetting link|nvme.*(i/o error|timeout|controller is down|resetting controller|controller reset|abort)";

/** Kernel lines about a device that holds no data (a loop image, an optical
 *  drive), dropped like `names_a_device_without_data` does in the host daemon. */
export const NOT_A_DISK_PATTERN = "(^|[^a-z0-9])dev(ice)? (loop|sr|ram|zram|nbd|fd)[0-9]";

export const DISK_HEALTH_SCRIPT = `S=; [ "$(id -u 2>/dev/null)" = 0 ] || { command -v sudo >/dev/null 2>&1 && S="sudo -n"; }
for d in /sys/block/*; do
[ -e "$d" ] || continue
n=$(basename "$d")
case "$n" in loop*|ram*|dm-*|zram*|md*|sr*|nbd*|fd*) continue ;; esac
[ "$(cat "$d/removable" 2>/dev/null)" = 1 ] && continue
printf 'dh_disk=%s\\t%s\\t%s\\n' "$n" "$(tr -d '\\t' < "$d/device/model" 2>/dev/null | tr -s ' ')" "$(cat "$d/size" 2>/dev/null)"
if command -v smartctl >/dev/null 2>&1; then
$S smartctl -H -A -i "/dev/$n" 2>/dev/null </dev/null | head -n 120 | while IFS= read -r l; do printf 'dh_smart=%s\\t%s\\n' "$n" "$l"; done
fi
done | head -n 2000
{ dmesg 2>/dev/null || $S dmesg 2>/dev/null || journalctl -k -n 3000 --no-pager 2>/dev/null; } | grep -iE '${KERNEL_TROUBLE_PATTERN}' | grep -viE '${NOT_A_DISK_PATTERN}' | tail -n 20 | while IFS= read -r l; do printf 'dh_kernel=%s\\n' "$l"; done
for f in /sys/fs/ext4/*/errors_count; do [ -r "$f" ] && printf 'dh_fserr=%s\\t%s\\n' "$(basename "$(dirname "$f")")" "$(cat "$f" 2>/dev/null)"; done
awk '$3 ~ /^(ext4|xfs|btrfs|f2fs)$/ && $4 ~ /(^|,)ro(,|$)/ { printf "dh_ro=%s\\t%s\\n", $2, $1 }' /proc/mounts 2>/dev/null | head -n 16
true`;
