/**
 * The scheduled work: run the checks that are due, and prune what is old.
 *
 * Bounded on every side: at most `BATCH` checks a pass, `CONCURRENCY` at once,
 * each held to its own timeout (at most fifteen seconds), and no check runs more
 * often than every thirty seconds. Each run writes one sample, kept for a day,
 * and folds into its check's row for the day, which is what the bars read.
 *
 * Server-only.
 */

import * as vantage from "./vantage";
import { addressOf, probe } from "./probe";
import { prisma, type Prisma } from "@polaris/db";
import * as checks from "./checks";
import { tellPages } from "./page-hooks";
import { askServers } from "@/lib/outside-probe";
import { tellCertExpiring, tellMonitor } from "./alerts";
import { DAY_RETENTION_DAYS, SAMPLE_RETENTION_MS, dayStart } from "@polaris/core";
import { pruneRuns, recordMissed, recordUnfinished } from "./checkin-runs";
import { checkinOutcome, missedSlots, type CheckinState } from "./checkins";

const BATCH = 100;
const CONCURRENCY = 8;

const DUE_SELECT = {
    id: true,
    kind: true,
    target: true,
    port: true,
    expectStatus: true,
    keyword: true,
    keywordAbsent: true,
    jsonPath: true,
    jsonExpect: true,
    method: true,
    headers: true,
    requestBody: true,
    followRedirects: true,
    maxLatencyMs: true,
    certWarnDays: true,
    certWarnedFor: true,
    dnsType: true,
    dnsExpect: true,
    intervalSec: true,
    timeoutMs: true,
    nextRunAt: true,
    graceSec: true,
    lastBeatAt: true,
    beatDown: true,
    cron: true,
    timeZone: true,
    runStartedAt: true,
    missedFor: true,
    armedAt: true,
    failAfter: true,
    failStreak: true,
    alertedDownAt: true,
    vantageIds: true,
    name: true,
    createdById: true,
    failingSince: true,
    maintenanceStartsAt: true,
    maintenanceEndsAt: true,
    outages: { where: { endedAt: null }, take: 1, select: { id: true } },
    // The status pages showing it, for their maintenance and their editors.
    links: { select: { component: { select: { id: true, pageId: true } } } }
} as const;

export interface DueCheck {
    id: string;
    kind: string;
    target: string;
    port: number | null;
    expectStatus: number | null;
    keyword: string;
    keywordAbsent?: boolean;
    jsonPath?: string;
    jsonExpect?: string;
    method?: string;
    headers?: string;
    requestBody?: string;
    followRedirects?: boolean;
    maxLatencyMs?: number | null;
    certWarnDays?: number | null;
    certWarnedFor?: Date | null;
    dnsType: string | null;
    dnsExpect: string;
    intervalSec: number;
    timeoutMs: number;
    nextRunAt: Date;
    graceSec?: number;
    lastBeatAt?: Date | null;
    beatDown?: boolean;
    cron?: string;
    timeZone?: string;
    runStartedAt?: Date | null;
    missedFor?: Date | null;
    armedAt?: Date;
    failAfter?: number;
    failStreak?: number;
    alertedDownAt?: Date | null;
    vantageIds?: readonly string[];
    name?: string;
    createdById?: string | null;
    failingSince?: Date | null;
    maintenanceStartsAt?: Date | null;
    maintenanceEndsAt?: Date | null;
    outages?: readonly { id: string }[];
    links?: readonly { component: { id: string; pageId: string } }[];
}

export function specOf(row: DueCheck): checks.CheckSpec {
    return {
        kind: row.kind as checks.CheckKind,
        target: row.target,
        port: row.port,
        expectStatus: row.expectStatus,
        keyword: row.keyword,
        keywordAbsent: row.keywordAbsent,
        jsonPath: row.jsonPath,
        jsonExpect: row.jsonExpect,
        method: row.method,
        headers: row.headers,
        requestBody: row.requestBody,
        followRedirects: row.followRedirects,
        maxLatencyMs: row.maxLatencyMs,
        dnsType: (row.dnsType as checks.DnsType | null) ?? null,
        dnsExpect: row.dnsExpect,
        timeoutMs: row.timeoutMs
    };
}

export function checkinState(row: DueCheck): CheckinState {
    return {
        cron: row.cron ?? "",
        timeZone: row.timeZone ?? "UTC",
        intervalSec: row.intervalSec,
        graceSec: row.graceSec ?? 0,
        armedAt: row.armedAt ?? new Date(0),
        lastBeatAt: row.lastBeatAt ?? null,
        beatDown: row.beatDown ?? false,
        runStartedAt: row.runStartedAt ?? null
    };
}

/** A heartbeat is looked at every minute, however far apart its beats are. */
function intervalOf(row: DueCheck): number {
    if (row.kind !== "push") return row.intervalSec;
    // A cron schedule does not use the interval, so it is looked at every minute.
    return row.cron
        ? checks.PUSH_EVALUATE_SEC
        : Math.min(checks.PUSH_EVALUATE_SEC, row.intervalSec);
}

/**
 * Takes the check for this pass, or says another pass already has.
 *
 * Moves `nextRunAt` on only if it still holds the value this pass read, so two
 * passes that read the same due row - a lease that ran out, a second replica -
 * cannot both probe it and count the run twice in the day's uptime.
 */
async function claim(row: DueCheck): Promise<boolean> {
    const { count } = await prisma.statusCheck.updateMany({
        where: { id: row.id, nextRunAt: row.nextRunAt },
        data: { nextRunAt: checks.nextRunAt(new Date(), intervalOf(row)) }
    });
    return count === 1;
}

/** Whether the monitor's own window, or one of a status page showing it,
 *  covers this instant. */
async function inMaintenance(row: DueCheck, at: Date): Promise<boolean> {
    const { maintenanceStartsAt: from, maintenanceEndsAt: to } = row;
    if (from && to && from <= at && to > at) return true;
    if (!row.links?.length) return false;
    const covering = await prisma.statusMaintenance.count({
        where: {
            OR: row.links.map((link) => ({
                pageId: link.component.pageId,
                componentIds: { has: link.component.id }
            })),
            startsAt: { lte: at },
            endsAt: { gt: at }
        }
    });
    return covering > 0;
}

/** What the other servers this check is made from say, or nothing. */
async function askPlaces(row: DueCheck): Promise<vantage.PlaceResult[]> {
    if (!row.vantageIds?.length || !vantage.asksElsewhere(row.kind)) return [];
    const spec = specOf(row);
    try {
        const web = row.kind === "http";
        const address = await addressOf(web ? new URL(row.target).hostname : row.target);
        if (!address) return [];
        const timeoutMs = checks.clampTimeout(row.timeoutMs);
        const port = row.port ?? checks.defaultPort(spec.kind) ?? 443;
        const said = await askServers(row.vantageIds, {
            address,
            timeoutMs,
            ...(web ? { url: row.target } : { port })
        });
        return said.map((place) => vantage.judgePlace(spec, place));
    } catch (caught) {
        // Asking elsewhere is a second opinion: without it, the check from here stands.
        console.warn(`[monitors] check ${row.id} not made from other servers:`, caught);
        return [];
    }
}

/**
 * The downtime record: an outage opens once the failures reach the monitor's
 * threshold, dated from the first of them, and closes on the next good run.
 * Kept whether or not anybody is being told (a maintenance window still
 * happened).
 */
function outageWrites(
    row: DueCheck,
    outcome: checks.CheckOutcome,
    streak: number,
    at: Date
): Prisma.PrismaPromise<unknown>[] {
    const open = Boolean(row.outages?.length);
    if (outcome.ok) {
        return open
            ? [
                  prisma.monitorOutage.updateMany({
                      where: { checkId: row.id, endedAt: null },
                      data: { endedAt: at }
                  })
              ]
            : [];
    }
    if (open || streak < (row.failAfter ?? checks.DEFAULT_FAIL_AFTER)) return [];
    return [
        prisma.monitorOutage.create({
            data: { checkId: row.id, startedAt: row.failingSince ?? at, error: outcome.error }
        })
    ];
}

async function runOne(row: DueCheck): Promise<void> {
    if (!(await claim(row))) return;
    let outcome: checks.CheckOutcome;
    let places: vantage.PlaceResult[] = [];
    let certExpiresAt: Date | null = null;
    if (row.kind === "push") {
        const state = checkinState(row);
        const now = new Date();
        const beat = checkinOutcome(state, now);
        const missed = missedSlots(state, row.missedFor ?? null, now);
        if (missed.length > 0) await recordMissed(row.id, missed);
        if (beat?.error === "noFinish") await recordUnfinished(row.id);
        // Still waiting for the first report, or for a run to finish.
        if (!beat) return;
        outcome = beat;
    } else {
        const [result, asked] = await Promise.all([probe(specOf(row)), askPlaces(row)]);
        const here = checks.evaluate(specOf(row), result);
        places = asked;
        outcome = vantage.together(here, places);
        if (places.length > 0) places = [{ id: "", name: "", ...here }, ...places];
        if (result.kind === "http" || result.kind === "tcp") {
            certExpiresAt = result.certExpiresAt ?? null;
        }
    }
    const at = new Date();
    const day = dayStart(at);
    // A maintenance window is only asked about when something could be said.
    const muted =
        (!outcome.ok || Boolean(row.alertedDownAt)) && (await inMaintenance(row, at));
    const alert = checks.alertStep({
        ok: outcome.ok,
        failStreak: row.failStreak ?? 0,
        alertedDownAt: row.alertedDownAt ?? null,
        failAfter: row.failAfter ?? 2,
        muted,
        now: at
    });
    const certDue =
        certExpiresAt !== null &&
        Boolean(row.certWarnDays) &&
        checks.certDaysLeft(certExpiresAt, at) <= (row.certWarnDays ?? 0) &&
        row.certWarnedFor?.getTime() !== certExpiresAt.getTime();
    await prisma.$transaction([
        prisma.statusCheck.update({
            where: { id: row.id },
            data: {
                nextRunAt: checks.nextRunAt(at, intervalOf(row)),
                lastStatus: outcome.ok ? "up" : "down",
                lastLatencyMs: outcome.latencyMs,
                lastError: outcome.error,
                lastCheckedAt: at,
                failStreak: alert.failStreak,
                alertedDownAt: alert.alertedDownAt,
                vantageResults: places.length > 0 ? JSON.stringify(places) : null,
                failingSince: outcome.ok ? null : (row.failingSince ?? at),
                ...(certExpiresAt ? { certExpiresAt } : {}),
                ...(certDue ? { certWarnedFor: certExpiresAt } : {})
            }
        }),
        prisma.statusSample.create({
            data: {
                checkId: row.id,
                at,
                ok: outcome.ok,
                latencyMs: outcome.latencyMs,
                error: outcome.error
            }
        }),
        prisma.statusDay.upsert({
            where: { checkId_day: { checkId: row.id, day } },
            create: {
                checkId: row.id,
                day,
                total: 1,
                up: outcome.ok ? 1 : 0,
                latencySum: outcome.ok ? (outcome.latencyMs ?? 0) : 0
            },
            update: {
                total: { increment: 1 },
                up: { increment: outcome.ok ? 1 : 0 },
                latencySum: { increment: outcome.ok ? (outcome.latencyMs ?? 0) : 0 }
            }
        }),
        ...outageWrites(row, outcome, alert.failStreak, at)
    ]);
    // Told after it is recorded: a send that fails never costs the run.
    if (alert.notify) {
        await tellMonitor(row, alert.notify, outcome.error);
        await tellPages(row.links ?? [], row.id, alert.notify, at);
    }
    if (certDue && certExpiresAt) await tellCertExpiring(row, certExpiresAt, at);
}

/** Runs one check now, whatever its schedule says. */
export async function runCheckNow(id: string): Promise<void> {
    const row: DueCheck | null = await prisma.statusCheck.findUnique({
        where: { id },
        select: DUE_SELECT
    });
    if (row) await runOne(row);
}

/** Runs every check that is due, a bounded batch at a time. */
export async function runDueChecks(now = new Date()): Promise<number> {
    const due: DueCheck[] = await prisma.statusCheck.findMany({
        where: { enabled: true, nextRunAt: { lte: now } },
        orderBy: { nextRunAt: "asc" },
        take: BATCH,
        select: DUE_SELECT
    });
    let next = 0;
    const worker = async () => {
        while (next < due.length) {
            const row = due[next++]!;
            try {
                await runOne(row);
            } catch (caught) {
                // A check deleted mid-run, or a database hiccup: the claim
                // already moved nextRunAt, so it runs again at its next interval.
                console.warn(
                    `[monitors] check ${row.id} not recorded:`,
                    (caught as Error).message
                );
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, due.length) }, worker));
    return due.length;
}

/** Drops single results older than a day and daily rollups past the history. */
export async function pruneMonitorHistory(now = new Date()): Promise<void> {
    await prisma.statusSample.deleteMany({
        where: { at: { lt: new Date(now.getTime() - SAMPLE_RETENTION_MS) } }
    });
    await prisma.statusDay.deleteMany({
        where: { day: { lt: new Date(dayStart(now).getTime() - DAY_RETENTION_DAYS * 86_400_000) } }
    });
    await prisma.monitorOutage.deleteMany({
        where: { endedAt: { lt: new Date(now.getTime() - DAY_RETENTION_DAYS * 86_400_000) } }
    });
    await pruneRuns(now);
}
