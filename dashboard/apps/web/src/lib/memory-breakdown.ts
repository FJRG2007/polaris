/**
 * What holds a Linux machine's memory, from `/proc/meminfo` and, where ZFS is
 * loaded, the ARC's own statistics.
 *
 * `MemAvailable` counts the page cache as available and knows nothing of the
 * ARC, so a ZFS machine reads as nearly full while most of it is a cache that
 * shrinks on demand. The ARC above its floor (`c_min`) is counted as available
 * here, as htop does.
 *
 * Pure, so the arithmetic is asserted in a test.
 */

/** The figures a reading is made from, in bytes (`HugePages_Total` is a count). */
export interface MemoryFigures {
    readonly MemTotal?: number | null;
    readonly MemAvailable?: number | null;
    readonly MemFree?: number | null;
    readonly Buffers?: number | null;
    readonly Cached?: number | null;
    readonly SReclaimable?: number | null;
    readonly SUnreclaim?: number | null;
    readonly Shmem?: number | null;
    readonly AnonPages?: number | null;
    readonly KernelStack?: number | null;
    readonly PageTables?: number | null;
    readonly HugePages_Total?: number | null;
    readonly Hugepagesize?: number | null;
    readonly arcSize?: number | null;
    readonly arcMin?: number | null;
    /** Resident memory of every virtual machine process. */
    readonly vmRss?: number | null;
}

/** The parts of what is used, and of what is given back when asked for. */
export const USED_PARTS = ["processes", "vms", "shared", "kernel", "arc", "hugepages", "other"] as const;
export const RECLAIMABLE_PARTS = ["cache", "arcCache", "free"] as const;
export type MemoryPart = (typeof USED_PARTS)[number] | (typeof RECLAIMABLE_PARTS)[number];

export interface MemoryBreakdown {
    readonly used: Readonly<Partial<Record<(typeof USED_PARTS)[number], number>>>;
    readonly reclaimable: Readonly<Partial<Record<(typeof RECLAIMABLE_PARTS)[number], number>>>;
}

/** The part of the ARC given back under pressure. */
function arcShrinkable(figures: MemoryFigures): number {
    return Math.max(0, (figures.arcSize ?? 0) - (figures.arcMin ?? 0));
}

/** Memory in use: what is not available, less the ARC that would be given back. */
export function memoryUsed(figures: MemoryFigures): number | null {
    const { MemTotal: total, MemAvailable: available } = figures;
    if (total === null || total === undefined || available === null || available === undefined) return null;
    return Math.max(0, total - available - arcShrinkable(figures));
}

/** Where it went. Null where the machine did not say enough (not Linux). */
export function memoryBreakdown(figures: MemoryFigures): MemoryBreakdown | null {
    const used = memoryUsed(figures);
    const anonymous = figures.AnonPages;
    if (used === null || anonymous === null || anonymous === undefined) return null;
    const vms = figures.vmRss ?? 0;
    const shrinkable = arcShrinkable(figures);
    const parts = {
        processes: Math.max(0, anonymous - vms),
        vms,
        shared: figures.Shmem ?? 0,
        kernel: (figures.SUnreclaim ?? 0) + (figures.KernelStack ?? 0) + (figures.PageTables ?? 0),
        arc: (figures.arcSize ?? 0) - shrinkable,
        hugepages: (figures.HugePages_Total ?? 0) * (figures.Hugepagesize ?? 0)
    };
    const known = Object.values(parts).reduce((sum, value) => sum + value, 0);
    return {
        used: nonZero({ ...parts, other: Math.max(0, used - known) }),
        reclaimable: nonZero({
            cache: Math.max(
                0,
                (figures.Cached ?? 0) + (figures.Buffers ?? 0) + (figures.SReclaimable ?? 0) - (figures.Shmem ?? 0)
            ),
            arcCache: shrinkable,
            free: figures.MemFree ?? 0
        })
    };
}

/** Parts under a mebibyte say nothing. */
function nonZero<T extends Record<string, number>>(parts: T): Partial<T> {
    return Object.fromEntries(Object.entries(parts).filter(([, value]) => value >= 1024 * 1024)) as Partial<T>;
}

/** The meminfo lines read, as the probe and the local reader name them. */
export const MEMINFO_KEYS = [
    "MemTotal",
    "MemAvailable",
    "MemFree",
    "Buffers",
    "Cached",
    "SReclaimable",
    "SUnreclaim",
    "Shmem",
    "AnonPages",
    "KernelStack",
    "PageTables",
    "HugePages_Total",
    "Hugepagesize"
] as const;
