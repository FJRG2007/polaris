/**
 * Deciding that a disk is failing, from what it said.
 *
 * Pure: a report in, findings out, so every threshold is in this one file and a
 * test can hold each of them. The thresholds are the ones proven tools settled
 * on, because a disk is judged by what it already did, not by a guess about what
 * it will do:
 *
 * - the drive's own verdict failing is failing (`smartctl -H`);
 * - NVMe: any critical-warning bit, spare below its own threshold, wear at or
 *   past the rated 100% (the fields the NVMe spec defines, and the ones Scrutiny
 *   and Netdata alert on); media and data integrity errors when they appeared
 *   or grew in the last week. That count is the disk's whole life and never
 *   goes down, so one old error that has not grown is a warning to keep a
 *   backup, not a disk failing now - judged by whether it grows, the way
 *   smartd reports error counters;
 * - ATA: any pending or uncorrectable sector, and remapped sectors once there
 *   are any (attributes 5, 197, 198 of the set Backblaze found predicts failure
 *   in its fleet statistics);
 * - the kernel reporting medium or I/O errors on a disk the machine keeps data
 *   on (a link reset, or a disk no longer attached, only warns), a filesystem that recorded
 *   errors, or one remounted read-only: the evidence that survives a disk that
 *   has stopped answering SMART, which is the failure that gave no warning.
 */

import type { DiskHealthReport, DiskSmart } from "./report";

export type FindingLevel = "warning" | "critical";

export const FINDING_CODES = [
    "smartFailed",
    "nvmeCritical",
    "spareLow",
    "mediaErrors",
    "mediaErrorsSteady",
    "wornOut",
    "wearHigh",
    "badSectors",
    "remappedSectors",
    "hot",
    "kernelErrors",
    "kernelResets",
    "filesystemErrors",
    "readOnly"
] as const;

export type FindingCode = (typeof FINDING_CODES)[number];

export interface DiskFinding {
    readonly code: FindingCode;
    readonly level: FindingLevel;
    /** The disk, filesystem or mount it is about; null for the machine as a whole. */
    readonly subject: string | null;
    /** The number the finding is about (errors, percent), when it has one. */
    readonly value: number | null;
}

/** Wear at which a person should start planning the replacement. */
export const WEAR_WARNING_PERCENT = 90;
export const WEAR_CRITICAL_PERCENT = 100;
/** Remapped sectors at which a disk is no longer one with a few. */
export const REMAPPED_CRITICAL = 100;
/** How long a lifetime error count that grew stays critical. */
export const GROWTH_WINDOW_MS = 7 * 24 * 60 * 60_000;

/**
 * A disk's lifetime error counts, by `findingKey`: the count, and when it was
 * first seen at that value. Kept with the reading, so a count is judged by
 * whether it grows rather than by being above zero.
 */
export type CounterHistory = Readonly<Record<string, { readonly value: number; readonly changedAt: number }>>;

const counterKey = (device: string) => `mediaErrors:${device}`;

/** The counts in a report, against the ones kept: a count that grew, or was not kept, changed now. */
export function nextCounters(report: DiskHealthReport, kept: CounterHistory, now: number): CounterHistory {
    const next: Record<string, { value: number; changedAt: number }> = {};
    for (const disk of report.disks) {
        const value = disk.smart?.mediaErrors ?? 0;
        if (value <= 0) continue;
        const key = counterKey(disk.device);
        const before = kept[key];
        next[key] = before && value <= before.value ? { value, changedAt: before.changedAt } : { value, changedAt: now };
    }
    return next;
}

const finding = (
    code: FindingCode,
    level: FindingLevel,
    subject: string | null,
    value: number | null = null
): DiskFinding => ({ code, level, subject, value });

function smartFindings(
    device: string,
    smart: DiskSmart,
    counters: CounterHistory | null,
    now: number
): DiskFinding[] {
    const found: DiskFinding[] = [];
    if (smart.passed === false) found.push(finding("smartFailed", "critical", device));
    const warning = smart.criticalWarning ?? 0;
    // Bit 0 is the spare running low, said below; bit 1 is the temperature.
    if ((warning & ~0b11) !== 0) found.push(finding("nvmeCritical", "critical", device, warning));
    if ((warning & 0b10) !== 0) found.push(finding("hot", "warning", device, smart.temperatureC));
    if (
        (warning & 1) !== 0 ||
        (smart.availableSpare !== null &&
            smart.availableSpareThreshold !== null &&
            smart.availableSpare < smart.availableSpareThreshold)
    )
        found.push(finding("spareLow", "critical", device, smart.availableSpare));
    const media = smart.mediaErrors ?? 0;
    if (media > 0) {
        const history = counters?.[counterKey(device)];
        const steady = history !== undefined && media <= history.value && now - history.changedAt >= GROWTH_WINDOW_MS;
        found.push(
            steady
                ? finding("mediaErrorsSteady", "warning", device, media)
                : finding("mediaErrors", "critical", device, media)
        );
    }
    const used = smart.percentageUsed ?? 0;
    if (used >= WEAR_CRITICAL_PERCENT) found.push(finding("wornOut", "critical", device, used));
    else if (used >= WEAR_WARNING_PERCENT) found.push(finding("wearHigh", "warning", device, used));
    const bad = (smart.pending ?? 0) + (smart.uncorrectable ?? 0);
    if (bad > 0) found.push(finding("badSectors", "critical", device, bad));
    const remapped = smart.reallocated ?? 0;
    if (remapped >= REMAPPED_CRITICAL)
        found.push(finding("remappedSectors", "critical", device, remapped));
    else if (remapped > 0) found.push(finding("remappedSectors", "warning", device, remapped));
    return found;
}

/** Devices that are never a disk holding data: loop images (snaps), optical drives, RAM disks, network blocks, floppies. */
const NOT_A_DISK = /^(loop|sr|ram|zram|nbd|fd)\d/;
/** Whole-disk names, so a partition (`sda1`, `nvme0n1p2`, `mmcblk0p1`) is read as its disk. */
const WHOLE_DISK = /^(nvme\d+n\d+|mmcblk\d+|(?:sd|vd|xvd|hd)[a-z]+)/;
/** The link to a disk dropping and being re-established: a cable or a port as often as the disk. */
const LINK_TROUBLE =
    /hard resetting link|exception emask|nvme.*(timeout|abort|resetting controller|controller reset)/i;

/** The device a kernel line is about, when it names one: `dev sda,`, `(device dm-0)`, `[sda]`, `nvme0n1:`. */
export function kernelLineDevice(line: string): string | null {
    const named =
        /\bdev(?:ice)?\s+([a-z][a-z0-9-]*)/i.exec(line) ??
        /\[((?:sd|vd|xvd|hd)[a-z]+)\]/.exec(line) ??
        /^((?:nvme\d+n\d+|mmcblk\d+)\S*?):/.exec(line);
    return named?.[1]?.toLowerCase() ?? null;
}

/** What one kernel line says: a failed read or write, one on a disk no longer listed, or a link reset. */
export type KernelLineKind = "failed" | "detached" | "reset";

/**
 * What one kernel line is about, or null when it is about something that is
 * not a disk this machine keeps data on (a loop image, an optical drive with no
 * disc). A disk the machine no longer lists (a stick pulled out, a card reader,
 * or a disk that dropped off the bus) and a link reset (as often a cable or a
 * port) only warn: a disk that is really failing says so in its own words too.
 */
export function kernelLineKind(line: string, disks: readonly string[]): KernelLineKind | null {
    const device = kernelLineDevice(line);
    if (device && NOT_A_DISK.test(device)) return null;
    if (LINK_TROUBLE.test(line)) return "reset";
    const whole = device ? WHOLE_DISK.exec(device)?.[1] : undefined;
    if (whole && disks.length > 0 && !disks.includes(whole)) return "detached";
    return "failed";
}

/**
 * Everything wrong with a machine's disks, worst first. Empty is healthy.
 * Without `counters` every lifetime error count is news, as on a first reading.
 */
export function assessDisks(
    report: DiskHealthReport,
    counters: CounterHistory | null = null,
    now = Date.now()
): DiskFinding[] {
    const found: DiskFinding[] = [];
    for (const disk of report.disks) {
        if (disk.smart) found.push(...smartFindings(disk.device, disk.smart, counters, now));
    }
    const devices = report.disks.map((one) => one.device);
    const kinds = report.kernel.map((line) => kernelLineKind(line, devices));
    const count = (kind: KernelLineKind) => kinds.filter((one) => one === kind).length;
    const failed = count("failed");
    const errors = failed + count("detached");
    const resets = count("reset");
    if (errors > 0)
        found.push(finding("kernelErrors", failed > 0 ? "critical" : "warning", null, errors));
    if (resets > 0) found.push(finding("kernelResets", "warning", null, resets));
    for (const one of report.readOnly) found.push(finding("readOnly", "critical", one.mount));
    for (const one of report.filesystems)
        found.push(finding("filesystemErrors", "warning", one.device, one.errors));
    return found.sort((a, b) => Number(b.level === "critical") - Number(a.level === "critical"));
}

/** The worst level among findings, or null for a healthy machine. */
export function worstLevel(findings: readonly DiskFinding[]): FindingLevel | null {
    if (findings.some((one) => one.level === "critical")) return "critical";
    return findings.length > 0 ? "warning" : null;
}

/** One finding's identity, without its number: a count that grows is the same
 *  finding, and so is one that has stopped growing (only its level differs). */
export const findingKey = (one: DiskFinding): string =>
    `${one.code === "mediaErrorsSteady" ? "mediaErrors" : one.code}:${one.subject ?? ""}`;

export interface Announced {
    /** `findingKey` -> level, as last said. */
    readonly levels: Readonly<Record<string, FindingLevel>>;
    /** `findingKey` -> its number, as last said. Absent on a record from before counts were kept. */
    readonly values?: Readonly<Record<string, number | null>>;
    readonly at: number;
}

/**
 * How a finding's number gets worse: a count or wear that grows, a spare that
 * shrinks, a warning bit that was not set. A temperature moves both ways every
 * reading, so it never makes the same finding news again.
 */
const WORSENS: Readonly<Record<FindingCode, (now: number, before: number) => boolean>> = {
    smartFailed: () => false,
    nvmeCritical: (now, before) => (now & ~before) !== 0,
    spareLow: (now, before) => now < before,
    mediaErrors: (now, before) => now > before,
    mediaErrorsSteady: (now, before) => now > before,
    wornOut: (now, before) => now > before,
    wearHigh: (now, before) => now > before,
    badSectors: (now, before) => now > before,
    remappedSectors: (now, before) => now > before,
    hot: () => false,
    kernelErrors: (now, before) => now > before,
    kernelResets: (now, before) => now > before,
    filesystemErrors: (now, before) => now > before,
    readOnly: () => false
};

/**
 * Whether the findings are worse than `last`: a finding that was not there, a
 * warning that became critical, or a number that moved the bad way. Most of what
 * a disk counts (media errors, bad sectors) only ever goes up, so the same number
 * a day later is the same disk, not a new failure: saying it again every day is
 * noise somebody learns to ignore, and the next real change is lost in it.
 */
function worseThan(findings: readonly DiskFinding[], last: Announced): boolean {
    return findings.some((one) => {
        const key = findingKey(one);
        const before = last.levels[key];
        if (before === undefined || (before === "warning" && one.level === "critical")) return true;
        const counted = last.values?.[key];
        return counted != null && one.value !== null && WORSENS[one.code](one.value, counted);
    });
}

/** Whether the findings are news: anything worse than the last time somebody was told. */
export function isNews(findings: readonly DiskFinding[], last: Announced | null): boolean {
    if (findings.length === 0) return false;
    return !last || worseThan(findings, last);
}

export function announcedFrom(findings: readonly DiskFinding[], now: number): Announced {
    return {
        levels: Object.fromEntries(findings.map((one) => [findingKey(one), one.level])),
        values: Object.fromEntries(findings.map((one) => [findingKey(one), one.value])),
        at: now
    };
}

/**
 * What was last said, with the counts it was judged on. A record from before
 * counts were kept takes them from the findings kept with it, so a count that
 * stayed put is not announced again the first time it is read after the update.
 */
export function withCounts(said: Announced | null, kept: readonly DiskFinding[]): Announced | null {
    if (!said || said.values) return said;
    return { ...said, values: announcedFrom(kept, said.at).values };
}

/**
 * What the last emergency copy was taken for. A copy taken before that was kept
 * counts as taken for the findings kept with it: the next one waits for
 * something worse.
 */
export function copiedFor(
    backupFor: Announced | null | undefined,
    backupAt: number | null,
    kept: readonly DiskFinding[]
): Announced | null {
    if (backupFor) return backupFor;
    return backupAt !== null && kept.length > 0 ? announcedFrom(kept, backupAt) : null;
}

/**
 * Whether to take an emergency copy now: something critical that no copy was
 * taken for yet, or that got worse since. The scheduled backups keep copying
 * after that; this one exists for the moment a disk starts failing.
 */
export function shouldBackupNow(
    findings: readonly DiskFinding[],
    lastCopy: Announced | null
): boolean {
    if (worstLevel(findings) !== "critical") return false;
    return !lastCopy || worseThan(findings, lastCopy);
}
