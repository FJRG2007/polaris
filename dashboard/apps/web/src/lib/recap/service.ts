/**
 * A year in review, computed once and kept: one row a person a year, and one
 * setting a year for the instance's totals. While the year is still running a
 * kept answer is recomputed after a day; once it is over it stands.
 *
 * Two things are not settled with the rest. The names of chats and people are
 * read again every time, so locking or blocking takes them out at once. And
 * music that is missing is asked for again while the year is being announced -
 * only then, since a provider answers for its last twelve months.
 */

import { z } from "zod";
import { gameImage } from "./art";
import * as core from "@polaris/core";
import { coalescer } from "@/lib/coalesce";
import { Prisma, prisma } from "@polaris/db";
import { recapMusic, type MusicAnswer } from "./music";
import { getSetting, setSetting } from "@/lib/setting-store";
import { getProfileStyle } from "@/lib/profile-style-service";
import {
    collectInstanceStats,
    collectRecapStats,
    recapPlaces,
    type RecapConversation
} from "./stats";

const FRESH_MS = 24 * 60 * 60_000;
/** The last time zone on Earth ends its year this long after UTC does. */
const LAST_ZONE_MS = 12 * 60 * 60_000;
/** How long a provider that failed or had nothing is left alone. */
const MUSIC_RETRY_MS = 60_000;
/** How long a first visitor waits for the instance's totals before going without. */
const INSTANCE_WAIT_MS = 4_000;

export interface Recap {
    readonly year: number;
    readonly stats: core.RecapStats;
    readonly music: core.RecapMusic | null;
    readonly reconnectSpotify: boolean;
    readonly archetype: core.RecapArchetype;
    /** The type's decoration is on their profile now, not only taken once. */
    readonly worn: boolean;
}

export type RecapAnswer =
    | { readonly state: "none" }
    | { readonly state: "optedOut"; readonly year: number }
    | { readonly state: "ready"; readonly recap: Recap };

interface KeptMusic {
    readonly music: core.RecapMusic | null;
    readonly reconnectSpotify: boolean;
    readonly musicOutcome: MusicAnswer["outcome"];
    readonly musicAt: string;
}

/** What a row's payload holds: `stats` names no chat or person, `conversations` has only their ids. */
interface Kept extends KeptMusic {
    readonly stats: core.RecapStats;
    readonly conversations: readonly RecapConversation[];
}

const asJson = (kept: Kept): Prisma.InputJsonValue => kept as unknown as Prisma.InputJsonValue;

async function musicNow(
    userId: string,
    before: Partial<KeptMusic>,
    announced: boolean,
    now: Date
): Promise<KeptMusic> {
    if (!announced)
        return {
            music: before.music ?? null,
            reconnectSpotify: false,
            musicOutcome: before.musicOutcome ?? "unasked",
            musicAt: before.musicAt ?? now.toISOString()
        };
    const answer = await recapMusic(userId);
    return {
        music: answer.music ?? (answer.outcome === "failed" ? (before.music ?? null) : null),
        reconnectSpotify: answer.reconnect,
        musicOutcome: answer.outcome,
        musicAt: now.toISOString()
    };
}

/** With no provider to ask, asking again costs nothing, so a new link counts at once. */
function musicDue(kept: Kept, now: Date): boolean {
    if (kept.music) return false;
    return (
        kept.musicOutcome === "unasked" ||
        now.getTime() - Date.parse(kept.musicAt) >= MUSIC_RETRY_MS
    );
}

function fresh(computedAt: Date, year: number, now: Date): boolean {
    const settled = core.recapRange(year).end.getTime() + LAST_ZONE_MS;
    return computedAt.getTime() >= settled || now.getTime() - computedAt.getTime() < FRESH_MS;
}

async function wears(userId: string, archetype: core.RecapArchetype): Promise<boolean> {
    const { decoration } = await getProfileStyle(userId);
    return decoration === core.recapDecorationId(archetype);
}

/** Pictures are found as the answer is served, so recaps kept without them have them too. */
function illustrated(stats: core.RecapStats): core.RecapStats {
    return {
        ...stats,
        topGames: stats.topGames.map((game) => ({ ...game, image: gameImage(game.name) }))
    };
}

export async function recapEnabled(userId: string): Promise<boolean> {
    const row = await prisma.userActivitySettings.findUnique({
        where: { userId },
        select: { yearRecap: true }
    });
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

/** Whether /year has that year for this account, without computing it. A year
 *  older than the latest is there only when it was computed at the time. */
export async function recapOpenable(
    userId: string,
    year: number,
    now = new Date()
): Promise<boolean> {
    const latest = core.latestRecapYear(now);
    if (latest === null || year > latest || year < core.FIRST_RECAP_YEAR) return false;
    if (year === latest) return true;
    const row = await prisma.yearRecap.findUnique({
        where: { userId_year: { userId, year } },
        select: { year: true }
    });
    return row !== null;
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

    const announced = core.announcedRecapYear(now) === year;
    const row = await prisma.yearRecap.findUnique({ where: { userId_year: { userId, year } } });
    if (row && row.version === core.RECAP_VERSION && fresh(row.computedAt, year, now)) {
        let kept = row.payload as unknown as Kept;
        const [places, music] = await Promise.all([
            recapPlaces(userId, kept.conversations),
            announced && musicDue(kept, now) ? musicNow(userId, kept, announced, now) : null
        ]);
        if (music) {
            kept = { ...kept, ...music };
            // By version as well, so a recap turned off meanwhile stays emptied.
            await prisma.yearRecap.updateMany({
                where: { userId, year, version: core.RECAP_VERSION },
                data: { payload: asJson(kept) }
            });
        }
        const archetype = row.archetype as core.RecapArchetype;
        return {
            state: "ready",
            recap: {
                year,
                stats: illustrated({ ...kept.stats, ...places }),
                music: kept.music,
                reconnectSpotify: announced && kept.reconnectSpotify,
                archetype,
                worn: await wears(userId, archetype)
            }
        };
    }
    if (!row && year < latest) return { state: "none" };

    const before = (row?.payload ?? {}) as unknown as Partial<Kept>;
    const [{ stats, conversations }, music] = await Promise.all([
        collectRecapStats(userId, { year, timeZone: core.recapTimeZone(input.timeZone) }),
        musicNow(userId, before, announced, now)
    ]);
    // A claimed type is kept, or the decoration it unlocked would be taken back.
    const archetype = row?.claimedAt
        ? (row.archetype as core.RecapArchetype)
        : core.recapArchetype(stats);
    const data = {
        version: core.RECAP_VERSION,
        payload: asJson({
            stats: { ...stats, topChannels: [], topPeople: [] },
            conversations,
            ...music
        }),
        archetype,
        computedAt: now
    };
    await prisma.yearRecap.upsert({
        where: { userId_year: { userId, year } },
        create: { userId, year, ...data },
        update: data
    });
    return {
        state: "ready",
        recap: {
            year,
            stats: illustrated(stats),
            music: music.music,
            reconnectSpotify: music.reconnectSpotify,
            archetype,
            worn: await wears(userId, archetype)
        }
    };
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

// Held a while after it settles, so a visitor who read the old value just before
// the new one was stored does not count everything again.
const instanceCounts = coalescer<core.RecapInstanceStats>({ ttlMs: 60_000 });

async function keptInstance(key: string): Promise<z.infer<typeof instanceSchema> | null> {
    const stored = await getSetting(key);
    if (!stored) return null;
    try {
        return instanceSchema.safeParse(JSON.parse(stored)).data ?? null;
    } catch {
        // An unreadable value is computed again.
        return null;
    }
}

/**
 * The instance's totals. They read whole tables, so one count runs at a time
 * and is not waited for: the last totals are answered meanwhile, or null when
 * there are none yet and the first count is slow.
 */
export async function instanceRecap(
    year: number,
    now = new Date()
): Promise<core.RecapInstanceStats | null> {
    const key = `year.recap.instance.${year}`;
    const kept = await keptInstance(key);
    if (kept && fresh(kept.computedAt, year, now)) return kept.stats;
    const counting = instanceCounts.run(key, async () => {
        const stats = await collectInstanceStats(year);
        await setSetting(
            key,
            JSON.stringify({ computedAt: now, version: core.RECAP_VERSION, stats })
        );
        return stats;
    });
    if (kept) {
        counting.catch((caught: unknown) =>
            console.warn("polaris: the year's totals were not counted:", caught)
        );
        return kept.stats;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), INSTANCE_WAIT_MS);
    });
    return Promise.race([counting, patience]).finally(() => clearTimeout(timer));
}

/** The type's decoration becomes theirs to wear. */
export async function claimRecapDecoration(userId: string, year: number): Promise<string | null> {
    const row = await prisma.yearRecap.findUnique({
        where: { userId_year: { userId, year } },
        select: { archetype: true, claimedAt: true, payload: true }
    });
    if (!row) return null;
    // Nothing to unlock for a year too quiet to be told.
    const { stats } = row.payload as unknown as Partial<Kept>;
    if (!row.claimedAt && !(stats && core.recapEligible(stats))) return null;
    if (!row.claimedAt)
        await prisma.yearRecap.update({
            where: { userId_year: { userId, year } },
            data: { claimedAt: new Date() }
        });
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
