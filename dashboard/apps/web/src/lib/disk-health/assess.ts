/**
 * Deciding that a disk is failing, from what it said.
 *
 * Pure: a report in, findings out, so every threshold is in this one file and a
 * test can hold each of them. The thresholds are the ones proven tools settled
 * on, because a disk is judged by what it already did, not by a guess about what
 * it will do:
 *
 * - the drive's own verdict failing is failing (`smartctl -H`);
 * - NVMe: any critical-warning bit, any media and data integrity error, spare
 *   below its own threshold, wear at or past the rated 100% (the fields the NVMe
 *   spec defines, and the ones Scrutiny and Netdata alert on);
 * - ATA: any pending or uncorrectable sector, and remapped sectors once there
 *   are any (attributes 5, 197, 198 of the set Backblaze found predicts failure
 *   in its fleet statistics);
 * - the kernel reporting medium or I/O errors, a filesystem that recorded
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
    "wornOut",
    "wearHigh",
    "badSectors",
    "remappedSectors",
    "hot",
    "kernelErrors",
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

const finding = (
    code: FindingCode,
    level: FindingLevel,
    subject: string | null,
    value: number | null = null
): DiskFinding => ({ code, level, subject, value });

function smartFindings(device: string, smart: DiskSmart): DiskFinding[] {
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
    if ((smart.mediaErrors ?? 0) > 0)
        found.push(finding("mediaErrors", "critical", device, smart.mediaErrors));
    const used = smart.percentageUsed ?? 0;
    if (used >= WEAR_CRITICAL_PERCENT) found.push(finding("wornOut", "critical", device, used));
    else if (used >= WEAR_WARNING_PERCENT) found.push(finding("wearHigh", "warning", device, used));
    const bad = (smart.pending ?? 0) + (smart.uncorrectable ?? 0);
    if (bad > 0) found.push(finding("badSectors", "critical", device, bad));
    const remapped = smart.reallocated ?? 0;
    if (remapped >= REMAPPED_CRITICAL) found.push(finding("remappedSectors", "critical", device, remapped));
    else if (remapped > 0) found.push(finding("remappedSectors", "warning", device, remapped));
    return found;
}

/** Everything wrong with a machine's disks, worst first. Empty is healthy. */
export function assessDisks(report: DiskHealthReport): DiskFinding[] {
    const found: DiskFinding[] = [];
    for (const disk of report.disks) {
        if (disk.smart) found.push(...smartFindings(disk.device, disk.smart));
    }
    if (report.kernel.length > 0)
        found.push(finding("kernelErrors", "critical", null, report.kernel.length));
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

/** One finding's identity, without its number: a count that grows is the same finding. */
export const findingKey = (one: DiskFinding): string => `${one.code}:${one.subject ?? ""}`;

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
