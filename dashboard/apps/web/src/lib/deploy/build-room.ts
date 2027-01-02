/**
 * The room a build gets on a machine, so building never starves what runs there.
 *
 * The engine's builder ignores `--memory` and `--cpu-quota`, but it does run its steps
 * under the control group it is told to. So one group is kept for every build on the
 * machine: it gives way to the services whenever both want the processor or the disk,
 * and it can never take the last of the memory. A service with limits of its own gets a
 * group inside that one.
 *
 * The script runs just before a build, in a container that sees the machine's groups and
 * nothing else of it. It prints `POLARIS_BUILD=<group>`; nothing when a limit could not
 * be set, and then the build runs without one rather than not at all.
 *
 * The daemon carries the same script (`crates/polaris-hostd/src/build_room.rs`).
 */

import { quoteArg, quoteArgv, type BuildLimits } from "@polaris/deploy";

export const ROOM_SCRIPT = `c=/cg; s=polaris-build.slice; n=$1; q=$2; m=$3; ok=1; put() { echo "$1" > "$2"; }; all=$(awk '/^MemTotal:/{printf "%.0f", $2*870}' /proc/meminfo); if [ -f $c/cgroup.controllers ]; then p=$c/$s; d=$p/$n; mkdir -p $d || exit 0; for k in cpu memory io; do put +$k $c/cgroup.subtree_control; put +$k $p/cgroup.subtree_control; done; put 20 $p/cpu.weight; put 'default 20' $p/io.weight; put $all $p/memory.max; if [ $q -gt 0 ]; then put "$((q*1000)) 100000" $d/cpu.max || ok=0; else put 'max 100000' $d/cpu.max; fi; if [ $m -gt 0 ]; then put $((m*1048576)) $d/memory.max || ok=0; put 0 $d/memory.swap.max; else put max $d/memory.max; put max $d/memory.swap.max; fi; elif [ -d $c/memory ] && [ -d $c/cpu ]; then mkdir -p $c/memory/$s/$n $c/cpu/$s/$n || exit 0; put 205 $c/cpu/$s/cpu.shares; put $all $c/memory/$s/memory.limit_in_bytes; d=$c/cpu/$s/$n; if [ $q -gt 0 ]; then put 100000 $d/cpu.cfs_period_us; put $((q*1000)) $d/cpu.cfs_quota_us || ok=0; else put -1 $d/cpu.cfs_quota_us; fi; d=$c/memory/$s/$n; if [ $m -gt 0 ]; then put $((m*1048576)) $d/memory.limit_in_bytes || ok=0; else put -1 $d/memory.limit_in_bytes; fi; else exit 0; fi; [ $ok = 1 ] && echo "POLARIS_BUILD=$s/$n"; exit 0`;

/** The daemon's `TOOLS_IMAGE`. */
const TOOLS_IMAGE =
    "alpine:3.22@sha256:5291449c3df73caf6ed85e649dec1b9e818b39a5d8c871e97afc13e9cd5e8fa8";

/** The group of builds with no limits of their own. */
const SHARED_ROOM = "any";

/** Said in the build's output when its limits could not be put on. */
export const NO_ROOM =
    "This server could not limit the build's CPU and memory: it runs without limits.";

const GROUP = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** A build's group, its processor share in hundredths of a core and its megabytes, 0 for
 *  no limit: the script's words, and what the daemon is sent joined by colons. */
export function roomWords(limits: BuildLimits | undefined): [string, string, string] {
    if (!limits) return [SHARED_ROOM, "0", "0"];
    if (!GROUP.test(limits.group)) throw new Error("invalid build group");
    return [
        limits.group,
        String(Math.round((limits.cpus ?? 0) * 100)),
        String(Math.round(limits.memoryMb ?? 0))
    ];
}

/**
 * Lines for a server over SSH that leave `$room` with the group to build under, empty
 * when there is none, and `$old` with the flags an engine without the current builder
 * takes instead. The build's own input is left alone.
 */
export function roomLines(limits: BuildLimits | undefined): string[] {
    const [group, cpu, memory] = roomWords(limits);
    const words = quoteArgv([
        ...["docker", "run", "--rm", "--privileged", "--network", "none"],
        ...["-v", "/sys/fs/cgroup:/cg", TOOLS_IMAGE],
        ...["/bin/sh", "-c", ROOM_SCRIPT, "polaris", group, cpu, memory]
    ]);
    const old = [
        ...(memory === "0" ? [] : [`--memory ${memory}m --memory-swap ${memory}m`]),
        ...(cpu === "0" ? [] : [`--cpu-period 100000 --cpu-quota ${Number(cpu) * 1000}`])
    ].join(" ");
    return [
        "room=; old=",
        "if docker buildx version </dev/null >/dev/null 2>&1; then",
        `room=$(timeout 90 ${words} </dev/null 2>/dev/null | sed -n 's/^POLARIS_BUILD=//p') || room=`,
        ...(limits ? [`[ -n "$room" ] || echo ${quoteArg(NO_ROOM)}`] : []),
        ...(old ? ["else", `old=${quoteArg(old)}`] : []),
        "fi"
    ];
}

const SHIM = [
    "#!/bin/sh",
    'if [ "$1" = build ]; then shift; exec "$POLARIS_DOCKER" build --cgroup-parent "$POLARIS_BUILD_ROOM" "$@"; fi',
    'exec "$POLARIS_DOCKER" "$@"'
];

/** Lines that put a `docker` before the real one which builds under `$room`, for a
 *  builder that calls the engine itself. `dir` is a shell word for an empty directory. */
export function shimLines(dir: string): string[] {
    return [
        'if [ -n "$room" ]; then',
        "POLARIS_DOCKER=$(command -v docker); POLARIS_BUILD_ROOM=$room; export POLARIS_DOCKER POLARIS_BUILD_ROOM",
        `printf '%s\\n' ${SHIM.map(quoteArg).join(" ")} > ${dir}/docker`,
        `chmod +x ${dir}/docker; PATH=${dir}:$PATH; export PATH`,
        "fi"
    ];
}
