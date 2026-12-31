"use server";

/**
 * The disk warning every administrator sees on every screen, and the button on
 * it that hands back what Polaris can safely remove.
 *
 * Gated like the servers screen: how a machine's disk is used, and pruning it,
 * belongs to whoever manages the system. Answers empty rather than redirecting,
 * because this is asked from a banner on every page.
 */

import { z } from "zod";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { runScheduledJob } from "@/lib/cron/scheduler";
import { requireAdmin, requireUser, sessionCan, type SessionUser } from "@/lib/session";
import type { DiskFinding } from "@/lib/disk-health/assess";
import { lastDiskHealth } from "@/lib/disk-health/service";
import { canRepair, scheduleRepair } from "@/lib/disk-health/repair";
import { worstLevel } from "@/lib/disk-health/assess";
import { actionSentence, findingSentence, type OwnCopy } from "@/lib/disk-health/words";
import { copyOwnDataNow, ownDataOffsite } from "@/lib/backups/own-protection";
import { activeMoves, type ActiveMoveView } from "@/lib/storage-moves/service";
import {
    freeDiskSpace,
    keepDiskReading,
    lastDiskReadings,
    readDisk,
    type DiskReading
} from "@/lib/deploy/disk-watch";

/** A reading older than this is read again before it is shown. */
const STALE_MS = 30 * 60_000;

const machineSchema = z.union([z.literal("local"), z.string().uuid()]);

async function manager(): Promise<SessionUser | null> {
    const user = await requireUser();
    return (await sessionCan(user, "system.manage")) ? user : null;
}

/** The machines whose disk is low or critical, as last read. */
export async function diskAlertsAction(): Promise<DiskReading[]> {
    if (!(await manager())) return [];
    let readings = await lastDiskReadings();
    const newest = Math.max(0, ...readings.map((one) => Date.parse(one.checkedAt) || 0));
    if (readings.length === 0 || Date.now() - newest > STALE_MS) {
        const watched = await runScheduledJob("disk-watch").catch(() => null);
        if (Array.isArray(watched)) readings = watched as DiskReading[];
    }
    return readings.filter((one) => one.level !== "ok");
}

/**
 * The data moves still under way, so a warning about a disk can say that room is
 * on its way back - or that it is not, until somebody removes the original.
 * Whether the reader may answer that is the storage screen's rule (admins).
 */
export async function diskMovesAction(): Promise<{ moves: ActiveMoveView[]; canAnswer: boolean }> {
    const user = await manager();
    if (!user) return { moves: [], canAnswer: false };
    const moves = await activeMoves().catch(() => []);
    return { moves, canAnswer: user.isAdmin };
}

/** Free what Polaris can on one machine, and read its disk again. */
export async function freeDiskSpaceAction(
    machine: string
): Promise<{ freed?: number; busy?: boolean; reading?: DiskReading | null; error?: string }> {
    const user = await manager();
    const t = await getTranslations("components");
    if (!user) return { error: t("diskAlert.notAllowed") };
    const parsed = machineSchema.safeParse(typeof machine === "string" ? machine.trim() : machine);
    if (!parsed.success) return { error: t("diskAlert.unknownServer") };

    const freed = await freeDiskSpace(parsed.data).catch(() => null);
    if (freed === null) return { error: t("diskAlert.unreachable") };
    if (freed === "busy") return { busy: true };
    const reading = await readDisk(parsed.data).catch(() => null);
    if (reading) await keepDiskReading(reading).catch(() => undefined);
    await recordAudit({
        actorId: user.id,
        action: "server.space.reclaimed",
        targetType: "host",
        targetId: parsed.data,
        metadata: { freed }
    });
    return { freed, reading };
}

/** A machine with a failing disk, in the reader's words. */
export interface DiskHealthAlert {
    readonly machine: string;
    readonly name: string;
    readonly level: "warning" | "critical";
    /** Which disk and what is wrong with it, one sentence each. */
    readonly lines: string[];
    /** What the lines were written from, so a dismissal outlives a new reading or language. */
    readonly findings: readonly DiskFinding[];
    readonly action: string;
    /** Whether this reader may start the copy (the Backups app is admin-only). */
    readonly canBackup: boolean;
    /** Whether restarting it with a full check would mend what is wrong. */
    readonly canRepair: boolean;
}

/** The machines whose disks are failing, as last read. Empty for who cannot act on it. */
export async function diskHealthAction(): Promise<DiskHealthAlert[]> {
    const user = await manager();
    if (!user) return [];
    const t = await getTranslations("notices");
    // A lifetime error counter that has not grown in a week is history, not an
    // alarm: it stays on the server's disk health, but no longer follows the
    // reader onto every screen, since nothing they do can make it go away.
    const failing = (await lastDiskHealth())
        .map((one) => {
            const findings = one.findings.filter((finding) => finding.code !== "mediaErrorsSteady");
            return { ...one, findings, level: worstLevel(findings) };
        })
        .filter((one) => one.level !== null);
    const copied = failing.some((one) => one.machine === "local" && one.backupAt !== null);
    const offsite = copied ? await ownDataOffsite().catch(() => false) : false;
    const ownCopy = (machine: string, backupAt: number | null): OwnCopy =>
        machine === "local" && backupAt !== null ? (offsite ? "offsite" : "local") : null;
    return failing.map((one) => {
        const level = one.level ?? "warning";
        return {
            machine: one.machine,
            name: one.name || t("diskHealth.thisServer"),
            level,
            lines: one.findings.map((finding) => findingSentence(t, finding, one.disks)),
            findings: one.findings,
            // The same sentence the notice carries: the local machine's own
            // data is copied by Polaris, a server's is not.
            action: actionSentence(t, level, ownCopy(one.machine, one.backupAt)),
            canBackup: user.isAdmin,
            canRepair: canRepair(one.findings)
        };
    });
}

/** Copy Polaris's own data off this machine now, from the failing-disk warning. */
export async function copyOwnDataAction(): Promise<{
    started: boolean;
    offsite?: boolean;
    error?: string;
}> {
    const user = await requireAdmin();
    const t = await getTranslations("components");
    const result = await copyOwnDataNow().catch(() => ({
        status: "failed" as const,
        offsite: false
    }));
    if (result.status !== "started") return { started: false, error: t("diskHealth.copyFailed") };
    await recordAudit({
        actorId: user.id,
        action: "server.disk-health.copied",
        targetType: "host",
        targetId: "local",
        metadata: { offsite: result.offsite }
    });
    return { started: true, offsite: result.offsite };
}

/** Restart a server so its file systems are mended before anything uses them. */
export async function repairDiskAction(machine: string): Promise<{ error?: string }> {
    const user = await manager();
    const t = await getTranslations("components");
    if (!user) return { error: t("diskAlert.notAllowed") };
    const parsed = machineSchema.safeParse(machine);
    const reading = parsed.success
        ? (await lastDiskHealth()).find((one) => one.machine === parsed.data)
        : undefined;
    if (!reading) return { error: t("diskAlert.unknownServer") };
    if (!canRepair(reading.findings)) return { error: t("diskHealth.repair.notNow") };
    const answer = await scheduleRepair(reading.machine);
    if (answer !== "scheduled") return { error: t(`diskHealth.repair.${answer}`) };
    await recordAudit({
        actorId: user.id,
        action: "server.disk-health.repair",
        targetType: "host",
        targetId: reading.machine
    });
    return {};
}
