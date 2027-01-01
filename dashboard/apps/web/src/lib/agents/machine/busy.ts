/**
 * Whether something is still going on inside a machine that is about to pause:
 * somebody watching its terminal, or a command the agent left running in the
 * background. Pausing freezes both. Pure but for nothing: the script is run by
 * the caller, and what it printed is read here.
 */

/** Printed by the machine: who is attached, the terminal's own processes, this
 *  probe's process, then one `pid ppid command` line per process. */
export const BUSY_PROBE = [
    "echo \"self $$\"",
    "tmux list-clients -F '#{client_pid}' 2>/dev/null | sed 's/^/client /'",
    "tmux list-panes -a -F '#{pane_pid}' 2>/dev/null | sed 's/^/pane /'",
    "for d in /proc/[0-9]*; do",
    "  p=${d#/proc/}",
    "  pp=$(sed -n 's/^PPid:[[:space:]]*//p' \"$d/status\" 2>/dev/null)",
    "  c=$(tr '\\000\\n' '  ' < \"$d/cmdline\" 2>/dev/null | cut -c1-300)",
    "  [ -n \"$c\" ] && echo \"proc $p $pp $c\"",
    "done"
].join("\n");

interface Process {
    readonly ppid: number;
    readonly command: string;
}

const SHELL = /^(?:\S*\/)?(?:ba|z|da)?sh$/;

function isShell(command: string): boolean {
    return SHELL.test(command.split(" ")[0] ?? "");
}

/** A shell running one command, which is what a background task is. */
function isCommandShell(command: string): boolean {
    return isShell(command) && /\s-[a-z]*c\s/.test(command);
}

export type Busy = "terminal" | "background" | null;

/**
 * A command shell counts when a program other than a shell started it (the
 * agent, a package script) somewhere under a terminal or a command run into the
 * machine. The machine's own boot script, under its first process, does not.
 */
export function readBusy(output: string): Busy {
    const processes = new Map<number, Process>();
    const panes = new Set<number>();
    let self = 0;
    for (const line of output.split("\n")) {
        const [kind, first = "", second = "", ...rest] = line.trim().split(/\s+/);
        if (kind === "client" && first) return "terminal";
        if (kind === "self") self = Number(first);
        if (kind === "pane") panes.add(Number(first));
        if (kind === "proc")
            processes.set(Number(first), { ppid: Number(second), command: rest.join(" ") });
    }
    for (const [pid, process] of processes) {
        if (!isCommandShell(process.command) || /mcp/i.test(process.command)) continue;
        let program = false;
        let current = pid;
        // Bounded: a process table cannot be deeper than it is long.
        for (let step = 0; step < processes.size; step++) {
            const entry = processes.get(current);
            if (!entry) break;
            const root = panes.has(current) || (entry.ppid === 0 && current !== 1);
            if (current !== pid && !isShell(entry.command)) program = true;
            if (current === self) break;
            if (root) {
                if (program) return "background";
                break;
            }
            current = entry.ppid;
        }
    }
    return null;
}
