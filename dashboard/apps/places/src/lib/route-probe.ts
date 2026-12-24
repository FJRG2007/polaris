/**
 * Measuring a camera route without touching the camera's stream.
 *
 * A camera gives one connection to its good stream and the relay already holds
 * it, so a probe that opened the stream to time it would be the probe knocking
 * the viewer off. What is timed instead is opening a TCP connection to the
 * camera's port from the machine the route runs through: whether that machine
 * can see the camera at all, and how far away it is. What the stream is doing on
 * the active route comes from the relay's own byte counters and from the player.
 *
 * From this machine that is a socket. From a server it is one SSH command that
 * knocks on every camera at once, over the connection Polaris already has to
 * that server, so a probe round costs one exec per server and leaves nothing
 * behind on it.
 *
 * Server-only.
 */

import { Socket } from "node:net";
import { host } from "@polaris/app-host";

/** How long one knock may take before the camera counts as not there. */
export const PROBE_TIMEOUT_MS = 2_000;

/** What one knock found: reached or not, and how long it took. */
export interface Knock {
    readonly ok: boolean;
    readonly latencyMs: number | null;
}

export interface ProbeTarget {
    readonly key: string;
    readonly address: string;
    readonly port: number;
}

/**
 * Whether an address can go into a shell command as it is.
 *
 * A camera's address is typed by a person, and the server probe is a command
 * line. Only an IPv4 address or a host name passes - letters, digits, dots and
 * hyphens - so nothing typed can ever be anything but an address there.
 */
export function probeableAddress(address: string): boolean {
    return /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,252})$/.test(address) && !address.includes("..");
}

function probeablePort(port: number): boolean {
    return Number.isInteger(port) && port > 0 && port < 65_536;
}

/** Knock on a camera from this machine. */
export function knockLocal(
    address: string,
    port: number,
    timeoutMs = PROBE_TIMEOUT_MS
): Promise<Knock> {
    return new Promise((resolve) => {
        const started = Date.now();
        const socket = new Socket();
        let done = false;
        const finish = (ok: boolean) => {
            if (done) return;
            done = true;
            socket.destroy();
            resolve({ ok, latencyMs: ok ? Date.now() - started : null });
        };
        socket.setTimeout(timeoutMs, () => finish(false));
        socket.once("connect", () => finish(true));
        socket.once("error", () => finish(false));
        socket.connect(port, address);
    });
}

/**
 * The one command that knocks on every target from a server.
 *
 * POSIX sh with bash only for `/dev/tcp`, the same as the camera sweep: every
 * server has both and nothing has to be installed. Each knock runs in parallel
 * and answers `<key> <ms>` or `<key> x`. On a `date` without nanoseconds the
 * milliseconds come out as something that is not a number, and the knock is
 * still counted as reached, just untimed.
 */
export function serverProbeCommand(targets: readonly ProbeTarget[]): string {
    const knocks = targets
        .filter((target) => /^[0-9]{1,4}$/.test(target.key))
        .filter((target) => probeableAddress(target.address) && probeablePort(target.port))
        .map((target) => `k ${target.key} ${target.address} ${target.port} &`);
    if (knocks.length === 0) return "";
    const seconds = Math.ceil(PROBE_TIMEOUT_MS / 1000);
    return [
        `k() { s=$(date +%s%N); if timeout ${seconds} bash -c "echo > /dev/tcp/$2/$3" 2>/dev/null; then e=$(date +%s%N); case "$s$e" in *[!0-9]*) echo "$1 ?" ;; *) echo "$1 $(( (e - s) / 1000000 ))" ;; esac; else echo "$1 x"; fi; }`,
        ...knocks,
        "wait"
    ].join("\n");
}

/** What the server said, by key. A key it never answered for is absent. */
export function parseProbeOutput(output: string): Map<string, Knock> {
    const found = new Map<string, Knock>();
    for (const line of output.split("\n")) {
        const match = /^([0-9]{1,4}) (\S+)$/.exec(line.trim());
        if (!match) continue;
        const [, key, said] = match;
        if (said === "x") found.set(key!, { ok: false, latencyMs: null });
        else {
            const ms = /^[0-9]{1,6}$/.test(said!) ? Number(said) : null;
            found.set(key!, { ok: true, latencyMs: ms });
        }
    }
    return found;
}

/** How long a whole server probe may take, SSH included. */
const SERVER_PROBE_MS = 15_000;

/**
 * Knock on several cameras from one server. A server that cannot be reached
 * answers nothing for any of them, which the caller records as the route down.
 */
export async function knockFromServer(
    hostId: string,
    ownerId: string,
    targets: readonly ProbeTarget[]
): Promise<Map<string, Knock>> {
    const command = serverProbeCommand(targets);
    if (!command) return new Map();
    const { getHostConnection } = host.hostService;
    const { execCommand, openSshClient } = await import("@polaris/ssh");
    const connection = await getHostConnection(hostId, ownerId);
    const client = await openSshClient({
        host: connection.address,
        port: connection.port,
        username: connection.username,
        auth: connection.auth,
        ...(connection.hostKey ? { pinnedHostKey: connection.hostKey } : {})
    });
    let output = "";
    const deadline = new Promise<void>((resolve) => setTimeout(resolve, SERVER_PROBE_MS).unref());
    try {
        await Promise.race([
            execCommand(client, command, {
                onStdout: (chunk: Buffer) => (output += chunk.toString("utf8"))
            }),
            deadline
        ]);
    } finally {
        client.end();
    }
    return parseProbeOutput(output);
}
