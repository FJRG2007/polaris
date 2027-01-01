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

import { isIPv4 } from "node:net";
import { z } from "zod";
import type { Writable } from "node:stream";
import { operationSocket, relay } from "./incus-relay";
import { incusDownload, incusRequest, type Connect, type IncusReply, type TransportIdentity } from "./incus-transport";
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
                hwaddr: z.string().optional(),
                addresses: z.array(z.object({ address: z.string(), family: z.string().optional(), scope: z.string().optional() })).catch([]),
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

/** How the copies a backup is read from are called: stopped, and gone when it ends. */
export const BACKUP_COPY = "polaris-backup-";

/** Longest a snapshot waits for the machine to write down what it holds. */
const SETTLE_MS = 20_000;

/** The most of a command's output that is kept, of each stream. */
const MAX_OUTPUT = 256 * 1024;

/** The body of `POST /1.0/instances` for what was asked. */
export function instanceBody(input: CreateInstance, pool: string): Record<string, unknown> {
    const config: Record<string, string> = {
        "limits.cpu": String(input.cpus),
        "limits.memory": `${input.memoryMiB}MiB`,
        // Lets it go to another server while it runs; only taken in at a start.
        ...(input.kind === "virtual-machine" && { "migration.stateful": "true" })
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

const OPERATION_ID = /^[0-9a-f-]{8,64}$/;

/** A transfer under way: its operation, and the secret of each of its sockets. */
interface Started {
    readonly id: string;
    readonly secrets: Readonly<Record<string, string>>;
}

export interface MoveHow {
    readonly live: boolean;
    /** Copy a machine that is on, knowing its disk changes meanwhile. */
    readonly whileRunning: boolean;
    /** Bring an earlier copy up to date instead of making a new one. */
    readonly refresh: boolean;
    /** Devices the machine leaves behind. */
    readonly without: readonly string[];
}

const configSchema = z.record(z.string(), z.unknown()).catch({});
const devicesSchema = z.record(z.string(), z.record(z.string(), z.unknown())).catch({});

const definitionSchema = z.object({
    name: z.string(),
    type: z.enum(["container", "virtual-machine"]),
    status: z.string(),
    architecture: z.string().catch(""),
    description: z.string().catch(""),
    ephemeral: z.boolean().catch(false),
    profiles: z.array(z.string()).catch([]),
    config: configSchema,
    expanded_config: configSchema,
    devices: devicesSchema,
    expanded_devices: devicesSchema
});

export type InstanceDefinition = z.infer<typeof definitionSchema>;

function parseJson(body: Buffer): unknown {
    try {
        return JSON.parse(body.toString("utf8"));
    } catch {
        return null;
    }
}

/** A figure the engine has, or null: it says -1 for one it does not. */
const known = (figure: number | null | undefined): number | null =>
    typeof figure === "number" && figure >= 0 ? figure : null;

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
        return this.names("/1.0/storage-pools");
    }

    async listInstances(): Promise<InstanceSummary[]> {
        const rows = z.array(instanceSchema).safeParse(await this.call("GET", "/1.0/instances", undefined, { recursion: "1" }));
        if (!rows.success) throw new EngineError("refused", "unreadable instances");
        return rows.data.filter((row) => !row.name.startsWith(BACKUP_COPY)).map((row) => ({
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
            ...(input.config && { config: input.config }),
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

    /** What this server can do, by the names Incus gives them. */
    async server(): Promise<{ version: string | null; extensions: ReadonlySet<string> }> {
        const server = z
            .object({ api_extensions: z.array(z.string()).catch([]), environment: z.object({ server_version: z.string().optional() }).optional() })
            .safeParse(await this.call("GET", "/1.0"));
        if (!server.success) throw new EngineError("refused", "unreadable server");
        return { version: server.data.environment?.server_version ?? null, extensions: new Set(server.data.api_extensions) };
    }

    /** One machine as Incus keeps it, to be made again on another server. */
    async definition(name: string): Promise<InstanceDefinition> {
        const row = definitionSchema.safeParse(await this.call("GET", this.instance(name)));
        if (!row.success) throw new EngineError("refused", "unreadable instance");
        return row.data;
    }

    async profiles(): Promise<string[]> {
        return this.names("/1.0/profiles");
    }

    /** A network's kind and its own address, or null where this server has none by that name. */
    async network(name: string): Promise<{ type: string; managed: boolean; address: string | null } | null> {
        try {
            const row = z
                .object({ type: z.string(), managed: z.boolean().catch(false), config: z.record(z.string(), z.unknown()).catch({}) })
                .safeParse(await this.call("GET", `/1.0/networks/${encodeURIComponent(name)}`));
            if (!row.success) throw new EngineError("refused", "unreadable network");
            const address = row.data.config["ipv4.address"];
            return { type: row.data.type, managed: row.data.managed, address: typeof address === "string" && address !== "none" ? address : null };
        } catch (caught) {
            if (caught instanceof EngineError && caught.code === "notFound") return null;
            throw caught;
        }
    }

    /** Whether it is a machine that could move while it runs, and was not started so. */
    async couldMoveLive(name: string): Promise<boolean> {
        const machine = await this.definition(name);
        const disks = Object.values({ ...machine.expanded_devices, ...machine.devices }).filter((device) => device.type === "disk");
        // Turned off by hand is somebody's choice; a second disk may be a folder of its server.
        return machine.type === "virtual-machine" && machine.expanded_config["migration.stateful"] === undefined && disks.every((disk) => disk.path === "/");
    }

    /** Turn a machine on so that it can move while it runs from now on, where it can. */
    async start(name: string): Promise<void> {
        const readied = (await this.couldMoveLive(name)) && (await this.allowLiveMoves(name).then(() => true, () => false));
        try {
            await this.power(name, "start", false);
        } catch (caught) {
            if (!readied) throw caught;
            // A server that cannot run it that way still runs it the way it was.
            await this.configure(name, { "migration.stateful": "" });
            await this.power(name, "start", false);
        }
    }

    /** What the machines' disks are kept on: its driver, and the room left in it. */
    async room(): Promise<{ driver: string; freeBytes: number | null }> {
        const pool = `/1.0/storage-pools/${encodeURIComponent(this.options.pool)}`;
        const [about, held] = await Promise.all([this.call("GET", pool), this.call("GET", `${pool}/resources`)]);
        const space = z.object({ space: z.object({ total: z.number(), used: z.number().catch(0) }) }).safeParse(held);
        return {
            driver: z.object({ driver: z.string() }).catch({ driver: "" }).parse(about).driver,
            freeBytes: space.success && space.data.space.total > 0 ? space.data.space.total - space.data.space.used : null
        };
    }

    /** Set some of a machine's settings; an empty value takes one away. */
    async configure(name: string, config: Readonly<Record<string, string>>): Promise<void> {
        await this.call("PATCH", this.instance(name), { config });
    }

    /** Only a machine that is off takes another name. */
    async rename(name: string, to: string): Promise<void> {
        await this.call("POST", this.instance(name), { name: to });
    }

    /**
     * A machine as one file: its disk and its settings, without its snapshots. The
     * server packs it first and answers whether it could, so what is read here is whole.
     */
    async exportTo(name: string, to: Writable): Promise<number> {
        const backup = `polaris-${Date.now().toString(36)}`;
        const path = `${this.instance(name)}/backups`;
        const expires = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
        await this.long("POST", path, { json: { name: backup, expires_at: expires, instance_only: true, optimized_storage: false, compression_algorithm: "gzip" } });
        try {
            return await incusDownload(this.options.connect, this.options.identity, this.path(`${path}/${backup}/export`), to);
        } finally {
            await this.call("DELETE", `${path}/${backup}`).catch(() => {});
        }
    }

    /** A machine from such a file, off, under a name nothing has. */
    async importFrom(name: string, body: AsyncIterable<Uint8Array>): Promise<void> {
        await this.long("POST", "/1.0/instances", { stream: body, size: null, headers: { "x-incus-name": name, "x-incus-pool": this.options.pool } });
    }

    /** What a backup that was cut short left on the server, a day later. */
    async clearBackupCopies(): Promise<void> {
        const rows = z.array(instanceSchema).safeParse(await this.call("GET", "/1.0/instances", undefined, { recursion: "1" }));
        for (const row of rows.success ? rows.data : []) {
            const age = Date.now() - Date.parse(row.created_at ?? "");
            if (row.name.startsWith(BACKUP_COPY) && row.status === "Stopped" && age > 24 * 60 * 60_000) await this.deleteInstance(row.name);
        }
    }

    /** Ask for work that may take hours, and wait for it to end. */
    private async long(method: string, path: string, body: NonNullable<Parameters<typeof incusRequest>[4]>): Promise<void> {
        const reply = await incusRequest(this.options.connect, this.options.identity, method, this.path(path), body, 12 * 60 * 60_000);
        const parsed = envelope.safeParse(parseJson(reply.body));
        if (!parsed.success) throw new EngineError("refused", `unreadable reply (${reply.status})`);
        if (parsed.data.type === "error" || reply.status >= 400) throw errorFor(parsed.data.error_code ?? reply.status, parsed.data.error ?? "");
        const id = parsed.data.operation?.split("/").pop() ?? "";
        if (!OPERATION_ID.test(id)) throw new EngineError("refused", "async reply without an operation");
        await this.finished(id);
    }

    /** Memory nothing on the server is using, or null where it does not say. */
    async freeMemoryMiB(): Promise<number | null> {
        const row = z.object({ memory: z.object({ total: z.number(), used: z.number() }) }).safeParse(await this.call("GET", "/1.0/resources"));
        return row.success && row.data.memory.total > 0 ? Math.round((row.data.memory.total - row.data.memory.used) / 1024 / 1024) : null;
    }

    /** Let a virtual machine be moved while it is on, counted from its next start. */
    async allowLiveMoves(name: string): Promise<void> {
        await this.call("PATCH", this.instance(name), { config: { "migration.stateful": "true" } });
    }

    /**
     * Send a machine to another server, everything carried through Polaris.
     *
     * `live`: it keeps running until the other server has it, and is then left
     * paused here, so it never runs in both. Otherwise the machine is off, or
     * is copied `whileRunning` to be brought up to date with `refresh` later.
     */
    async moveTo(target: IncusEngine, name: string, how: MoveHow, onBytes: (count: number) => void): Promise<void> {
        const machine = await this.definition(name);
        const source = await this.begin(this.instance(name), {
            migration: true,
            live: how.live,
            instance_only: false,
            allow_inconsistent: how.whileRunning,
            ...(how.live && { keep_paused: true })
        });
        let destination: Started;
        try {
            const image = machine.config["volatile.base_image"];
            destination = await target.begin("/1.0/instances", {
                name,
                type: machine.type,
                architecture: machine.architecture,
                description: machine.description,
                config: machine.config,
                devices: Object.fromEntries(Object.entries({ ...machine.devices, ...target.rootFor(machine) }).filter(([device]) => !how.without.includes(device))),
                profiles: machine.profiles,
                ephemeral: machine.ephemeral,
                source: {
                    type: "migration",
                    mode: "push",
                    live: how.live,
                    refresh: how.refresh,
                    allow_inconsistent: how.whileRunning,
                    ...(typeof image === "string" && { "base-image": image })
                }
            });
        } catch (caught) {
            await this.cancel(source.id);
            throw caught;
        }
        const open: { terminate(): void }[] = [];
        const join = async (stream: string) => {
            const near = await this.stream(source, stream);
            open.push(near);
            const far = await target.stream(destination, stream);
            open.push(far);
            void relay(near, far, onBytes);
        };
        try {
            // Once the first is open, each side waits only seconds for the rest.
            await join("control");
            await Promise.all(Object.keys(source.secrets).filter((stream) => stream !== "control" && destination.secrets[stream]).map(join));
            // The receiving side is the one that knows whether it has the machine.
            await target.finished(destination.id);
            await this.finished(source.id);
        } catch (caught) {
            for (const socket of open) socket.terminate();
            await Promise.all([this.cancel(source.id), target.cancel(destination.id)]);
            throw caught;
        }
    }

    /** The machine's root disk, on this server's pool. */
    private rootFor(machine: InstanceDefinition): Record<string, Record<string, unknown>> {
        const found = Object.entries({ ...machine.expanded_devices, ...machine.devices }).find(([, device]) => device.type === "disk" && device.path === "/");
        return found ? { [found[0]]: { ...found[1], pool: this.options.pool } } : {};
    }

    /** Start a transfer, which runs over sockets of its own, without waiting for it. */
    private async begin(path: string, body: unknown): Promise<Started> {
        const reply = await incusRequest(this.options.connect, this.options.identity, "POST", this.path(path), { json: body });
        const parsed = envelope.safeParse(parseJson(reply.body));
        if (!parsed.success) throw new EngineError("refused", `unreadable reply (${reply.status})`);
        if (parsed.data.type === "error" || reply.status >= 400) throw errorFor(parsed.data.error_code ?? reply.status, parsed.data.error ?? "");
        const started = z.object({ id: z.string().regex(OPERATION_ID), metadata: z.record(z.string(), z.unknown()).nullable() }).safeParse(parsed.data.metadata);
        if (!started.success) throw new EngineError("refused", "async reply without an operation");
        const secrets = Object.fromEntries(Object.entries(started.data.metadata ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
        if (!secrets.control) throw new EngineError("refused", "a transfer without its control socket");
        return { id: started.data.id, secrets };
    }

    private stream(started: Started, name: string) {
        return operationSocket(this.options.connect, this.options.identity, this.path(`/1.0/operations/${started.id}/websocket`, { secret: started.secrets[name]! }));
    }

    /** Wait for an operation however long it takes: a large disk takes hours. */
    private async finished(id: string): Promise<void> {
        for (;;) {
            const reply = await incusRequest(this.options.connect, this.options.identity, "GET", this.path(`/1.0/operations/${id}/wait`, { timeout: "60" }), undefined, 90_000);
            const outer = envelope.safeParse(parseJson(reply.body));
            // An operation that ended is forgotten seconds later: the machine itself is then what answers.
            const operation = operationSchema.safeParse(outer.success ? outer.data.metadata : null);
            if (!operation.success) throw new EngineError("refused", (outer.success && outer.data.error) || "unreadable operation");
            if (operation.data.status_code === 200) return;
            if (operation.data.status_code >= 400) throw new EngineError("refused", operation.data.err);
        }
    }

    private async cancel(id: string): Promise<void> {
        await this.call("DELETE", `/1.0/operations/${id}`).catch(() => {});
    }

    private async names(path: string): Promise<string[]> {
        const rows = z.array(z.string()).safeParse(await this.call("GET", path));
        if (!rows.success) throw new EngineError("refused", "unreadable list");
        return rows.data.map((one) => decodeURIComponent(one.split("?")[0]!.split("/").pop() ?? "")).filter(Boolean);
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

    /**
     * The IPv4 address its server reaches it at: one of the cards Incus gave it, and
     * never one of a network it runs inside, such as a container engine's.
     */
    async address(name: string): Promise<string | null> {
        const [machine, read] = await Promise.all([this.definition(name), this.call("GET", `${this.instance(name)}/state`)]);
        const state = stateSchema.safeParse(read);
        if (!state.success) throw new EngineError("refused", "unreadable state");
        const cards = new Set(
            Object.entries(machine.config).flatMap(([key, value]) => (/^volatile\.[^.]+\.hwaddr$/.test(key) && typeof value === "string" ? [value.toLowerCase()] : []))
        );
        for (const network of Object.values(state.data.network ?? {})) {
            if (!network.hwaddr || !cards.has(network.hwaddr.toLowerCase())) continue;
            const found = network.addresses.find((one) => one.scope !== "link" && one.scope !== "local" && isIPv4(one.address));
            if (found) return found.address;
        }
        return null;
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
            memoryBytes: known(state.data.memory?.usage),
            memoryTotalBytes: state.data.memory?.total || null,
            // -1 where the storage cannot tell, or has not looked yet.
            diskBytes: known(root?.usage),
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

    /**
     * Have a running virtual machine write down what it still holds in memory. A
     * snapshot is of its disk alone, so without this a file saved a moment before is
     * missing from it. As much as the machine allows: one that does not answer, or has
     * no such program, is snapshotted as its disk is.
     */
    private async settleDisk(name: string): Promise<void> {
        const machine = z
            .object({ type: z.string(), status: z.string() })
            .safeParse(await this.call("GET", this.instance(name)).catch(() => null));
        if (!machine.success || machine.data.type !== "virtual-machine" || machine.data.status !== "Running") return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
            this.exec(name, { argv: ["sync"] }).catch(() => {}),
            new Promise((done) => (timer = setTimeout(done, SETTLE_MS)))
        ]).finally(() => clearTimeout(timer));
    }

    async createSnapshot(name: string, snapshot: string, expiresAt?: Date): Promise<void> {
        await this.settleDisk(name);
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
