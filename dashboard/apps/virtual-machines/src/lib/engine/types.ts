/**
 * What Virtual machines asks of a hypervisor. Incus is the first engine; a
 * Proxmox one implements the same interface (its own client, its own
 * credentials) and the screens, actions and tools do not change.
 *
 * Every name and size here has been validated before an engine sees it.
 */

export type InstanceKind = "virtual-machine" | "container";

export type PowerAction = "start" | "stop" | "restart";

/** Where a new instance's disk comes from. */
export type InstanceSource =
    /** A distribution image from the engine's image server (`ubuntu/noble`). */
    | { readonly kind: "image"; readonly alias: string }
    /** An empty disk with an installer ISO attached (Windows, from the person's own ISO). */
    | { readonly kind: "iso"; readonly volume: string; readonly tpm: boolean };

export interface CreateInstance {
    readonly name: string;
    readonly kind: InstanceKind;
    readonly source: InstanceSource;
    readonly cpus: number;
    readonly memoryMiB: number;
    readonly diskGiB: number;
    readonly start: boolean;
}

export interface InstanceSummary {
    readonly name: string;
    readonly kind: InstanceKind;
    /** The engine's word for its state (`Running`, `Stopped`, `Frozen`, ...). */
    readonly status: string;
    readonly running: boolean;
    readonly description: string;
    readonly cpus: number | null;
    readonly memoryMiB: number | null;
    readonly image: string | null;
    readonly createdAt: string | null;
    readonly snapshots: number;
}

export interface InstanceUsage {
    /** CPU time used since it started, in seconds. */
    readonly cpuSeconds: number | null;
    readonly memoryBytes: number | null;
    readonly memoryTotalBytes: number | null;
    readonly diskBytes: number | null;
    readonly diskTotalBytes: number | null;
    readonly processes: number | null;
    readonly addresses: readonly string[];
}

export interface SnapshotSummary {
    readonly name: string;
    readonly createdAt: string | null;
    readonly stateful: boolean;
}

export interface IsoVolume {
    readonly name: string;
    readonly sizeBytes: number | null;
}

export interface VmEngine {
    /** Whether the engine answers and trusts Polaris. */
    probe(): Promise<{ readonly trusted: boolean; readonly version: string | null }>;
    listInstances(): Promise<InstanceSummary[]>;
    createInstance(input: CreateInstance): Promise<void>;
    power(name: string, action: PowerAction, force: boolean): Promise<void>;
    deleteInstance(name: string): Promise<void>;
    usage(name: string): Promise<InstanceUsage>;
    listSnapshots(name: string): Promise<SnapshotSummary[]>;
    createSnapshot(name: string, snapshot: string): Promise<void>;
    restoreSnapshot(name: string, snapshot: string): Promise<void>;
    deleteSnapshot(name: string, snapshot: string): Promise<void>;
    /** What the instance printed on its console, the most recent part. */
    consoleLog(name: string): Promise<string>;
    /** The instance's screen as a PNG, or null where the engine cannot draw one. */
    screen(name: string): Promise<Uint8Array | null>;
    listIsoVolumes(): Promise<IsoVolume[]>;
    /** Store an installer ISO read from `body` as a volume named `name`. */
    importIso(name: string, body: AsyncIterable<Uint8Array>, size: number | null): Promise<void>;
    close(): void;
}

/** A refusal from the engine, in a word the screen turns into a sentence. */
export class EngineError extends Error {
    constructor(
        readonly code: "unreachable" | "untrusted" | "notFound" | "conflict" | "refused" | "timeout" | "pinMismatch",
        /** The engine's own words, for the server log only: never shown. */
        readonly detail = ""
    ) {
        super(code);
        this.name = "EngineError";
    }
}
