/**
 * The processes of a session's machine: the ones using the most memory, how
 * many were ended for lack of it, and ending one. Only a running container is
 * asked, so a paused machine is never woken by looking.
 *
 * A process is named by its id and the moment it started, so an id reused since
 * the list was read is never the one that gets stopped.
 *
 * Server-only.
 */

import { machineTarget } from "./pause";
import { inspectMachine } from "./engine";
import { runStaged } from "../session-exec";
import { EXEC_ROOT, readRuns, RUNS_SCRIPT, type SessionRun } from "../session-runs";
import { withContainerPorts } from "../session-ports";

/** Rows one read carries, which keeps the answer under what an exec returns. */
export const PROCESSES_MOST = 80;

export interface MachineProcess {
    readonly pid: number;
    readonly parent: number;
    /** Kernel clock ticks since boot: which process of this id it is. */
    readonly started: string;
    readonly memoryBytes: number;
    readonly command: string;
}

export interface MachineProcesses {
    readonly processes: readonly MachineProcess[];
    /** Ended by the kernel for lack of memory; null where it cannot be read. */
    readonly outOfMemory: number | null;
    /** Commands a program ran here (the API, the MCP tools), newest first. */
    readonly runs?: readonly SessionRun[];
}

export const LIST_SCRIPT = [
    `echo "oom $( (cat /sys/fs/cgroup/memory.events || cat /sys/fs/cgroup/memory/memory.oom_control) 2>/dev/null | sed -n 's/^oom_kill //p' | head -n 1)"`,
    "self=$$",
    "for d in /proc/[0-9]*; do",
    "  p=${d#/proc/}",
    '  [ "$p" = "$self" ] && continue',
    '  s=$(cat "$d/stat" 2>/dev/null) || continue',
    '  set -- ${s##*") "}',
    "  parent=$2 started=${20}",
    '  [ "$parent" = "$self" ] && continue',
    `  rss=$(sed -n 's/^VmRSS:[^0-9]*\\([0-9]*\\).*/\\1/p' "$d/status" 2>/dev/null)`,
    `  c=$(tr '\\000\\n\\t' '   ' < "$d/cmdline" 2>/dev/null | cut -c1-120)`,
    '  [ -n "$c" ] && echo "proc $p $parent $started ${rss:-0} $c"',
    `done | sort -k5,5 -rn | head -n ${PROCESSES_MOST}`
].join("\n");

/** Asked to end, then ended if it is still the same process two seconds on. */
export function stopScript(pid: number, started: string): string {
    if (!Number.isInteger(pid) || pid < 2 || !/^\d+$/.test(started))
        throw new Error("not a process");
    return [
        `same() { s=$(cat /proc/${pid}/stat 2>/dev/null) || return 1; set -- \${s##*") "}; [ "\${20}" = "${started}" ] && [ "$1" != Z ]; }`,
        "same || { echo gone; exit 0; }",
        `kill -TERM ${pid} 2>/dev/null || { echo refused; exit 0; }`,
        "sleep 2",
        `same && kill -KILL ${pid} 2>/dev/null`,
        "echo done"
    ].join("\n");
}

/** What `LIST_SCRIPT` printed. Pure. */
export function readProcesses(output: string): MachineProcesses {
    const processes: MachineProcess[] = [];
    let outOfMemory: number | null = null;
    for (const line of output.split("\n")) {
        const oom = /^oom (\d+)$/.exec(line.trim());
        if (oom) outOfMemory = Number(oom[1]);
        const row = /^proc (\d+) (\d+) (\d+) (\d+) (.+)$/.exec(line.trim());
        if (!row) continue;
        processes.push({
            pid: Number(row[1]),
            parent: Number(row[2]),
            started: row[3]!,
            memoryBytes: Number(row[4]) * 1024,
            command: row[5]!
        });
    }
    return { processes, outOfMemory };
}

/** What the script printed, or null when there is no running container. */
export async function inMachine(sessionId: string, script: string): Promise<string | null> {
    const target = await machineTarget(sessionId);
    if (!target) return null;
    const seen = await inspectMachine(target.hostId, target.name);
    if (seen?.state !== "running") return null;
    const ran = await withContainerPorts(target.hostId, (ports) =>
        runStaged(ports, target.name, script)
    );
    return ran.output;
}

export async function listProcesses(sessionId: string): Promise<MachineProcesses | null> {
    const output = await inMachine(sessionId, LIST_SCRIPT);
    if (output === null) return null;
    // Their own read: together they could pass what one exec returns.
    const runs = await inMachine(sessionId, `set -- '${EXEC_ROOT}'\n${RUNS_SCRIPT}`);
    return { ...readProcesses(output), runs: readRuns(runs ?? "") };
}

export type StopRefusal = "gone" | "processRefused";

export async function stopProcess(
    sessionId: string,
    pid: number,
    started: string
): Promise<StopRefusal | null> {
    const output = await inMachine(sessionId, stopScript(pid, started));
    if (output === null) return "gone";
    // One already gone is stopped.
    return output.includes("refused") ? "processRefused" : null;
}
