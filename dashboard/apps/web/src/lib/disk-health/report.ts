/**
 * What a machine's disks said about themselves, in one shape whether Polaris
 * read it through its own host daemon or over SSH.
 *
 * The daemon answers JSON (`crates/polaris-hostd/src/disk_health.rs`); a server
 * answers the lines of `DISK_HEALTH_SCRIPT`. Both end here as a
 * `DiskHealthReport`, which `assess.ts` turns into findings. Nothing in this
 * file decides whether a disk is failing: it only reads what was said.
 */

import { z } from "zod";

/** The health a disk reports about itself; every field is null when it did not say. */
export interface DiskSmart {
    /** The drive's own overall verdict, or null when it gave none. */
    readonly passed: boolean | null;
    /** NVMe critical warning bits. */
    readonly criticalWarning: number | null;
    readonly availableSpare: number | null;
    readonly availableSpareThreshold: number | null;
    readonly percentageUsed: number | null;
    /** NVMe media and data integrity errors. */
    readonly mediaErrors: number | null;
    /** ATA 5, 197 and 198: remapped, waiting to be remapped, could not be read. */
    readonly reallocated: number | null;
    readonly pending: number | null;
    readonly uncorrectable: number | null;
    readonly temperatureC: number | null;
}

export interface DiskFacts {
    /** The kernel's name for it: `nvme0n1`, `sda`. */
    readonly device: string;
    readonly kind: "nvme" | "other";
    readonly model: string | null;
    readonly sizeBytes: number | null;
    readonly smart: DiskSmart | null;
}

export interface DiskHealthReport {
    readonly disks: readonly DiskFacts[];
    /** Kernel lines about failing I/O, oldest first. */
    readonly kernel: readonly string[];
    /** Filesystems that recorded errors, by device. */
    readonly filesystems: readonly { readonly device: string; readonly errors: number }[];
    /** Filesystems mounted read-only that are not meant to be. */
    readonly readOnly: readonly { readonly mount: string; readonly device: string }[];
}

/** Most of each list kept, so a strange machine cannot make an unbounded report. */
const MAX_DISKS = 64;
const MAX_KERNEL = 20;
const MAX_LINE = 300;

const size = z.number().finite().nonnegative().nullable().optional();

const hostdSchema = z.object({
    disks: z
        .array(
            z.object({
                device: z.string().min(1).max(64),
                kind: z.enum(["nvme", "other"]),
                model: z.string().nullable().optional(),
                sizeBytes: size,
                smart: z
                    .object({
                        criticalWarning: z.number().int().min(0),
                        availableSpare: z.number().min(0),
                        availableSpareThreshold: z.number().min(0),
                        percentageUsed: z.number().min(0),
                        mediaErrors: z.number().min(0),
                        temperatureC: z.number().nullable().optional()
                    })
                    .nullable()
                    .optional(),
                smartctl: z.string().nullable().optional()
            })
        )
        .max(MAX_DISKS),
    kernel: z.array(z.string()).max(1000).optional(),
    filesystems: z.array(z.object({ device: z.string(), errors: z.number().min(0) })).optional()
});

const NONE: DiskSmart = {
    passed: null,
    criticalWarning: null,
    availableSpare: null,
    availableSpareThreshold: null,
    percentageUsed: null,
    mediaErrors: null,
    reallocated: null,
    pending: null,
    uncorrectable: null,
    temperatureC: null
};

const number = (text: string | undefined): number | null => {
    if (text === undefined) return null;
    const value = Number(text.replace(/,/g, "").trim());
    return Number.isFinite(value) ? value : null;
};

/**
 * What `smartctl -H -A -i` printed: the NVMe block and the ATA attribute table
 * both. Null when it printed nothing this understands, so a tool that failed to
 * run is not read as a disk that passed.
 */
export function parseSmartctl(text: string): DiskSmart | null {
    const found: { -readonly [K in keyof DiskSmart]: DiskSmart[K] } = { ...NONE };
    let any = false;
    const set = <K extends keyof DiskSmart>(key: K, value: DiskSmart[K]) => {
        if (value === null) return;
        found[key] = value;
        any = true;
    };
    for (const raw of text.split("\n")) {
        const line = raw.trim();
        const verdict = /^SMART overall-health self-assessment test result:\s*(\S+)/i.exec(line);
        if (verdict) {
            set("passed", verdict[1]!.toUpperCase().startsWith("PASSED"));
            continue;
        }
        const scsi = /^SMART Health Status:\s*(\S+)/i.exec(line);
        if (scsi) {
            set("passed", scsi[1]!.toUpperCase() === "OK");
            continue;
        }
        const nvme = /^([A-Za-z ]+?):\s+(0x[0-9a-fA-F]+|[\d,.-]+)(?=\s|%|$)/.exec(line);
        if (nvme) {
            const value = nvme[2]!.startsWith("0x") ? parseInt(nvme[2]!, 16) : number(nvme[2]);
            switch (nvme[1]!.toLowerCase()) {
                case "critical warning":
                    set("criticalWarning", value);
                    break;
                case "available spare":
                    set("availableSpare", value);
                    break;
                case "available spare threshold":
                    set("availableSpareThreshold", value);
                    break;
                case "percentage used":
                    set("percentageUsed", value);
                    break;
                case "media and data integrity errors":
                    set("mediaErrors", value);
                    break;
                case "temperature":
                    set("temperatureC", value);
                    break;
            }
            continue;
        }
        // ID# ATTRIBUTE_NAME FLAGS VALUE WORST THRESH TYPE UPDATED WHEN_FAILED RAW_VALUE
        const columns = line.split(/\s+/);
        if (columns.length >= 10 && /^\d+$/.test(columns[0]!)) {
            const raw = number(columns[9]);
            if (columns[0] === "5") set("reallocated", raw);
            else if (columns[0] === "197") set("pending", raw);
            else if (columns[0] === "198") set("uncorrectable", raw);
        }
    }
    return any ? found : null;
}

const clip = (line: string) => line.trim().slice(0, MAX_LINE);

/** The daemon's answer, or null when it is not one this understands. */
export function reportFromHostd(value: unknown): DiskHealthReport | null {
    const parsed = hostdSchema.safeParse(value);
    if (!parsed.success) return null;
    const body = parsed.data;
    return {
        disks: body.disks.map((disk) => ({
            device: disk.device,
            kind: disk.kind,
            model: disk.model ?? null,
            sizeBytes: disk.sizeBytes ?? null,
            // Its own health log first; smartctl's reading for a disk with none.
            smart: disk.smart
                ? { ...NONE, ...disk.smart, temperatureC: disk.smart.temperatureC ?? null }
                : disk.smartctl
                  ? parseSmartctl(disk.smartctl)
                  : null
        })),
        kernel: (body.kernel ?? []).slice(-MAX_KERNEL).map(clip),
        filesystems: (body.filesystems ?? []).filter((one) => one.errors > 0),
        readOnly: []
    };
}

/** The lines `DISK_HEALTH_SCRIPT` printed. Anything else on a line is ignored. */
export function reportFromScript(output: string): DiskHealthReport {
    const disks = new Map<string, { model: string | null; size: number | null; text: string[] }>();
    const kernel: string[] = [];
    const filesystems: { device: string; errors: number }[] = [];
    const readOnly: { mount: string; device: string }[] = [];
    for (const line of output.split("\n")) {
        const at = line.indexOf("=");
        if (at < 1 || !line.startsWith("dh_")) continue;
        const key = line.slice(0, at);
        const [first = "", ...rest] = line.slice(at + 1).split("\t");
        if (key === "dh_disk" && disks.size < MAX_DISKS) {
            const sectors = number(rest[1]);
            disks.set(first, {
                model: rest[0]?.trim() || null,
                size: sectors === null ? null : sectors * 512,
                text: []
            });
        } else if (key === "dh_smart") disks.get(first)?.text.push(rest.join("\t"));
        else if (key === "dh_kernel") kernel.push(clip(line.slice(at + 1)));
        else if (key === "dh_fserr") {
            const errors = number(rest[0]);
            if (first && errors !== null && errors > 0) filesystems.push({ device: first, errors });
        } else if (key === "dh_ro" && first) readOnly.push({ mount: first, device: rest[0] ?? "" });
    }
    return {
        disks: [...disks].map(([device, one]) => ({
            device,
            kind: device.startsWith("nvme") ? "nvme" : "other",
            model: one.model,
            sizeBytes: one.size,
            smart: one.text.length > 0 ? parseSmartctl(one.text.join("\n")) : null
        })),
        kernel: kernel.slice(-MAX_KERNEL),
        filesystems,
        readOnly
    };
}
