/**
 * The outage rows of the routers' internet lines: written by the alerts pass,
 * read by Router > Connectivity and each router's internet page.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { outageWrites } from "./line-history";
import { forgetSettingReads, getSettings } from "@/lib/setting-store";
import { outagesKey, parseOutages, type Outage, type Watches } from "./rules";

export const LINE_RETENTION_DAYS = 400;
/** How far back the Connectivity screen reads. */
export const HISTORY_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;
/** Rows one screen read carries at most: more than a month of constant flapping. */
const MAX_ROWS = 10_000;
const LATEST = 10;

/** Outages an earlier version kept as a setting, moved into the table once. */
async function importKept(routerIds: readonly string[]): Promise<void> {
    const kept = await getSettings(routerIds.map(outagesKey));
    for (const routerId of routerIds) {
        const raw = kept.get(outagesKey(routerId));
        if (raw === undefined) continue;
        const rows = parseOutages(raw).map((one) => ({
            routerId,
            line: one.line,
            startedAt: new Date(one.from),
            endedAt: one.to === null ? null : new Date(one.to)
        }));
        // Together, so a failed pass never imports the same outages twice.
        await prisma.$transaction([
            prisma.routerLineOutage.createMany({ data: rows }),
            prisma.setting.deleteMany({ where: { key: outagesKey(routerId) } })
        ]);
        forgetSettingReads();
    }
}

/** One pass's writes. `routerIds` are the equipment Polaris still manages. */
export async function recordLineOutages(
    watches: Watches,
    routerIds: readonly string[],
    now: number
): Promise<void> {
    await importKept(routerIds);
    const open = await prisma.routerLineOutage.findMany({
        where: { endedAt: null },
        select: { id: true, routerId: true, line: true, startedAt: true }
    });
    const writes = outageWrites(
        open.map((row) => ({ ...row, startedAt: row.startedAt.getTime() })),
        watches,
        now
    );
    for (const one of writes.close)
        await prisma.routerLineOutage.update({
            where: { id: one.id },
            data: { endedAt: new Date(one.endedAt) }
        });
    if (writes.open.length > 0)
        await prisma.routerLineOutage.createMany({
            data: writes.open.map((one) => ({ ...one, startedAt: new Date(one.startedAt) }))
        });
    // An empty list may be a list that could not be read: nothing is dropped for it.
    await prisma.routerLineOutage.deleteMany({
        where: {
            OR: [
                { endedAt: { lt: new Date(now - LINE_RETENTION_DAYS * DAY_MS) } },
                ...(routerIds.length > 0 ? [{ routerId: { notIn: [...routerIds] } }] : [])
            ]
        }
    });
}

function outageOf(row: { line: string; startedAt: Date; endedAt: Date | null }): Outage {
    return {
        line: row.line,
        from: row.startedAt.getTime(),
        to: row.endedAt?.getTime() ?? null
    };
}

/** A router's latest outages, newest first. */
export async function recentOutages(routerId: string): Promise<Outage[]> {
    const rows = await prisma.routerLineOutage.findMany({
        where: { routerId },
        orderBy: { startedAt: "desc" },
        take: LATEST,
        select: { line: true, startedAt: true, endedAt: true }
    });
    return rows.map(outageOf);
}

/** Every outage of these routers that reaches into the history window, newest first. */
export async function historyOutages(
    routerIds: readonly string[],
    now: number
): Promise<(Outage & { routerId: string })[]> {
    if (routerIds.length === 0) return [];
    const rows = await prisma.routerLineOutage.findMany({
        where: {
            routerId: { in: [...routerIds] },
            OR: [{ endedAt: null }, { endedAt: { gte: new Date(now - HISTORY_DAYS * DAY_MS) } }]
        },
        // Open ones first: the cap never hides a line that is down now.
        orderBy: [{ endedAt: { sort: "desc", nulls: "first" } }, { startedAt: "desc" }],
        take: MAX_ROWS,
        select: { routerId: true, line: true, startedAt: true, endedAt: true }
    });
    return rows
        .map((row) => ({ ...outageOf(row), routerId: row.routerId }))
        .sort((a, b) => b.from - a.from);
}
