/**
 * A game's rankings among the people the reader can see: their friends and the
 * members of their organizations, less anyone either side has blocked and
 * anyone who opted out. Never the whole instance, and a page at a time.
 *
 * Four tables answer it: today's word from its attempts, the word's all time
 * from the daily standings, another game's today from its match results and its
 * all time from its progress.
 */

import { levelOf } from "./levels";
import { prisma, type Prisma } from "@polaris/db";
import type { PartyKind } from "../party/schema";
import { dayBefore, dayOf, streakShown } from "../daily/day";

export const PAGE = 20;
export type Span = "today" | "all";

export interface Ranked {
    readonly userId: string;
    readonly name: string;
    readonly you: boolean;
    readonly rank: number;
    /** Places gained since yesterday; null where there was no place then. */
    readonly change: number | null;
    /** Daily points for the word, XP earned for another game. */
    readonly points: number;
    readonly level: number;
    readonly xp: number;
    readonly wins: number;
    readonly played: number;
    readonly streak: number;
    /** Fewest guesses for the word, the best score for another game. */
    readonly best: number | null;
    /** Of today's word only. */
    readonly guesses: number | null;
    readonly durationMs: number | null;
}

export interface Board {
    readonly rows: readonly Ranked[];
    /** Where the next page starts, or null at the end. */
    readonly next: string | null;
    /** The reader's own row, sent with the first page wherever they rank. */
    readonly you: Ranked | null;
}

/** Where a page starts: how many came before, and the last row's order. */
export const CURSOR = /^(\d{1,7}):(\d{1,9}):(\d{1,12}):([0-9a-f-]{36})$/;

interface Mark {
    readonly userId: string;
    readonly points: number;
    readonly durationMs: number;
}

interface Found extends Mark {
    readonly name: string;
    readonly wins: number;
    readonly played: number;
    readonly streak: number;
    readonly best: number | null;
    readonly guesses: number | null;
    /** What they stood at yesterday; null where they had no place. */
    readonly before: Mark | null;
}

interface Source {
    page(after: Mark | null, skip: number): Promise<Found[]>;
    mine(userId: string): Promise<Found | null>;
    /** How many of those seen rank above this mark. */
    above(mark: Mark): Promise<number>;
    /** How many ranked above it yesterday; absent where that is not kept. */
    aboveBefore?(mark: Mark): Promise<number>;
}

/** The organizations whose roster this account is on the visible side of: owned,
 *  or a member who is not restricted (the same rule as `colleaguesAmong`). */
async function orgsOf(userId: string): Promise<string[]> {
    const [owned, joined] = await Promise.all([
        prisma.organization.findMany({ where: { ownerId: userId }, select: { id: true } }),
        prisma.organizationMember.findMany({
            where: { userId, restricted: false },
            select: { orgId: true }
        })
    ]);
    return [...new Set([...owned.map((row) => row.id), ...joined.map((row) => row.orgId)])];
}

/** Who, besides the reader, the reader may be ranked among. */
export function visibleTo(userId: string, orgs: readonly string[]) {
    const ids = [...orgs];
    return {
        bannedAt: null,
        NOT: [
            { arcadeProfile: { is: { leaderboardHidden: true } } },
            { blocking: { some: { blockedId: userId } } },
            { blockedBy: { some: { blockerId: userId } } }
        ],
        OR: [
            { friendshipsAsked: { some: { addresseeId: userId, status: "accepted" } } },
            { friendshipsReceived: { some: { requesterId: userId, status: "accepted" } } },
            { orgMemberships: { some: { orgId: { in: ids }, restricted: false } } },
            { ownedOrgs: { some: { id: { in: ids } } } }
        ]
    };
}

type Seen = { OR: [{ userId: string }, { user: ReturnType<typeof visibleTo> }] };
type Column = "points" | "xp" | "pointsBefore" | "xpBefore";

/** Rows ordered by a number held high to low, ties by account. */
const higher = (column: Column, mark: Mark) => ({
    OR: [
        { [column]: { gt: mark.points } },
        { [column]: mark.points, userId: { lt: mark.userId } }
    ]
});
const lower = (column: Column, mark: Mark) => ({
    OR: [
        { [column]: { lt: mark.points } },
        { [column]: mark.points, userId: { gt: mark.userId } }
    ]
});

/** Yesterday's order: what was held before today, or the total where today has
 *  not moved it. */
const higherBefore = (
    today: string,
    mark: Mark,
    column: "points" | "xp",
    held: "pointsBefore" | "xpBefore"
) => ({
    OR: [
        { AND: [{ lastDay: today }, { [held]: { gt: 0 } }, higher(held, mark)] },
        { AND: [{ OR: [{ lastDay: null }, { lastDay: { not: today } }] }, higher(column, mark)] }
    ]
});

const named = { user: { select: { name: true } } } as const;
const standsAt = (userId: string, points: number): Mark => ({ userId, points, durationMs: 0 });

/** Today's word: most points first, then the quickest. */
function wordToday(seen: Seen, today: string): Source {
    const yesterday = dayBefore(today);
    const finished = { finishedAt: { not: null } };
    const after = (mark: Mark) => ({
        OR: [
            { points: { lt: mark.points } },
            { points: mark.points, durationMs: { gt: mark.durationMs } },
            { points: mark.points, durationMs: mark.durationMs, userId: { gt: mark.userId } }
        ]
    });
    const ahead = (mark: Mark) => ({
        OR: [
            { points: { gt: mark.points } },
            { points: mark.points, durationMs: { lt: mark.durationMs } },
            { points: mark.points, durationMs: mark.durationMs, userId: { lt: mark.userId } }
        ]
    });
    const read = async (
        where: Prisma.ArcadeWordAttemptWhereInput,
        take: number
    ): Promise<Found[]> => {
        const rows = await prisma.arcadeWordAttempt.findMany({
            where: { key: today, ...finished, AND: [seen, where] },
            orderBy: [{ points: "desc" }, { durationMs: "asc" }, { userId: "asc" }],
            take,
            select: { userId: true, points: true, durationMs: true, guesses: true, ...named }
        });
        const ids = rows.map((row) => row.userId);
        const [standings, before] = await Promise.all([
            prisma.arcadeDailyStanding.findMany({ where: { game: "word", userId: { in: ids } } }),
            prisma.arcadeWordAttempt.findMany({
                where: { key: yesterday, ...finished, userId: { in: ids } },
                select: { userId: true, points: true, durationMs: true }
            })
        ]);
        return rows.map((row) => {
            const standing = standings.find((each) => each.userId === row.userId) ?? null;
            return {
                userId: row.userId,
                points: row.points,
                durationMs: row.durationMs,
                name: row.user.name,
                wins: standing?.wins ?? 0,
                played: standing?.played ?? 0,
                streak: streakShown(standing, today),
                best: standing?.bestGuesses ?? null,
                guesses: row.guesses.length,
                before: before.find((each) => each.userId === row.userId) ?? null
            };
        });
    };
    const count = (key: string, mark: Mark) =>
        prisma.arcadeWordAttempt.count({
            where: { key, ...finished, AND: [seen, ahead(mark)] }
        });
    return {
        page: (mark) => read(mark ? after(mark) : {}, PAGE + 1),
        mine: async (userId) => (await read({ userId }, 1))[0] ?? null,
        above: (mark) => count(today, mark),
        aboveBefore: (mark) => count(yesterday, mark)
    };
}

function wordAll(seen: Seen, today: string): Source {
    const read = async (
        where: Prisma.ArcadeDailyStandingWhereInput,
        take: number
    ): Promise<Found[]> => {
        const rows = await prisma.arcadeDailyStanding.findMany({
            where: { game: "word", AND: [seen, where] },
            orderBy: [{ points: "desc" }, { userId: "asc" }],
            take,
            include: named
        });
        return rows.map((row) => ({
            ...standsAt(row.userId, row.points),
            name: row.user.name,
            wins: row.wins,
            played: row.played,
            streak: streakShown(row, today),
            best: row.bestGuesses,
            guesses: null,
            before:
                row.lastDay !== today
                    ? standsAt(row.userId, row.points)
                    : row.played > 1
                      ? standsAt(row.userId, row.pointsBefore)
                      : null
        }));
    };
    const count = (where: Prisma.ArcadeDailyStandingWhereInput) =>
        prisma.arcadeDailyStanding.count({ where: { game: "word", AND: [seen, where] } });
    return {
        page: (mark) => read(mark ? lower("points", mark) : {}, PAGE + 1),
        mine: async (userId) => (await read({ userId }, 1))[0] ?? null,
        above: (mark) => count(higher("points", mark)),
        aboveBefore: (mark) => count(higherBefore(today, mark, "points", "pointsBefore"))
    };
}

function gameAll(seen: Seen, game: PartyKind, today: string): Source {
    const read = async (
        where: Prisma.ArcadeGameProgressWhereInput,
        take: number
    ): Promise<Found[]> => {
        const rows = await prisma.arcadeGameProgress.findMany({
            where: { game, AND: [seen, where] },
            orderBy: [{ xp: "desc" }, { userId: "asc" }],
            take,
            include: named
        });
        return rows.map((row) => ({
            ...standsAt(row.userId, row.xp),
            name: row.user.name,
            wins: row.wins,
            played: row.played,
            streak: row.streak,
            best: row.bestScore,
            guesses: null,
            before:
                row.lastDay !== today
                    ? standsAt(row.userId, row.xp)
                    : row.xpBefore > 0
                      ? standsAt(row.userId, row.xpBefore)
                      : null
        }));
    };
    const count = (where: Prisma.ArcadeGameProgressWhereInput) =>
        prisma.arcadeGameProgress.count({ where: { game, AND: [seen, where] } });
    return {
        page: (mark) => read(mark ? lower("xp", mark) : {}, PAGE + 1),
        mine: async (userId) => (await read({ userId }, 1))[0] ?? null,
        above: (mark) => count(higher("xp", mark)),
        aboveBefore: (mark) => count(higherBefore(today, mark, "xp", "xpBefore"))
    };
}

/** Another game's today, summed from the day's results. Grouped rows have no
 *  column to seek past, so its pages skip. */
function gameToday(seen: Seen, game: PartyKind, today: string): Source {
    const where = { game, createdAt: { gte: new Date(`${today}T00:00:00Z`) }, AND: [seen] };
    const read = async (own: Prisma.ArcadeMatchResultWhereInput, take: number, skip: number): Promise<Found[]> => {
        const sums = await prisma.arcadeMatchResult.groupBy({
            by: ["userId"],
            where: { ...where, ...own },
            _sum: { xp: true },
            _count: { userId: true },
            orderBy: [{ _sum: { xp: "desc" } }, { userId: "asc" }],
            take,
            skip
        });
        const ids = sums.map((row) => row.userId);
        const [people, wins] = await Promise.all([
            prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
            prisma.arcadeMatchResult.groupBy({
                by: ["userId"],
                where: { ...where, outcome: "win", userId: { in: ids } },
                _count: { userId: true }
            })
        ]);
        return sums.map((row) => ({
            ...standsAt(row.userId, row._sum.xp ?? 0),
            name: people.find((each) => each.id === row.userId)?.name ?? "",
            wins: wins.find((each) => each.userId === row.userId)?._count.userId ?? 0,
            played: row._count.userId,
            streak: 0,
            best: null,
            guesses: null,
            before: null
        }));
    };
    return {
        page: (_, skip) => read({}, PAGE + 1, skip),
        mine: async (userId) => (await read({ userId }, 1, 0))[0] ?? null,
        above: async (mark) =>
            (
                await prisma.arcadeMatchResult.groupBy({
                    by: ["userId"],
                    where,
                    orderBy: { userId: "asc" },
                    having: {
                        OR: [
                            { xp: { _sum: { gt: mark.points } } },
                            {
                                xp: { _sum: { equals: mark.points } },
                                userId: { lt: mark.userId }
                            }
                        ]
                    }
                })
            ).length
    };
}

export async function leaderboard(
    userId: string,
    game: PartyKind,
    cursor: string | null,
    span: Span = "all",
    now = Date.now()
): Promise<Board> {
    const seen: Seen = { OR: [{ userId }, { user: visibleTo(userId, await orgsOf(userId)) }] };
    const today = dayOf(now);
    const source =
        game === "word"
            ? span === "today"
                ? wordToday(seen, today)
                : wordAll(seen, today)
            : span === "today"
              ? gameToday(seen, game, today)
              : gameAll(seen, game, today);
    const at = cursor ? CURSOR.exec(cursor) : null;
    const skip = at ? Number(at[1]) : 0;
    const after = at
        ? { points: Number(at[2]), durationMs: Number(at[3]), userId: at[4]! }
        : null;
    const [found, mine] = await Promise.all([
        source.page(after, skip),
        after ? null : source.mine(userId)
    ]);
    const page = found.slice(0, PAGE);
    const listed = mine && !page.some((row) => row.userId === mine.userId) ? [...page, mine] : page;
    const levels = await prisma.arcadeGameProgress.findMany({
        where: { game, userId: { in: listed.map((row) => row.userId) } },
        select: { userId: true, xp: true }
    });
    const ranked = async (row: Found, rank: number): Promise<Ranked> => {
        const xp = levels.find((each) => each.userId === row.userId)?.xp ?? 0;
        const was =
            row.before && source.aboveBefore ? (await source.aboveBefore(row.before)) + 1 : null;
        return {
            userId: row.userId,
            name: row.name,
            you: row.userId === userId,
            rank,
            change: was === null ? null : was - rank,
            points: row.points,
            level: levelOf(xp),
            xp,
            wins: row.wins,
            played: row.played,
            streak: row.streak,
            best: row.best,
            guesses: row.guesses,
            durationMs: span === "today" && game === "word" ? row.durationMs : null
        };
    };
    const rows = await Promise.all(page.map((row, index) => ranked(row, skip + index + 1)));
    const last = page.at(-1);
    return {
        rows,
        next:
            found.length > PAGE && last
                ? `${skip + page.length}:${last.points}:${last.durationMs}:${last.userId}`
                : null,
        you:
            rows.find((row) => row.you) ??
            (mine ? await ranked(mine, (await source.above(mine)) + 1) : null)
    };
}
