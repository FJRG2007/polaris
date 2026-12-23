/**
 * A year in review, computed once and kept: one row a person a year, and one
 * setting a year for the instance's totals. While the year is still running a
 * kept answer is recomputed after a day; once it is over it stands.
 */

import { z } from "zod";
import { recapMusic } from "./music";
import * as core from "@polaris/core";
import { Prisma, prisma } from "@polaris/db";
import { getSetting, setSetting } from "@/lib/setting-store";
import { collectInstanceStats, collectRecapStats } from "./stats";

const FRESH_MS = 24 * 60 * 60_000;

export interface Recap {
    readonly year: number;
    readonly stats: core.RecapStats;
    readonly music: core.RecapMusic | null;
    readonly reconnectSpotify: boolean;
    readonly archetype: core.RecapArchetype;
    readonly claimed: boolean;
}

export type RecapAnswer =
    | { readonly state: "none" }
    | { readonly state: "optedOut"; readonly year: number }
    | { readonly state: "ready"; readonly recap: Recap };

function fresh(computedAt: Date, year: number, now: Date): boolean {
    return computedAt >= core.recapRange(year).end || now.getTime() - computedAt.getTime() < FRESH_MS;
}

export async function recapEnabled(userId: string): Promise<boolean> {
    const row = await prisma.userActivitySettings.findUnique({ where: { userId }, select: { yearRecap: true } });
    return row?.yearRecap ?? true;
}

/**
 * Turning it off forgets what was computed. A type whose decoration was already
 * taken keeps its row, emptied, so the decoration stays theirs.
 */
export async function setRecapEnabled(userId: string, enabled: boolean): Promise<void> {
    await prisma.userActivitySettings.upsert({
        where: { userId },
        create: { userId, yearRecap: enabled },
        update: { yearRecap: enabled }
    });
    if (enabled) return;
    await prisma.yearRecap.deleteMany({ where: { userId, claimedAt: null } });
    await prisma.yearRecap.updateMany({ where: { userId }, data: { payload: {}, version: 0 } });
}

/**
 * The year asked for, or the latest one. A year older than the latest is shown
 * only when it was computed at the time.
 */
export async function recapFor(
    userId: string,
    input: { year?: number; timeZone?: string },
    now = new Date()
): Promise<RecapAnswer> {
    const latest = core.latestRecapYear(now);
    if (latest === null) return { state: "none" };
    const year = input.year ?? latest;
    if (year > latest || year < core.FIRST_RECAP_YEAR) return { state: "none" };
    if (!(await recapEnabled(userId))) return { state: "optedOut", year };

    const row = await prisma.yearRecap.findUnique({ where: { userId_year: { userId, year } } });
    if (row && row.version === core.RECAP_VERSION && fresh(row.computedAt, year, now)) {
        const kept = row.payload as unknown as Pick<Recap, "stats" | "music" | "reconnectSpotify">;
        return {
            state: "ready",
            recap: { year, ...kept, archetype: row.archetype as core.RecapArchetype, claimed: row.claimedAt !== null }
        };
    }
    if (!row && year < latest) return { state: "none" };

    const [stats, music] = await Promise.all([
        collectRecapStats(userId, { year, timeZone: core.recapTimeZone(input.timeZone) }),
        recapMusic(userId)
    ]);
    const claimed = Boolean(row?.claimedAt);
    // A claimed type is kept, or the decoration it unlocked would be taken back.
    const archetype = claimed ? (row!.archetype as core.RecapArchetype) : core.recapArchetype(stats);
    const payload = { stats, music: music.music, reconnectSpotify: music.reconnect };
    const data = {
        version: core.RECAP_VERSION,
        payload: payload as unknown as Prisma.InputJsonValue,
        archetype,
        computedAt: now
    };
    await prisma.yearRecap.upsert({
        where: { userId_year: { userId, year } },
        create: { userId, year, ...data },
        update: data
    });
    return { state: "ready", recap: { year, ...payload, archetype, claimed } };
}

const instanceSchema = z.object({
    computedAt: z.coerce.date(),
    version: z.literal(core.RECAP_VERSION),
    stats: z.object({
        people: z.number(),
        messages: z.number(),
        callMinutes: z.number(),
        deploys: z.number(),
        blocked: z.number()
    })
});

export async function instanceRecap(year: number, now = new Date()): Promise<core.RecapInstanceStats> {
    const key = `year.recap.instance.${year}`;
    const stored = await getSetting(key);
    if (stored) {
        try {
            const kept = instanceSchema.safeParse(JSON.parse(stored));
            if (kept.success && fresh(kept.data.computedAt, year, now)) return kept.data.stats;
        } catch {
            // An unreadable value is computed again.
        }
    }
    const stats = await collectInstanceStats(year);
    await setSetting(key, JSON.stringify({ computedAt: now, version: core.RECAP_VERSION, stats }));
    return stats;
}

/** The type's decoration becomes theirs to wear. */
export async function claimRecapDecoration(userId: string, year: number): Promise<string | null> {
    const row = await prisma.yearRecap.findUnique({
        where: { userId_year: { userId, year } },
        select: { archetype: true, claimedAt: true, payload: true }
    });
    if (!row) return null;
    // Nothing to unlock for a year too quiet to be told.
    const { stats } = row.payload as unknown as Partial<Pick<Recap, "stats">>;
    if (!row.claimedAt && !(stats && core.recapEligible(stats))) return null;
    if (!row.claimedAt)
        await prisma.yearRecap.update({ where: { userId_year: { userId, year } }, data: { claimedAt: new Date() } });
    return core.recapDecorationId(row.archetype as core.RecapArchetype);
}

/** The past years that can still be opened. */
export async function recapYears(userId: string): Promise<number[]> {
    const rows = await prisma.yearRecap.findMany({
        where: { userId, version: { gt: 0 } },
        select: { year: true },
        orderBy: { year: "desc" }
    });
    return rows.map((row) => row.year);
}
