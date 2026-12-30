/**
 * Restart a machine with every file system checked and mended before it is used.
 *
 * A mounted file system cannot be mended, and the check a machine makes by itself at
 * start stops to ask somebody at the keyboard when it finds real damage. This asks for
 * the full check, with every repair answered yes, for one start only: the service it
 * leaves takes the request out again once the machine is back.
 */

export const DISK_REPAIR_SCRIPT = `C=/etc/default/grub.d/99-polaris-disk-repair.cfg; U=/etc/systemd/system/polaris-disk-repaired.service; say() { echo "POLARIS_DISK_REPAIR=$1"; exit 0; }; undo() { rm -f $C $U; systemctl daemon-reload; update-grub >/dev/null 2>&1; say "$1"; }; [ -d /run/systemd/system ] || say unsupported; mkdir -p /etc/default/grub.d 2>/dev/null && : > $C 2>/dev/null || say read-only; { command -v update-grub && command -v e2fsck; } >/dev/null 2>&1 || { rm -f $C; say unsupported; }; echo 'GRUB_CMDLINE_LINUX_DEFAULT="$GRUB_CMDLINE_LINUX_DEFAULT fsck.mode=force fsck.repair=yes"' > $C; printf '%s\\n' '[Unit]' 'Description=Finish the disk repair' 'ConditionKernelCommandLine=fsck.repair=yes' '' '[Service]' 'Type=oneshot' "ExecStart=/bin/sh -c 'rm -f $C; update-grub; systemctl disable polaris-disk-repaired.service; rm -f $U'" '' '[Install]' 'WantedBy=multi-user.target' > $U || undo read-only; systemctl daemon-reload; systemctl enable -q polaris-disk-repaired.service 2>/dev/null || undo unsupported; update-grub >/dev/null 2>&1 && grep -qs 'fsck.repair=yes' /boot/grub/grub.cfg || undo unsupported; shutdown -r +1 'Polaris: restarting in a minute to repair the disk' >/dev/null 2>&1 && say scheduled; undo unsupported`;
