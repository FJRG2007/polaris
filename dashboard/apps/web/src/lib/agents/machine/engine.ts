/**
 * What a session's machine takes on either engine: this box's, through the host
 * daemon's named operations, and a pool server's, over SSH.
 *
 * A daemon from before these operations does not report them, and the screen
 * then offers none of them (`machineSupported`).
 *
 * Server-only.
 */

import type { Shape } from "./size";
import { execCommand } from "@polaris/ssh";
import { shellQuote } from "../session-hooks";
import { borrowSsh } from "@/lib/connection-pool";
import { HostdClient } from "@polaris/hostd-client";
import { getHostConnectionUnscoped } from "@/lib/host-service";

export const SAVED_REPOSITORY = "polaris-session-saved";

/** The image a saved machine is kept as. `tag` is the record's id without dashes. */
export function savedImage(tag: string): string {
    return `${SAVED_REPOSITORY}:${tag}`;
}

export interface MachineInspect {
    readonly state: "running" | "paused" | "stopped";
    readonly startedAt: string | null;
    readonly image: string;
    readonly cpus: number | null;
    readonly memoryMb: number | null;
    /** What the machine wrote on top of its image, in bytes. */
    readonly writableBytes: number | null;
}

export interface MachineStats {
    /** Of one core: 150 is a core and a half. */
    readonly cpuPercent: number;
    readonly memoryBytes: number;
}

const HEALTH_TTL_MS = 60_000;
let health: { at: number; supported: boolean } | null = null;

/** Whether the engine on `hostId` (null is this box) takes these operations. */
export async function machineSupported(hostId: string | null, now = Date.now()): Promise<boolean> {
    if (hostId) return true;
    if (health && now - health.at < HEALTH_TTL_MS) return health.supported;
    const answer = await new HostdClient().health().catch(() => null);
    // A daemon that did not answer says nothing about what it knows: not kept.
    if (!answer) return false;
    const reported = answer.capabilities as unknown as Record<string, unknown>;
    health = { at: now, supported: reported.sessionMachines === true };
    return health.supported;
}

/** For tests. */
export function forgetMachineSupport(): void {
    health = null;
}

/** One call to this box's daemon; a 404 is `null`, any other refusal throws. */
async function box(method: "GET" | "POST" | "DELETE", path: string): Promise<string | null> {
    const response = await new HostdClient().dockerRequest(method, path);
    if (response.status === 404) return null;
    // 304 is "already so".
    if ((response.status >= 200 && response.status < 300) || response.status === 304) return response.body;
    throw new Error(`the engine refused ${method} ${path.split("?")[0]} (${response.status})`);
}

/** One command on a pool server, its output bounded. */
async function remote(hostId: string, command: string): Promise<{ code: number; output: string }> {
    const host = await getHostConnectionUnscoped(hostId);
    const lease = await borrowSsh("exec", hostId, {
        host: host.address,
        port: host.port,
        username: host.username,
        auth: host.auth,
        pinnedHostKey: host.hostKey
    });
    try {
        let output = "";
        const result = await execCommand(lease.client, command, {
            onStdout: (chunk) => {
                if (output.length < 400_000) output += chunk.toString("utf8");
            }
        });
        return { code: result.code, output };
    } finally {
        lease.release();
    }
}

async function remoteOk(hostId: string, command: string): Promise<string> {
    const ran = await remote(hostId, command);
    if (ran.code !== 0) throw new Error(`the server refused (exit ${ran.code})`);
    return ran.output;
}

interface RawInspect {
    State?: { Running?: boolean; Paused?: boolean; StartedAt?: string };
    Config?: { Image?: string; Env?: string[] };
    HostConfig?: { NanoCpus?: number; Memory?: number };
    SizeRw?: number;
    Image?: string;
}

/** The engine's description of a container, as the panel reads it. Pure. */
export function readInspect(raw: RawInspect): MachineInspect {
    const nano = raw.HostConfig?.NanoCpus ?? 0;
    const memory = raw.HostConfig?.Memory ?? 0;
    const started = raw.State?.StartedAt;
    return {
        state: raw.State?.Paused ? "paused" : raw.State?.Running ? "running" : "stopped",
        startedAt: started && !started.startsWith("0001") ? started : null,
        image: raw.Config?.Image ?? "",
        cpus: nano > 0 ? nano / 1e9 : null,
        memoryMb: memory > 0 ? Math.round(memory / (1024 * 1024)) : null,
        writableBytes: typeof raw.SizeRw === "number" ? raw.SizeRw : null
    };
}

async function rawInspect(hostId: string | null, name: string, size: boolean): Promise<RawInspect | null> {
    if (!hostId) {
        const body = await box("GET", `/containers/${encodeURIComponent(name)}/json${size ? "?size=1" : ""}`);
        return body === null ? null : (JSON.parse(body) as RawInspect);
    }
    const ran = await remote(hostId, `docker inspect ${size ? "--size " : ""}${shellQuote(name)}`);
    if (ran.code !== 0) return null;
    return ((JSON.parse(ran.output) as RawInspect[])[0] ?? null);
}

/** Null when there is no such machine any more. */
export async function inspectMachine(
    hostId: string | null,
    name: string,
    options: { size?: boolean } = {}
): Promise<MachineInspect | null> {
    const raw = await rawInspect(hostId, name, options.size ?? false);
    return raw ? readInspect(raw) : null;
}

interface RawStats {
    cpu_stats?: { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number; online_cpus?: number };
    precpu_stats?: { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number };
    memory_stats?: { usage?: number; stats?: { inactive_file?: number } };
}

/** One sample of the engine's stats, computed the way its own CLI does. Pure. */
export function readStats(raw: RawStats): MachineStats {
    const used = (raw.cpu_stats?.cpu_usage?.total_usage ?? 0) - (raw.precpu_stats?.cpu_usage?.total_usage ?? 0);
    const system = (raw.cpu_stats?.system_cpu_usage ?? 0) - (raw.precpu_stats?.system_cpu_usage ?? 0);
    const cores = raw.cpu_stats?.online_cpus ?? 1;
    const memory = (raw.memory_stats?.usage ?? 0) - (raw.memory_stats?.stats?.inactive_file ?? 0);
    return {
        cpuPercent: system > 0 && used > 0 ? (used / system) * cores * 100 : 0,
        memoryBytes: Math.max(0, memory)
    };
}

const UNITS: Record<string, number> = {
    b: 1,
    kb: 1e3,
    mb: 1e6,
    gb: 1e9,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4
};

/** `12.5%|1.2GiB / 4GiB`, as the CLI prints a sample. Pure. */
export function parseStatsLine(line: string): MachineStats | null {
    const match = /^([\d.]+)%\|([\d.]+)\s*([a-z]+)\s*\//i.exec(line.trim());
    const unit = match ? UNITS[match[3]!.toLowerCase()] : undefined;
    if (!match || !unit) return null;
    return { cpuPercent: Number(match[1]), memoryBytes: Math.round(Number(match[2]) * unit) };
}

export async function machineStats(hostId: string | null, name: string): Promise<MachineStats | null> {
    if (!hostId) {
        const body = await box("GET", `/containers/${encodeURIComponent(name)}/stats?stream=false`);
        return body === null ? null : readStats(JSON.parse(body) as RawStats);
    }
    const ran = await remote(
        hostId,
        `docker stats --no-stream --format '{{.CPUPerc}}|{{.MemUsage}}' ${shellQuote(name)}`
    );
    return ran.code === 0 ? parseStatsLine(ran.output) : null;
}

export async function pauseEngine(hostId: string | null, name: string): Promise<void> {
    if (hostId) await remoteOk(hostId, `docker pause ${shellQuote(name)}`);
    else await box("POST", `/containers/${encodeURIComponent(name)}/pause`);
}

export async function unpauseEngine(hostId: string | null, name: string): Promise<void> {
    if (hostId) await remoteOk(hostId, `docker unpause ${shellQuote(name)}`);
    else await box("POST", `/containers/${encodeURIComponent(name)}/unpause`);
}

/** Change a running machine's limits without restarting it. */
export async function resizeEngine(hostId: string | null, name: string, shape: Shape): Promise<void> {
    const millicpus = Math.round(shape.cpus * 1000);
    const memory = shape.memoryMb * 1024 * 1024;
    if (hostId) {
        await remoteOk(
            hostId,
            `docker update --cpus ${millicpus / 1000} --memory ${memory} --memory-swap ${memory * 2} ${shellQuote(name)}`
        );
    } else {
        await box("POST", `/containers/${encodeURIComponent(name)}/update?millicpus=${millicpus}&memory=${memory}`);
    }
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** One Dockerfile `ENV` change, its value quoted so nothing in it is expanded. */
function envChange(name: string, value: string): string {
    return `ENV ${name}="${value.replace(/[\\"$]/g, "\\$&")}"`;
}

/**
 * The commit on a pool server. As the daemon does on this box (`session_machine`),
 * every variable of the running machine is overridden - with the base image's
 * value where it had one and with nothing otherwise - so the session's tokens
 * and secrets never travel inside a saved machine. Pure.
 */
export function commitCommand(
    name: string,
    image: string,
    running: readonly string[],
    base: readonly string[]
): string {
    const baseValues = new Map(base.map((entry) => splitEnv(entry)));
    const changes = running.flatMap((entry) => {
        const [key] = splitEnv(entry);
        const value = baseValues.get(key) ?? "";
        // A name or value that cannot be written as a change must not slip
        // through as itself.
        if (!ENV_NAME.test(key) || /[\r\n]/.test(value))
            throw new Error("the machine's environment cannot be saved safely");
        return ["--change", shellQuote(envChange(key, value))];
    });
    const fixed = ['CMD ["sleep","infinity"]', "ENTRYPOINT []", 'LABEL polaris.agent-session=""'];
    return [
        "docker commit",
        ...changes,
        ...fixed.flatMap((change) => ["--change", shellQuote(change)]),
        shellQuote(name),
        shellQuote(image)
    ].join(" ");
}

function splitEnv(entry: string): [string, string] {
    const at = entry.indexOf("=");
    return at < 0 ? [entry, ""] : [entry.slice(0, at), entry.slice(at + 1)];
}

/** Save a running or paused machine as an image; answers its size in bytes. */
export async function saveEngine(hostId: string | null, name: string, tag: string): Promise<number> {
    if (!hostId) {
        const body = await box("POST", `/commit?container=${encodeURIComponent(name)}&tag=${tag}`);
        if (body === null) throw new Error("the machine is gone");
        return Number((JSON.parse(body) as { Size?: number }).Size ?? 0);
    }
    const inspected = await rawInspect(hostId, name, false);
    if (!inspected?.Image) throw new Error("the machine is gone");
    const base = await remoteOk(
        hostId,
        `docker image inspect --format '{{json .Config.Env}}' ${shellQuote(inspected.Image)}`
    );
    await remoteOk(
        hostId,
        commitCommand(
            name,
            savedImage(tag),
            inspected.Config?.Env ?? [],
            (JSON.parse(base.trim() || "null") as string[] | null) ?? []
        )
    );
    const size = await remoteOk(hostId, `docker image inspect --format '{{.Size}}' ${savedImage(tag)}`);
    return Number(size.trim()) || 0;
}

/** Remove a saved image. One already gone is done; one in use is refused. */
export async function removeSavedImage(hostId: string | null, tag: string): Promise<void> {
    if (!/^[0-9a-f]{32}$/.test(tag)) throw new Error("not a saved machine");
    if (!hostId) {
        await box("DELETE", `/images/${SAVED_REPOSITORY}/${tag}`);
        return;
    }
    const ran = await remote(hostId, `docker image rm ${savedImage(tag)} 2>&1`);
    if (ran.code !== 0 && !/no such image/i.test(ran.output))
        throw new Error("the saved machine could not be removed");
}
