/**
 * What a new machine can be made from, and the shape of every input the
 * screens send. Client-safe: the screen validates against the same schemas the
 * actions do.
 *
 * Linux images are Incus's own (images.linuxcontainers.org), each one an alias
 * that image server lists with a virtual-machine build for amd64 as of
 * 2026-12. Windows is the person's own installer ISO; Polaris never activates
 * it - it keeps the person's own product key or KMS host beside the machine.
 * macOS and iOS need Apple hardware and are listed as not available here.
 */

import { z } from "zod";

export type ImageFamily = "linux" | "windows" | "apple";

export interface CatalogEntry {
    readonly id: string;
    readonly label: string;
    readonly family: ImageFamily;
    /** The image server alias, for a Linux entry. */
    readonly alias?: string;
    /** Smallest sensible machine: what the form starts with. */
    readonly cpus: number;
    readonly memoryMiB: number;
    readonly diskGiB: number;
    /** Why it cannot be made here; absent when it can. */
    readonly unavailable?: "needsMac";
    /** Also runs as a container (shares the host's kernel). */
    readonly container: boolean;
}

export const CATALOG: readonly CatalogEntry[] = [
    { id: "ubuntu-24.04", label: "Ubuntu 24.04 LTS", family: "linux", alias: "ubuntu/noble", cpus: 2, memoryMiB: 2048, diskGiB: 20, container: true },
    { id: "ubuntu-22.04", label: "Ubuntu 22.04 LTS", family: "linux", alias: "ubuntu/jammy", cpus: 2, memoryMiB: 2048, diskGiB: 20, container: true },
    { id: "debian-13", label: "Debian 13", family: "linux", alias: "debian/trixie", cpus: 1, memoryMiB: 1024, diskGiB: 10, container: true },
    { id: "debian-12", label: "Debian 12", family: "linux", alias: "debian/bookworm", cpus: 1, memoryMiB: 1024, diskGiB: 10, container: true },
    { id: "fedora-43", label: "Fedora 43", family: "linux", alias: "fedora/43", cpus: 2, memoryMiB: 2048, diskGiB: 20, container: true },
    { id: "rocky-9", label: "Rocky Linux 9", family: "linux", alias: "rockylinux/9", cpus: 2, memoryMiB: 2048, diskGiB: 20, container: true },
    { id: "alma-9", label: "AlmaLinux 9", family: "linux", alias: "almalinux/9", cpus: 2, memoryMiB: 2048, diskGiB: 20, container: true },
    { id: "centos-9", label: "CentOS Stream 9", family: "linux", alias: "centos/9-Stream", cpus: 2, memoryMiB: 2048, diskGiB: 20, container: true },
    { id: "opensuse-tumbleweed", label: "openSUSE Tumbleweed", family: "linux", alias: "opensuse/tumbleweed", cpus: 2, memoryMiB: 2048, diskGiB: 20, container: true },
    { id: "arch", label: "Arch Linux", family: "linux", alias: "archlinux/current", cpus: 1, memoryMiB: 1024, diskGiB: 10, container: true },
    { id: "alpine-3.22", label: "Alpine Linux 3.22", family: "linux", alias: "alpine/3.22", cpus: 1, memoryMiB: 512, diskGiB: 4, container: true },
    { id: "windows", label: "Windows", family: "windows", cpus: 4, memoryMiB: 8192, diskGiB: 64, container: false },
    { id: "macos", label: "macOS", family: "apple", cpus: 4, memoryMiB: 8192, diskGiB: 64, unavailable: "needsMac", container: false },
    { id: "ios-simulator", label: "iOS Simulator", family: "apple", cpus: 4, memoryMiB: 8192, diskGiB: 64, unavailable: "needsMac", container: false }
];

export function catalogEntry(id: string): CatalogEntry | undefined {
    return CATALOG.find((entry) => entry.id === id);
}

/** Incus's rule for an instance name: a hostname label. */
export const instanceName = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9-]{0,61}[a-z0-9]$/);

/** A snapshot or volume name: letters, digits, dashes, dots and underscores. */
export const objectName = z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/);

export const LIMITS = { cpus: { min: 1, max: 64 }, memoryMiB: { min: 256, max: 512 * 1024 }, diskGiB: { min: 2, max: 16 * 1024 } } as const;

/** A Windows product key: five groups of five. */
export const productKey = z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{5}(-[A-Z0-9]{5}){4}$/);

/** A KMS host: a hostname or address, an optional port. */
export const kmsHost = z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/);

/** How long a machine may go unused before it is paused, in minutes. */
export const idleMinutes = z.number().int().min(5).max(30 * 24 * 60);
/** The waits the screens offer. */
export const IDLE_CHOICES = [15, 30, 60, 120, 240, 480, 1440] as const;

export const createSchema = z
    .object({
        connectionId: z.string().uuid(),
        name: instanceName,
        image: z.string().max(40),
        kind: z.enum(["virtual-machine", "container"]),
        cpus: z.number().int().min(LIMITS.cpus.min).max(LIMITS.cpus.max),
        memoryMiB: z.number().int().min(LIMITS.memoryMiB.min).max(LIMITS.memoryMiB.max),
        diskGiB: z.number().int().min(LIMITS.diskGiB.min).max(LIMITS.diskGiB.max),
        isoVolume: objectName.optional(),
        tpm: z.boolean().default(true),
        start: z.boolean().default(true),
        productKey: productKey.optional(),
        kmsHost: kmsHost.optional(),
        idleMinutes: idleMinutes.optional()
    })
    .superRefine((input, ctx) => {
        const entry = catalogEntry(input.image);
        if (!entry || entry.unavailable) ctx.addIssue({ code: "custom", path: ["image"], message: "unavailable" });
        else if (input.kind === "container" && !entry.container) ctx.addIssue({ code: "custom", path: ["kind"], message: "vmOnly" });
        if (entry?.family === "windows" && !input.isoVolume) ctx.addIssue({ code: "custom", path: ["isoVolume"], message: "required" });
    });

export type CreateInput = z.infer<typeof createSchema>;

/** An Incus trust token (`incus config trust add`): base64 of JSON naming the server. */
const tokenBody = z.object({
    client_name: z.string().optional(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    addresses: z.array(z.string().max(300)).min(1).max(16),
    secret: z.string().min(1).max(256),
    expires_at: z.string().optional()
});

export type TrustToken = z.infer<typeof tokenBody>;

/** A pasted trust token, or null for anything else. */
export function decodeTrustToken(text: string): TrustToken | null {
    const trimmed = text.trim();
    if (!/^[A-Za-z0-9+/=_-]{20,4096}$/.test(trimmed)) return null;
    try {
        const parsed = tokenBody.safeParse(JSON.parse(Buffer.from(trimmed, "base64").toString("utf8")));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** `host:port` from a token's address, `[v6]:port` included; port 8443 when absent. */
export function splitAddress(address: string): { host: string; port: number } | null {
    const match = /^(?:\[([0-9a-fA-F:.]+)\]|([A-Za-z0-9.-]+))(?::(\d{1,5}))?$/.exec(address.trim());
    if (!match) return null;
    const port = match[3] ? Number(match[3]) : 8443;
    if (port < 1 || port > 65535) return null;
    return { host: (match[1] ?? match[2])!, port };
}

export const connectTokenSchema = z.object({
    name: z.string().trim().min(1).max(60),
    token: z.string().trim().min(20).max(4096)
});

export const connectServerSchema = z.object({
    name: z.string().trim().min(1).max(60),
    hostId: z.string().uuid(),
    /** Install Incus first when the server does not have it. */
    install: z.boolean().default(false)
});

export const powerSchema = z.object({
    connectionId: z.string().uuid(),
    name: instanceName,
    action: z.enum(["start", "stop", "restart", "pause", "resume"]),
    force: z.boolean().default(false)
});

export const instanceRef = z.object({ connectionId: z.string().uuid(), name: instanceName });

/** What is shared and with whom is parsed by Polaris, which shares it. */
export const portShareSchema = instanceRef.extend({ share: z.record(z.string(), z.unknown()) });
export const portCloseSchema = instanceRef.extend({ shareId: z.string().uuid() });

export const copySchema = instanceRef
    .extend({ to: instanceName, snapshot: objectName.nullable().default(null) })
    .refine((input) => input.to !== input.name, { path: ["to"], message: "same" });

export const movePlanSchema = instanceRef.extend({ toConnectionId: z.string().uuid() }).refine((input) => input.toConnectionId !== input.connectionId, { path: ["toConnectionId"], message: "same" });

export const MOVE_MODES = ["live", "short", "off"] as const;

/** `mode` is what the reader was told would happen, and agreed to. */
export const moveSchema = instanceRef
    .extend({ toConnectionId: z.string().uuid(), mode: z.enum(MOVE_MODES) })
    .refine((input) => input.toConnectionId !== input.connectionId, { path: ["toConnectionId"], message: "same" });

export const resizeSchema = instanceRef.extend({
    cpus: z.number().int().min(LIMITS.cpus.min).max(LIMITS.cpus.max),
    memoryMiB: z.number().int().min(LIMITS.memoryMiB.min).max(LIMITS.memoryMiB.max),
    diskGiB: z.number().int().min(LIMITS.diskGiB.min).max(LIMITS.diskGiB.max)
});

export type ResizeInput = z.infer<typeof resizeSchema>;

export const idleSchema = instanceRef.extend({ minutes: idleMinutes.nullable() });

export const SCHEDULE_CHOICES = ["never", "hourly", "daily", "weekly", "monthly"] as const;

export const scheduleSchema = instanceRef.extend({
    every: z.enum(SCHEDULE_CHOICES),
    /** How long each snapshot is kept; null keeps them until somebody deletes them. */
    keepDays: z.number().int().min(1).max(3650).nullable()
});

export type ScheduleInput = z.infer<typeof scheduleSchema>;

export const commandSchema = instanceRef.extend({ command: z.string().trim().min(1).max(8000) });

/** A path inside a machine: absolute, with no step back and nothing unprintable. */
export const machinePath = z
    .string()
    .max(1024)
    .regex(/^\/[^\u0000-\u001f\u007f]*$/)
    .refine((path) => !path.split("/").some((part) => part === ".." || part === "."));

export const pathSchema = instanceRef.extend({ path: machinePath });

/** The largest file sent into a machine from the screen. */
export const MAX_UPLOAD = 15 * 1024 * 1024;

export const writeFileSchema = pathSchema.extend({
    /** The file's bytes, in base64. */
    content: z
        .string()
        .max(Math.ceil(MAX_UPLOAD / 3) * 4 + 4)
        .regex(/^[A-Za-z0-9+/]*={0,2}$/)
});

export const operationsSchema = z.object({
    connectionId: z.string().uuid().optional(),
    instance: instanceName.optional(),
    before: z.object({ at: z.string().datetime(), id: z.string().uuid() }).optional()
});

export const snapshotSchema = instanceRef.extend({ snapshot: objectName });

export const licenseSchema = instanceRef.extend({
    productKey: productKey.nullable(),
    kmsHost: kmsHost.nullable()
});

export const isoImportSchema = z.object({
    connectionId: z.string().uuid(),
    name: objectName,
    url: z.string().trim().url().max(2000).startsWith("https://")
});
