/**
 * Watching whether the disks of every machine Polaris manages are failing.
 *
 * Read on a timer (`cron/jobs.ts`): this machine through its host daemon, each
 * server over SSH. The reading is judged by `assess.ts`, kept in one setting so
 * the banner can show it without reaching a server per page view, and told to
 * the administrators when it is news. While the disk that failed is this
 * machine's, Polaris's own data is copied off it at once.
 *
 * A machine that cannot be read keeps its last reading: not being able to ask a
 * disk is not the disk being fine, and not the disk being broken either.
 *
 * Server-only.
 */

import { DISK_HEALTH_SCRIPT } from "./script";
import { HostdClient } from "@polaris/hostd-client";
import { getLocalServerName } from "@/lib/local-server";
import { getSetting, setSetting } from "@/lib/setting-store";
import { LOCAL_MACHINE } from "@/lib/deploy/image-store-lock";
import { copyOwnDataNow } from "@/lib/backups/own-protection";
import { publishNoticeChange } from "@/lib/shell-notices-live";
import { notifyOperators } from "@/lib/notifications/operators";
import { onServer, serversWithDeployments } from "@/lib/deploy/server-space";
import {
    announcedFrom,
    assessDisks,
    isNews,
    shouldBackupNow,
    worstLevel,
    type Announced,
    type DiskFinding,
    type FindingLevel
} from "./assess";
import { actionSentence, findingSentence } from "./words";
import { reportFromHostd, reportFromScript, type DiskHealthReport } from "./report";

const KEY = "deploy.diskHealth";

/** One machine's disks, as last judged. */
export interface DiskHealthReading {
    /** `local`, or the host's id. */
    readonly machine: string;
    readonly name: string | null;
    readonly level: FindingLevel | null;
    readonly findings: readonly DiskFinding[];
    readonly disks: readonly { readonly device: string; readonly model: string | null }[];
    readonly checkedAt: string;
    readonly announced: Announced | null;
    /** When the last emergency copy was started because of this machine. */
    readonly backupAt: number | null;
}

export async function lastDiskHealth(): Promise<DiskHealthReading[]> {
    const raw = await getSetting(KEY).catch(() => null);
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) ? (parsed as DiskHealthReading[]) : [];
    } catch {
        return [];
    }
}

/** This machine's disks through the host daemon; null without one (the limited edition) or when it did not answer. */
async function readLocal(): Promise<DiskHealthReport | null> {
    try {
        return reportFromHostd(await new HostdClient().hostDiskHealth());
    } catch {
        return null;
    }
}

async function readServer(id: string): Promise<DiskHealthReport | null> {
    const said = await onServer(id, DISK_HEALTH_SCRIPT);
    return said === null ? null : reportFromScript(said);
}

/** Tell the administrators, each in their own language. */
async function tell(reading: DiskHealthReading, level: FindingLevel, copying: boolean): Promise<void> {
    const say = (t: Parameters<typeof findingSentence>[0]) => ({
        title: t(level === "critical" ? "diskHealth.criticalTitle" : "diskHealth.warningTitle", {
            server: reading.name ?? t("diskHealth.thisServer")
        }),
        body: [
            ...reading.findings.map((one) => findingSentence(t, one, reading.disks)),
            actionSentence(t, level, copying)
        ].join("\n")
    });
    await notifyOperators({
        permission: "system.manage",
        event: "server.disk-health",
        title: "",
        body: "",
        say,
        level: level === "critical" ? "danger" : "warning",
        actionRequired: true,
        href: `/apps/servers/${encodeURIComponent(reading.machine)}`,
        metadata: { machine: reading.machine },
        condition: `disk-health:${reading.machine}`
    });
}

/**
 * Read every machine, keep what was found, and tell the administrators about
 * anything new. Returns the readings.
 */
export async function watchDiskHealth(now = Date.now()): Promise<DiskHealthReading[]> {
    const before = new Map((await lastDiskHealth()).map((one) => [one.machine, one]));
    const servers = await serversWithDeployments().catch(() => []);
    const machines = [
        { id: LOCAL_MACHINE, name: () => getLocalServerName().catch(() => null), read: readLocal },
        ...servers.map((s) => ({ id: s.id, name: async () => s.name, read: () => readServer(s.id) }))
    ];
    const readings: DiskHealthReading[] = [];
    for (const machine of machines) {
        const kept = before.get(machine.id);
        const report = await machine.read().catch(() => null);
        if (!report) {
            if (kept) readings.push(kept);
            continue;
        }
        const findings = assessDisks(report);
        const level = worstLevel(findings);
        let reading: DiskHealthReading = {
            machine: machine.id,
            name: await machine.name(),
            level,
            findings,
            disks: report.disks.map((one) => ({ device: one.device, model: one.model })),
            checkedAt: new Date(now).toISOString(),
            announced: kept?.announced ?? null,
            backupAt: kept?.backupAt ?? null
        };
        // Polaris's own data is on this machine's disk: copy it off before the
        // disk finishes failing. Another server's failing disk does not hold it.
        const copying =
            machine.id === LOCAL_MACHINE && shouldBackupNow(findings, reading.backupAt, now);
        if (copying) {
            reading = { ...reading, backupAt: now };
            void copyOwnDataNow().catch((error: unknown) => {
                console.error("polaris: could not copy its own data off a failing disk:", error);
            });
        }
        if (level && isNews(findings, kept?.announced ?? null, now)) {
            await tell(reading, level, machine.id === LOCAL_MACHINE).catch((error: unknown) => {
                console.error("polaris: could not report a failing disk:", error);
            });
            reading = { ...reading, announced: announcedFrom(findings, now) };
        } else if (!level) {
            reading = { ...reading, announced: null };
        }
        readings.push(reading);
    }
    await setSetting(KEY, JSON.stringify(readings));
    const levels = (list: Iterable<{ machine: string; level: FindingLevel | null }>) =>
        [...list].map((one) => `${one.machine}:${one.level}`).sort().join(",");
    if (levels(before.values()) !== levels(readings))
        publishNoticeChange({ topic: "disk", reach: { permission: "system.manage" } });
    return readings;
}
