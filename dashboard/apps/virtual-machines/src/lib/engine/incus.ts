/**
 * The Incus engine: its REST API (`/1.0`), spoken over the pinned transport.
 * Every answer is validated before it is read; Incus's own error text goes to
 * the server log as an `EngineError` detail, never to a screen.
 *
 * Shapes follow the Incus REST API (doc/rest-api.yaml in lxc/incus): instances
 * with `recursion=1`, `PUT .../state` with `action`/`timeout`/`force`, a
 * snapshot restore as `PUT /1.0/instances/<name>` with `restore`, background
 * work as an operation waited on through `/1.0/operations/<id>/wait`, and an
 * ISO volume as a `POST` of the file with `X-Incus-type: iso`.
 *
 * Server-only.
 */

import { z } from "zod";
import { incusRequest, type Connect, type IncusReply, type TransportIdentity } from "./incus-transport";
import {
    EngineError,
    type CopyInstance,
    type CreateInstance,
    type ExecInput,
    type ExecResult,
    type InstanceSummary,
    type InstanceUsage,
    type IsoVolume,
    type MachineFile,
    type PowerAction,
    type Resize,
    type SnapshotEvery,
    type SnapshotSchedule,
    type SnapshotSummary,
    type VmEngine
} from "./types";

/** Where Incus's own distribution images come from. */
export const IMAGE_SERVER = "https://images.linuxcontainers.org";

const envelope = z.object({
    type: z.enum(["sync", "async", "error"]),
    status_code: z.number().optional(),
    error_code: z.number().optional(),
    error: z.string().optional(),
    operation: z.string().optional(),
    metadata: z.unknown().optional()
});

const operationSchema = z.object({
    id: z.string().optional(),
    status: z.string().optional(),
    status_code: z.number(),
    err: z.string().optional().default(""),
    metadata: z.unknown().optional()
});

/** What a finished command left behind: its exit code and where its output is. */
const execSchema = z.object({
    return: z.number(),
    output: z.object({ "1": z.string(), "2": z.string() })
});

const instanceSchema = z.object({
    name: z.string(),
    type: z.enum(["container", "virtual-machine"]).catch("container"),
    status: z.string().catch("Unknown"),
    description: z.string().catch(""),
    created_at: z.string().nullable().optional(),
    config: z.record(z.string(), z.unknown()).catch({}),
    devices: z.record(z.string(), z.record(z.string(), z.unknown())).catch({}),
    snapshots: z.array(z.unknown()).nullable().optional()
});

const stateSchema = z.object({
    cpu: z.object({ usage: z.number().optional() }).nullable().optional(),
    memory: z.object({ usage: z.number().optional(), total: z.number().optional() }).nullable().optional(),
    disk: z.record(z.string(), z.object({ usage: z.number().optional(), total: z.number().optional() })).nullable().optional(),
    processes: z.number().nullable().optional(),
    network: z
        .record(
            z.string(),
            z.object({
                addresses: z.array(z.object({ address: z.string(), scope: z.string().optional() })).catch([]),
                counters: z.object({ bytes_received: z.number().catch(0), bytes_sent: z.number().catch(0) }).nullable().optional()
            })
        )
        .nullable()
        .optional()
});

const snapshotSchema = z.object({
    name: z.string(),
    created_at: z.string().nullable().optional(),
    stateful: z.boolean().catch(false)
});

const volumeSchema = z.object({
    name: z.string(),
    content_type: z.string().optional(),
    config: z.record(z.string(), z.unknown()).catch({})
});

function errorFor(status: number, detail: string): EngineError {
    if (status === 403) return new EngineError("untrusted", detail);
    if (status === 404) return new EngineError("notFound", detail);
    if (status === 409) return new EngineError("conflict", detail);
    return new EngineError("refused", detail);
}

/** A config value Incus stores as text, as a whole number. */
function whole(value: unknown): number | null {
    if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
    return Number(value);
}

/** `limits.memory` as MiB: Incus takes `2GiB`, `512MiB`, `2GB`, or bytes. */
export function memoryMiB(value: unknown): number | null {
    if (typeof value !== "string") return null;
    const match = /^(\d+(?:\.\d+)?)\s*(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)?$/.exec(value.trim());
    if (!match) return null;
    const scale: Record<string, number> = {
        B: 1 / 1024 / 1024,
        KiB: 1 / 1024,
        MiB: 1,
        GiB: 1024,
        TiB: 1024 * 1024,
        KB: 1000 / 1024 / 1024,
        MB: 1e6 / 1024 / 1024,
        GB: 1e9 / 1024 / 1024,
        TB: 1e12 / 1024 / 1024
    };
    return Math.round(Number(match[1]) * scale[match[2] ?? "B"]!);
}

const SCHEDULES: Readonly<Record<SnapshotEvery, string>> = { hourly: "@hourly", daily: "@daily", weekly: "@weekly", monthly: "@monthly" };

/** `snapshots.schedule` and `snapshots.expiry` as the screens speak of them. */
export function scheduleOf(config: Readonly<Record<string, unknown>>): SnapshotSchedule | null {
    const text = typeof config["snapshots.schedule"] === "string" ? config["snapshots.schedule"].trim() : "";
    if (!text || text === "@never") return null;
    const known = (Object.keys(SCHEDULES) as SnapshotEvery[]).find((every) => SCHEDULES[every] === text);
    const days = /^(\d+)d$/.exec(typeof config["snapshots.expiry"] === "string" ? config["snapshots.expiry"].trim() : "")?.[1];
    return { every: known ?? (text === "@midnight" ? "daily" : "other"), keepDays: days ? Number(days) : null };
}

/** The most of a command's output that is kept, of each stream. */
const MAX_OUTPUT = 256 * 1024;

/** The body of `POST /1.0/instances` for what was asked. */
export function instanceBody(input: CreateInstance, pool: string): Record<string, unknown> {
    const config: Record<string, string> = {
        "limits.cpu": String(input.cpus),
        "limits.memory": `${input.memoryMiB}MiB`
    };
    const devices: Record<string, Record<string, string>> = {
        root: { type: "disk", path: "/", pool, size: `${input.diskGiB}GiB` }
    };
    let source: Record<string, string>;
    if (input.source.kind === "image") {
        source = { type: "image", mode: "pull", server: IMAGE_SERVER, protocol: "simplestreams", alias: input.source.alias };
    } else {
        source = { type: "none" };
        // The installer boots first; the empty disk takes over once Windows is on it.
        devices.install = { type: "disk", pool, source: input.source.volume, "boot.priority": "10" };
        if (input.source.tpm) devices.vtpm = { type: "tpm" };
    }
    return { name: input.name, type: input.kind, source, config, devices, start: input.start };
}

/** A disk size as whole GiB, or null where the machine does not set one. */
function gib(value: unknown): number | null {
    const size = memoryMiB(value);
    return size === null ? null : Math.round(size / 1024);
}

export interface IncusOptions {
    readonly connect: Connect;
    readonly identity: TransportIdentity;
    readonly project: string;
    readonly pool: string;
    readonly onClose?: () => void;
    /** How long a background operation is waited on, in seconds. */
    readonly waitSeconds?: number;
}

export class IncusEngine implements VmEngine {
    constructor(private readonly options: IncusOptions) {}

    private path(path: string, query: Record<string, string> = {}): string {
        const params = new URLSearchParams({ ...query, project: this.options.project });
        return `${path}?${params.toString()}`;
    }

    private async call(method: string, path: string, body?: unknown, query: Record<string, string> = {}): Promise<unknown> {
        const reply = await incusRequest(
            this.options.connect,
            this.options.identity,
            method,
            this.path(path, query),
            body === undefined ? undefined : { json: body }
        );
        return this.settle(reply);
    }

    /** A reply's metadata, after waiting for the operation an async one started. */
    private async settle(reply: IncusReply): Promise<unknown> {
        let parsed: z.infer<typeof envelope>;
        try {
            parsed = envelope.parse(JSON.parse(reply.body.toString("utf8")));
        } catch {
            throw new EngineError("refused", `unreadable reply (${reply.status})`);
        }
        if (parsed.type === "error" || reply.status >= 400) throw errorFor(parsed.error_code ?? reply.status, parsed.error ?? "");
        if (parsed.type === "sync") return parsed.metadata;
        const id = /^\/1\.0\/operations\/([0-9a-f-]{8,64})$/.exec(parsed.operation ?? "")?.[1];
        if (!id) throw new EngineError("refused", "async reply without an operation");
        const wait = this.options.waitSeconds ?? 600;
        const done = await incusRequest(
            this.options.connect,
            this.options.identity,
            "GET",
            this.path(`/1.0/operations/${id}/wait`, { timeout: String(wait) }),
            undefined,
            (wait + 30) * 1000
        );
        const outer = envelope.safeParse(JSON.parse(done.body.toString("utf8") || "{}"));
        const operation = operationSchema.safeParse(outer.success ? outer.data.metadata : null);
        if (!operation.success) throw new EngineError("refused", "unreadable operation");
        // 200 Success; 400 Failure; 401 canceled; still running when the wait ran out.
        if (operation.data.status_code === 200) return operation.data;
        if (operation.data.status_code < 200) throw new EngineError("timeout", id);
        throw new EngineError("refused", operation.data.err);
    }

    async probe(): Promise<{ trusted: boolean; version: string | null }> {
        const server = z
            .object({ auth: z.string(), environment: z.object({ server_version: z.string().optional() }).optional() })
            .safeParse(await this.call("GET", "/1.0"));
        if (!server.success) throw new EngineError("refused", "unreadable server");
        return { trusted: server.data.auth === "trusted", version: server.data.environment?.server_version ?? null };
    }

    /** Ask the server to trust Polaris's certificate, with a token made for it. */
    async trustWithToken(token: string, name: string): Promise<void> {
        await this.call("POST", "/1.0/certificates", { type: "client", name, trust_token: token });
    }

    /** The storage pools' names. */
    async storagePools(): Promise<string[]> {
        const rows = z.array(z.string()).safeParse(await this.call("GET", "/1.0/storage-pools"));
        if (!rows.success) throw new EngineError("refused", "unreadable pools");
        return rows.data.map((path) => decodeURIComponent(path.split("/").pop() ?? "")).filter(Boolean);
    }

    async listInstances(): Promise<InstanceSummary[]> {
        const rows = z.array(instanceSchema).safeParse(await this.call("GET", "/1.0/instances", undefined, { recursion: "1" }));
        if (!rows.success) throw new EngineError("refused", "unreadable instances");
        return rows.data.map((row) => ({
            name: row.name,
            kind: row.type,
            status: row.status,
            running: row.status === "Running",
            description: row.description,
            cpus: whole(row.config["limits.cpu"]),
            memoryMiB: memoryMiB(row.config["limits.memory"]),
            image: typeof row.config["image.description"] === "string" ? (row.config["image.description"] as string) : null,
            createdAt: row.created_at ?? null,
            snapshots: row.snapshots?.length ?? 0,
            diskGiB: gib(row.devices.root?.size),
            schedule: scheduleOf(row.config)
        }));
    }

    async createInstance(input: CreateInstance): Promise<void> {
        await this.call("POST", "/1.0/instances", instanceBody(input, this.options.pool));
    }

    async power(name: string, action: PowerAction, force: boolean): Promise<void> {
        const word = action === "pause" ? "freeze" : action === "resume" ? "unfreeze" : action;
        await this.call("PUT", `${this.instance(name)}/state`, { action: word, timeout: 60, force });
    }

    private instance(name: string): string {
        return `/1.0/instances/${encodeURIComponent(name)}`;
    }

    /**
     * A copy has the same disk and settings; Incus gives it network addresses of
     * its own. The settings that make the original take snapshots or start by
     * itself are copied too, which is what a copy is expected to do.
     */
    async copyInstance(input: CopyInstance): Promise<void> {
        await this.call("POST", "/1.0/instances", {
            name: input.to,
            source: { type: "copy", source: input.snapshot ? `${input.from}/${input.snapshot}` : input.from, instance_only: true },
            start: input.start
        });
    }

    /** CPU and memory change while it runs, where the machine can take it. */
    async resize(name: string, size: Resize): Promise<void> {
        const body: Record<string, unknown> = { config: { "limits.cpu": String(size.cpus), "limits.memory": `${size.memoryMiB}MiB` } };
        if (size.diskGiB !== null) {
            const read = instanceSchema.safeParse(await this.call("GET", this.instance(name)));
            const root = read.success ? read.data.devices.root : undefined;
            // A disk that comes from a profile is that profile's to size.
            if (!root) throw new EngineError("refused", "root disk is not the instance's own");
            body.devices = { root: { ...root, size: `${size.diskGiB}GiB` } };
        }
        await this.call("PATCH", this.instance(name), body);
    }

    async setSchedule(name: string, schedule: { every: SnapshotEvery; keepDays: number | null } | null): Promise<void> {
        await this.call("PATCH", this.instance(name), {
            config: {
                "snapshots.schedule": schedule ? SCHEDULES[schedule.every] : "",
                "snapshots.expiry": schedule?.keepDays ? `${schedule.keepDays}d` : "",
            }
        });
    }

    /** Run a program in the machine and read what it said once it ends. */
    async exec(name: string, input: ExecInput): Promise<ExecResult> {
        const done = operationSchema.safeParse(
            await this.call("POST", `${this.instance(name)}/exec`, {
                command: input.argv,
                environment: input.environment ?? {},
                "wait-for-websocket": false,
                "record-output": true,
                interactive: false,
                ...(input.cwd ? { cwd: input.cwd } : {})
            })
        );
        const result = execSchema.safeParse(done.success ? done.data.metadata : null);
        if (!result.success) throw new EngineError("refused", "unreadable command result");
        const [stdout, stderr] = [await this.takeOutput(name, result.data.output["1"]), await this.takeOutput(name, result.data.output["2"])];
        return { exitCode: result.data.return, stdout: stdout.text, stderr: stderr.text, truncated: stdout.cut || stderr.cut };
    }

    /** One recorded stream, read and then removed: Incus keeps them until told. */
    private async takeOutput(name: string, reported: string): Promise<{ text: string; cut: boolean }> {
        const file = /\/logs\/exec-output\/([A-Za-z0-9_.-]{1,200})$/.exec(reported)?.[1];
        if (!file) throw new EngineError("refused", "unreadable output path");
        const path = `${this.instance(name)}/logs/exec-output/${file}`;
        try {
            const reply = await incusRequest(this.options.connect, this.options.identity, "GET", this.path(path));
            if (reply.status >= 400) await this.settle(reply);
            const cut = reply.body.length > MAX_OUTPUT;
            return { text: reply.body.subarray(cut ? reply.body.length - MAX_OUTPUT : 0).toString("utf8"), cut };
        } finally {
            await this.call("DELETE", path).catch(() => {});
        }
    }

    async readPath(name: string, path: string, hops = 0): Promise<MachineFile> {
        const reply = await incusRequest(this.options.connect, this.options.identity, "GET", this.path(`${this.instance(name)}/files`, { path }));
        if (reply.status >= 400) await this.settle(reply);
        // A link answers with the absolute path it leads to: what is there is what was asked for.
        if (reply.incusType === "symlink") {
            if (hops >= 8) throw new EngineError("refused", "too many links");
            return this.readPath(name, reply.body.toString("utf8"), hops + 1);
        }
        if (reply.incusType !== "directory") return { kind: "file", content: new Uint8Array(reply.body) };
        const entries = z.array(z.string()).safeParse(await this.settle(reply));
        if (!entries.success) throw new EngineError("refused", "unreadable directory");
        return { kind: "directory", entries: entries.data };
    }

    async writeFile(name: string, path: string, content: Uint8Array): Promise<void> {
        const reply = await incusRequest(this.options.connect, this.options.identity, "POST", this.path(`${this.instance(name)}/files`, { path }), {
            stream: (async function* () {
                if (content.length) yield content;
            })(),
            size: content.length,
            headers: { "x-incus-type": "file", "x-incus-write": "overwrite" }
        });
        await this.settle(reply);
    }

    async deleteFile(name: string, path: string): Promise<void> {
        await this.call("DELETE", `${this.instance(name)}/files`, undefined, { path });
    }

    async deleteInstance(name: string): Promise<void> {
        await this.call("DELETE", `/1.0/instances/${encodeURIComponent(name)}`);
    }

    async usage(name: string): Promise<InstanceUsage> {
        const state = stateSchema.safeParse(await this.call("GET", `/1.0/instances/${encodeURIComponent(name)}/state`));
        if (!state.success) throw new EngineError("refused", "unreadable state");
        const root = state.data.disk?.root;
        const addresses = Object.entries(state.data.network ?? {})
            .filter(([device]) => device !== "lo")
            .flatMap(([, network]) => network.addresses.filter((one) => one.scope !== "link" && one.scope !== "local").map((one) => one.address));
        const cpu = state.data.cpu?.usage;
        return {
            cpuSeconds: typeof cpu === "number" ? cpu / 1e9 : null,
            memoryBytes: state.data.memory?.usage ?? null,
            memoryTotalBytes: state.data.memory?.total || null,
            diskBytes: root?.usage ?? null,
            diskTotalBytes: root?.total || null,
            processes: state.data.processes ?? null,
            networkBytes: state.data.network
                ? Object.entries(state.data.network)
                      .filter(([device]) => device !== "lo")
                      .reduce((sum, [, one]) => sum + (one.counters?.bytes_received ?? 0) + (one.counters?.bytes_sent ?? 0), 0)
                : null,
            addresses: addresses.slice(0, 16)
        };
    }

    async listSnapshots(name: string): Promise<SnapshotSummary[]> {
        const rows = z
            .array(snapshotSchema)
            .safeParse(await this.call("GET", `/1.0/instances/${encodeURIComponent(name)}/snapshots`, undefined, { recursion: "1" }));
        if (!rows.success) throw new EngineError("refused", "unreadable snapshots");
        return rows.data.map((row) => ({ name: row.name, createdAt: row.created_at ?? null, stateful: row.stateful }));
    }

    async createSnapshot(name: string, snapshot: string, expiresAt?: Date): Promise<void> {
        await this.call("POST", `${this.instance(name)}/snapshots`, {
            name: snapshot,
            stateful: false,
            ...(expiresAt ? { expires_at: expiresAt.toISOString() } : {})
        });
    }

    async restoreSnapshot(name: string, snapshot: string): Promise<void> {
        await this.call("PUT", `/1.0/instances/${encodeURIComponent(name)}`, { restore: snapshot });
    }

    async deleteSnapshot(name: string, snapshot: string): Promise<void> {
        await this.call("DELETE", `/1.0/instances/${encodeURIComponent(name)}/snapshots/${encodeURIComponent(snapshot)}`);
    }

    async consoleLog(name: string): Promise<string> {
        const reply = await incusRequest(
            this.options.connect,
            this.options.identity,
            "GET",
            this.path(`/1.0/instances/${encodeURIComponent(name)}/console`, { type: "log" })
        );
        if (reply.status >= 400) {
            await this.settle(reply);
            return "";
        }
        // The log is raw text; keep the most recent part a screen shows.
        return reply.body.subarray(Math.max(0, reply.body.length - 64 * 1024)).toString("utf8");
    }

    async screen(name: string): Promise<Uint8Array | null> {
        const reply = await incusRequest(
            this.options.connect,
            this.options.identity,
            "GET",
            this.path(`/1.0/instances/${encodeURIComponent(name)}/console`, { type: "vga" })
        );
        if (reply.status >= 400 || !reply.contentType.startsWith("image/png")) return null;
        return new Uint8Array(reply.body);
    }

    async listIsoVolumes(): Promise<IsoVolume[]> {
        const rows = z
            .array(volumeSchema)
            .safeParse(
                await this.call("GET", `/1.0/storage-pools/${encodeURIComponent(this.options.pool)}/volumes/custom`, undefined, { recursion: "1" })
            );
        if (!rows.success) throw new EngineError("refused", "unreadable volumes");
        return rows.data
            .filter((row) => row.content_type === "iso")
            .map((row) => ({ name: row.name, sizeBytes: whole(row.config.size) }));
    }

    async importIso(name: string, body: AsyncIterable<Uint8Array>, size: number | null): Promise<void> {
        const reply = await incusRequest(
            this.options.connect,
            this.options.identity,
            "POST",
            this.path(`/1.0/storage-pools/${encodeURIComponent(this.options.pool)}/volumes/custom`),
            { stream: body, size, headers: { "x-incus-name": name, "x-incus-type": "iso" } },
            6 * 60 * 60 * 1000
        );
        await this.settle(reply);
    }

    close(): void {
        this.options.onClose?.();
    }
}
