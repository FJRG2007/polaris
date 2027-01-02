/**
 * Stops whatever holds a port on a session's machine: the sockets listening on
 * it are read from /proc, and the processes that have one open are told to end.
 * The first process of the machine and this script itself are left alone.
 */

/** Prints `stopped` or `none`. The port is a number, so nothing is quoted. */
export function stopPortScript(port: number): string {
    const hex = Math.trunc(port).toString(16).toUpperCase().padStart(4, "0");
    return [
        `inodes=$(cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk '$4 == "0A" && $2 ~ /:${hex}$/ { print $10 }')`,
        "found=none",
        "for dir in /proc/[0-9]*; do",
        "    pid=${dir#/proc/}",
        '    [ "$pid" -gt 1 ] && [ "$pid" != "$$" ] || continue',
        '    held=$(ls -l "$dir/fd" 2>/dev/null) || continue',
        "    for inode in $inodes; do",
        '        case $held in *"socket:[$inode]"*) kill "$pid" 2>/dev/null && found=stopped; break ;; esac',
        "    done",
        "done",
        "echo $found"
    ].join("\n");
}
