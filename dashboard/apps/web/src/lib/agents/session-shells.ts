/**
 * The kept shells of a Code session: one tmux server beside the agent's own,
 * one tmux session per tab, named for the session and the tab's number. The
 * sidecar creates and attaches them (`shellBeside` in ws-server.mjs, which
 * names them the same way); these are the commands that list and end them,
 * run in the session's machine.
 */

const SOCKET = "polaris-shells";

/** The highest number a tab may carry, as the ticket accepts it. */
export const SHELL_NUMBER_MAX = 999;

/** Run as the account the shells belong to. `exec`, so the command leaves no
 *  shell behind that the idle check would read as work in the background. */
function asShellUser(command: string): string {
    return [
        `c='exec ${command}';`,
        'a="$POLARIS_RUNAS";',
        'if [ "$(id -u)" = 0 ] && [ -n "$a" ] && id "$a" >/dev/null 2>&1 && command -v su >/dev/null 2>&1; then',
        '  su -p "$a" -s /bin/sh -c "$c";',
        'else /bin/sh -c "$c"; fi'
    ].join(" ");
}

/** Prints `kept` where shells outlive their connection, then one name a shell. */
export function listShellsCommand(): string {
    return [
        "command -v tmux >/dev/null 2>&1 || exit 0;",
        "echo kept;",
        `${asShellUser(`tmux -L ${SOCKET} list-sessions -F "#{session_name}" 2>/dev/null`)};`,
        "true"
    ].join(" ");
}

export interface KeptShells {
    /** Whether this machine keeps shells at all. */
    readonly kept: boolean;
    /** The tab numbers with a shell running, lowest first. */
    readonly shells: readonly number[];
}

export function readShells(sessionId: string, output: string): KeptShells {
    const lines = output.split("\n").map((line) => line.trim());
    const prefix = `s${sessionId.slice(0, 8)}-`;
    const shells = lines
        .filter((line) => line.startsWith(prefix) && /^\d{1,3}$/.test(line.slice(prefix.length)))
        .map((line) => Number(line.slice(prefix.length)))
        .sort((a, b) => a - b);
    return { kept: lines.includes("kept"), shells };
}

/** One shell and what runs in it, ended. Quiet when it is already gone. */
export function endShellCommand(sessionId: string, shell: number): string {
    if (!Number.isInteger(shell) || shell < 0 || shell > SHELL_NUMBER_MAX)
        throw new Error("Not a shell number.");
    if (!/^[0-9a-f-]+$/i.test(sessionId)) throw new Error("Not a session id.");
    const name = `s${sessionId.slice(0, 8)}-${shell}`;
    return `${asShellUser(`tmux -L ${SOCKET} kill-session -t "=${name}" 2>/dev/null`)}; true`;
}

/** Every kept shell of the machine, ended: the session is. */
export function endShellsCommand(): string {
    return `${asShellUser(`tmux -L ${SOCKET} kill-server 2>/dev/null`)}; true`;
}
