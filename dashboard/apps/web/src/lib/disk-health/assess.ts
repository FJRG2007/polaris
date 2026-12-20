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

/** How long a finding that stays critical waits before it is said again. */
export const REMIND_AFTER_MS = 24 * 60 * 60_000;
/** How long after one emergency copy another is not started for the same machine. */
export const BACKUP_COOLDOWN_MS = 6 * 60 * 60_000;

export interface Announced {
    /** `findingKey` -> level, as last said. */
    readonly levels: Readonly<Record<string, FindingLevel>>;
    readonly at: number;
}

/**
 * Whether the findings are news: one that was not there, or got worse, since the
 * last time somebody was told - or a critical one still standing a day later,
 * because a disk that is still failing is not something to hear about once.
 */
export function isNews(
    findings: readonly DiskFinding[],
    last: Announced | null,
    now: number
): boolean {
    if (findings.length === 0) return false;
    if (!last) return true;
    const worse = findings.some((one) => {
        const before = last.levels[findingKey(one)];
        return before === undefined || (before === "warning" && one.level === "critical");
    });
    if (worse) return true;
    return worstLevel(findings) === "critical" && now - last.at >= REMIND_AFTER_MS;
}

export function announcedFrom(findings: readonly DiskFinding[], now: number): Announced {
    return {
        levels: Object.fromEntries(findings.map((one) => [findingKey(one), one.level])),
        at: now
    };
}

/** Whether to take an emergency copy now: something critical, and not just done. */
export function shouldBackupNow(
    findings: readonly DiskFinding[],
    lastStartedAt: number | null,
    now: number
): boolean {
    if (worstLevel(findings) !== "critical") return false;
    return lastStartedAt === null || now - lastStartedAt >= BACKUP_COOLDOWN_MS;
}
