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
import { inBatches } from "@/lib/chat/bounded";
import { ownDataOffsite, prepareOwnCopy, runOwnCopy } from "@/lib/backups/own-protection";
import { publishNoticeChange } from "@/lib/shell-notices-live";
import { notifyOperators } from "@/lib/notifications/operators";
import { onServer, serversWithDeployments } from "@/lib/deploy/server-space";
import {
    announcedFrom,
    assessDisks,
    copiedFor,
    isNews,
    nextCounters,
    withCounts,
    shouldBackupNow,
    worstLevel,
    type Announced,
    type CounterHistory,
    type DiskFinding,
    type FindingLevel
} from "./assess";
import { actionSentence, findingSentence, type OwnCopy } from "./words";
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
    /** What the disks said when it was. Absent on a reading from before it was kept. */
    readonly backupFor?: Announced | null;
    /** Lifetime error counts and when each last grew. Missing on readings kept before it existed. */
    readonly counters?: CounterHistory;
}

/**
 * The counts a kept reading stands for. One kept before counts were recorded
 * still names the ones it found: those were already there, so they count as
 * old rather than as growing now.
 */
function keptCounters(kept: DiskHealthReading | undefined): CounterHistory {
    if (!kept) return {};
    if (kept.counters) return kept.counters;
    const carried: Record<string, { value: number; changedAt: number }> = {};
    for (const one of kept.findings) {
        if (one.code === "mediaErrors" && one.subject && one.value)
            carried[`mediaErrors:${one.subject}`] = { value: one.value, changedAt: 0 };
    }
    return carried;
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
async function tell(reading: DiskHealthReading, level: FindingLevel, copy: OwnCopy): Promise<void> {
    const say = (t: Parameters<typeof findingSentence>[0]) => ({
        title: t(level === "critical" ? "diskHealth.criticalTitle" : "diskHealth.warningTitle", {
            server: reading.name ?? t("diskHealth.thisServer")
        }),
        body: [
            ...reading.findings.map((one) => findingSentence(t, one, reading.disks)),
            actionSentence(t, level, copy)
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

interface Watched {
    readonly id: string;
    readonly name: () => Promise<string | null>;
    readonly read: () => Promise<DiskHealthReport | null>;
}

/** Servers read over SSH at once: enough that a few unreachable ones do not hold up the rest. */
const SERVER_LANES = 6;

/** Read and judge one machine, start the emergency copy and tell the administrators when due. */
async function watchOne(
    machine: Watched,
    kept: DiskHealthReading | undefined,
    now: number
): Promise<DiskHealthReading | null> {
    const report = await machine.read().catch(() => null);
    if (!report) return kept ?? null;
    const counters = nextCounters(report, keptCounters(kept), now);
    const findings = assessDisks(report, counters, now);
    const level = worstLevel(findings);
    let reading: DiskHealthReading = {
        machine: machine.id,
        name: await machine.name(),
        level,
        findings,
        disks: report.disks.map((one) => ({ device: one.device, model: one.model })),
        checkedAt: new Date(now).toISOString(),
        announced: withCounts(kept?.announced ?? null, kept?.findings ?? []),
        backupAt: kept?.backupAt ?? null,
        backupFor: copiedFor(kept?.backupFor, kept?.backupAt ?? null, kept?.findings ?? []),
        counters
    };
    const local = machine.id === LOCAL_MACHINE;
    // Polaris's own data is on this machine's disk: copy it off before the
    // disk finishes failing. Another server's failing disk does not hold it.
    let started: OwnCopy = null;
    if (local && shouldBackupNow(findings, reading.backupFor ?? null)) {
        const target = await prepareOwnCopy().catch((error: unknown) => {
            console.error("polaris: could not prepare a copy of its own data:", error);
            return null;
        });
        if (target) {
            reading = { ...reading, backupAt: now, backupFor: announcedFrom(findings, now) };
            started = target.offsite ? "offsite" : "local";
            void runOwnCopy(target.resourceId).then((status) => {
                if (status === "failed")
                    console.error("polaris: could not copy its own data off a failing disk");
            });
        }
    }
    if (level && isNews(findings, reading.announced)) {
        let copy = started;
        if (!copy && local && reading.backupAt !== null)
            copy = (await ownDataOffsite().catch(() => false)) ? "offsite" : "local";
        await tell(reading, level, copy).catch((error: unknown) => {
            console.error("polaris: could not report a failing disk:", error);
        });
        reading = { ...reading, announced: announcedFrom(findings, now) };
    } else if (!level) {
        reading = { ...reading, announced: null };
    }
    return reading;
}

/**
 * Read every machine, keep what was found, and tell the administrators about
 * anything new. Returns the readings.
 *
 * This machine goes first and is kept at once, since its failure is the one
 * that starts a copy; the servers follow a few at a time.
 */
export async function watchDiskHealth(now = Date.now()): Promise<DiskHealthReading[]> {
    const before = new Map((await lastDiskHealth()).map((one) => [one.machine, one]));
    const servers = await serversWithDeployments().catch(() => []);
    const local = await watchOne(
        { id: LOCAL_MACHINE, name: () => getLocalServerName().catch(() => null), read: readLocal },
        before.get(LOCAL_MACHINE),
        now
    );
    const keptServers = servers.flatMap((s) => before.get(s.id) ?? []);
    if (local && local !== before.get(LOCAL_MACHINE))
        await setSetting(KEY, JSON.stringify([local, ...keptServers])).catch(() => undefined);
    const read = await inBatches(servers, SERVER_LANES, (s) =>
        watchOne(
            { id: s.id, name: async () => s.name, read: () => readServer(s.id) },
            before.get(s.id),
            now
        )
    );
    const readings = [local, ...read].filter((one): one is DiskHealthReading => one !== null);
    await setSetting(KEY, JSON.stringify(readings));
    const levels = (list: Iterable<{ machine: string; level: FindingLevel | null }>) =>
        [...list]
            .map((one) => `${one.machine}:${one.level}`)
            .sort()
            .join(",");
    if (levels(before.values()) !== levels(readings))
        publishNoticeChange({ topic: "disk", reach: { permission: "system.manage" } });
    return readings;
}
