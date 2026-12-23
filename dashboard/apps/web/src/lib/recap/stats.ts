/**
 * One person's year, counted in the database.
 *
 * Every read is bounded by the year and grouped or counted where the rows are.
 * Chat is end-to-end encrypted: nothing here selects a message's body or its
 * ciphertext, and only the unsealed reaction table is read.
 */

import * as core from "@polaris/core";
import { blockedBy } from "@/lib/blocks";
import { Prisma, prisma } from "@polaris/db";
import { reachableChannels } from "@/lib/chat/access";

/** How many conversations are looked at to find the top places and people. */
const CHANNELS_READ = 60;
const TOP = 3;
const TOP_LIST = 5;
/** Deployments that never shipped anything. */
const UNSHIPPED = ["queued", "building", "deploying", "failed", "cancelled", "rolled_back"];

export interface RecapOptions {
    readonly year: number;
    readonly timeZone: string;
}

/** A conversation somebody wrote in, by id: who and what it is, is asked each time it is shown. */
export interface RecapConversation {
    readonly id: string;
    readonly count: number;
}

export interface CollectedRecap {
    readonly stats: core.RecapStats;
    readonly conversations: readonly RecapConversation[];
}

export async function collectRecapStats(
    userId: string,
    { year, timeZone }: RecapOptions
): Promise<CollectedRecap> {
    const { start, end } = core.recapRange(year, timeZone);
    const inYear = { gte: start, lt: end };
    const [{ conversations, ...chat }, calls, games, tasks, reactions, counts] = await Promise.all([
        chatStats(userId, start, end, timeZone),
        callStats(userId, start, end),
        gameStats(userId, year, inYear),
        taskStats(userId, start, end, timeZone),
        reactionStats(userId, start, end),
        Promise.all([
            prisma.note.count({ where: { userId, createdAt: inYear } }),
            prisma.officeDocument.count({
                where: { ownerId: userId, createdById: userId, createdAt: inYear }
            }),
            prisma.mailMessage.count({
                where: {
                    account: { userId },
                    folder: { role: "sent" },
                    draft: false,
                    sentAt: inYear
                }
            }),
            prisma.calendarObject.count({
                where: {
                    calendar: {
                        ownerId: userId,
                        kind: { in: ["local", "remote"] },
                        trashedAt: null
                    },
                    component: "VEVENT",
                    deletedAt: null,
                    startsAt: inYear
                }
            }),
            prisma.deployment.count({
                where: { triggeredById: userId, createdAt: inYear, status: { notIn: UNSHIPPED } }
            }),
            prisma.polarUsage.count({ where: { userId, createdAt: inYear } }),
            prisma.agentRun.count({ where: { startedById: userId, createdAt: inYear } }),
            prisma.automationRun.count({
                where: { automation: { userId }, test: false, queuedAt: inYear }
            }),
            prisma.placeAutomationRun.count({
                where: { automation: { ownerId: userId }, startedAt: inYear }
            })
        ])
    ]);
    const [
        notes,
        documents,
        mailSent,
        events,
        deploys,
        aiAnswers,
        agentRuns,
        automations,
        placeRuns
    ] = counts;
    const stats = {
        ...chat,
        ...(await recapPlaces(userId, conversations)),
        ...calls,
        ...games,
        ...tasks,
        topReactions: reactions,
        notes,
        documents,
        mailSent,
        events,
        deploys,
        aiAnswers,
        agentRuns,
        automationRuns: automations + placeRuns
    };
    return { stats, conversations };
}

type Counted = { readonly bucket: string; readonly count: number };

/** `column` (stored as UTC) in the reader's own time zone. */
function local(column: Prisma.Sql, timeZone: string): Prisma.Sql {
    return Prisma.sql`((${column} AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone})`;
}

async function chatStats(userId: string, start: Date, end: Date, timeZone: string) {
    const mine = Prisma.sql`"authorId" = ${userId}::uuid AND "createdAt" >= ${start} AND "createdAt" < ${end} AND "kind" = 'text' AND "deletedAt" IS NULL`;
    const at = local(Prisma.sql`"createdAt"`, timeZone);
    const where = {
        authorId: userId,
        createdAt: { gte: start, lt: end },
        kind: "text",
        deletedAt: null
    };
    const [days, hours, channels] = await Promise.all([
        prisma.$queryRaw<
            Counted[]
        >`SELECT to_char(${at}, 'YYYY-MM-DD') AS "bucket", COUNT(*)::int AS "count" FROM "ChatMessage" WHERE ${mine} GROUP BY 1`,
        prisma.$queryRaw<
            Counted[]
        >`SELECT EXTRACT(HOUR FROM ${at})::int::text AS "bucket", COUNT(*)::int AS "count" FROM "ChatMessage" WHERE ${mine} GROUP BY 1`,
        prisma.chatMessage.groupBy({
            by: ["channelId"],
            where,
            _count: { channelId: true },
            orderBy: { _count: { channelId: "desc" } },
            take: CHANNELS_READ
        })
    ]);

    const messagesByMonth = Array.from({ length: 12 }, () => 0);
    for (const day of days) {
        const month = Number(day.bucket.slice(5, 7)) - 1;
        if (month >= 0 && month < 12) messagesByMonth[month]! += day.count;
    }
    const busiest = [...days].sort(
        (a, b) => b.count - a.count || a.bucket.localeCompare(b.bucket)
    )[0];
    const hour = [...hours].sort(
        (a, b) => b.count - a.count || Number(a.bucket) - Number(b.bucket)
    )[0];
    return {
        messages: days.reduce((sum, day) => sum + day.count, 0),
        messagesByMonth,
        busiestDay: busiest ? { date: busiest.bucket, count: busiest.count } : null,
        busiestHour: hour ? Number(hour.bucket) : null,
        activeDays: days.length,
        conversations: channels.map((row) => ({ id: row.channelId, count: row._count.channelId }))
    };
}

/**
 * The named conversations and the people written to most, as of now. A locked
 * chat never shows up, nor one no longer open to them, nor anybody blocked.
 */
export async function recapPlaces(
    userId: string,
    ranked: readonly RecapConversation[]
): Promise<Pick<core.RecapStats, "topChannels" | "topPeople">> {
    const topChannels: { name: string; count: number; kind: string }[] = [];
    const people: { id: string; count: number }[] = [];
    if (ranked.length === 0) return { topChannels, topPeople: [] };
    const ids = ranked.map((row) => row.id);
    const [rows, reachable] = await Promise.all([
        prisma.chatChannel.findMany({
            where: { id: { in: ids } },
            select: {
                id: true,
                name: true,
                kind: true,
                members: { where: { userId }, select: { locked: true } }
            }
        }),
        reachableChannels({ id: userId }, ids)
    ]);
    const byId = new Map(rows.filter((row) => reachable.has(row.id)).map((row) => [row.id, row]));
    const direct = ranked.filter(
        (row) => byId.get(row.id)?.kind === "dm" && !byId.get(row.id)!.members[0]?.locked
    );
    const others = direct.length
        ? await prisma.chatChannelMember.findMany({
              where: { channelId: { in: direct.map((row) => row.id) }, userId: { not: userId } },
              select: { channelId: true, userId: true }
          })
        : [];
    const otherIn = new Map(others.map((row) => [row.channelId, row.userId]));
    for (const row of ranked) {
        const channel = byId.get(row.id);
        if (!channel || channel.members[0]?.locked) continue;
        if (channel.kind === "dm") {
            const other = otherIn.get(row.id);
            if (other) people.push({ id: other, count: row.count });
        } else if (channel.name.trim() && topChannels.length < TOP) {
            topChannels.push({ name: channel.name, count: row.count, kind: channel.kind });
        }
    }
    const blocked = await blockedBy(
        userId,
        people.map((person) => person.id)
    );
    const kept = people.filter((person) => !blocked.has(person.id)).slice(0, TOP);
    const users = kept.length
        ? await prisma.user.findMany({
              where: { id: { in: kept.map((person) => person.id) } },
              select: { id: true, name: true }
          })
        : [];
    const names = new Map(users.map((user) => [user.id, user.name]));
    const topPeople = kept.flatMap((person) => {
        const name = names.get(person.id);
        return name ? [{ id: person.id, name, count: person.count }] : [];
    });
    return { topChannels, topPeople };
}

async function callStats(userId: string, start: Date, end: Date) {
    const [row] = await prisma.$queryRaw<{ calls: number; seconds: number; longest: number }[]>`
        SELECT COUNT(DISTINCT "meetingId")::int AS "calls",
               COALESCE(SUM(GREATEST(EXTRACT(EPOCH FROM (COALESCE("leftAt", "lastSeenAt") - "joinedAt")), 0)), 0)::int AS "seconds",
               COALESCE(MAX(GREATEST(EXTRACT(EPOCH FROM (COALESCE("leftAt", "lastSeenAt") - "joinedAt")), 0)), 0)::int AS "longest"
        FROM "MeetingParticipant"
        WHERE "userId" = ${userId}::uuid AND "admission" = 'admitted' AND "joinedAt" >= ${start} AND "joinedAt" < ${end}`;
    return {
        calls: row?.calls ?? 0,
        callSeconds: row?.seconds ?? 0,
        longestCallSeconds: row?.longest ?? 0
    };
}

/**
 * Game time is kept as one running total per game, so only a game first seen
 * this year can be said to have been played this year. One played again after New
 * Year counts what its total was when the year closed (`addPlaytime`, in UTC).
 */
async function gameStats(userId: string, year: number, played: { gte: Date; lt: Date }) {
    const { start, end } = core.recapRange(year);
    const settings = await prisma.userActivitySettings.findUnique({
        where: { userId },
        select: { games: true, hiddenGames: true }
    });
    if (settings && !settings.games) return { gameSeconds: 0, topGames: [], arcadeGames: 0 };
    const hidden = new Set(hiddenNames(settings?.hiddenGames));
    const [rows, arcadeGames] = await Promise.all([
        prisma.userGameTime.findMany({
            where: {
                userId,
                createdAt: { gte: start, lt: end },
                OR: [{ lastReportAt: { lt: end } }, { closedYear: null }, { closedYear: year }]
            },
            select: {
                key: true,
                name: true,
                seconds: true,
                lastReportAt: true,
                closedYear: true,
                closedSeconds: true
            },
            orderBy: { seconds: "desc" },
            take: 500
        }),
        prisma.arcadeSessionPlayer.count({ where: { userId, joinedAt: played } })
    ]);
    const shown = rows
        .filter((row) => !hidden.has(row.key.toLowerCase()) && !hidden.has(row.name.toLowerCase()))
        .map((row) => ({
            name: row.name,
            seconds:
                row.lastReportAt >= end && row.closedYear === year
                    ? (row.closedSeconds ?? 0)
                    : row.seconds
        }))
        .filter((row) => row.seconds > 0)
        .sort((a, b) => b.seconds - a.seconds);
    return {
        gameSeconds: shown.reduce((sum, row) => sum + row.seconds, 0),
        topGames: shown.slice(0, TOP_LIST).map((row) => ({ name: row.name, count: row.seconds })),
        arcadeGames
    };
}

/** The hidden games, whatever shape they were stored in: names or `{ key, name }`. */
function hiddenNames(stored: string | undefined): string[] {
    try {
        const list: unknown = JSON.parse(stored ?? "[]");
        if (!Array.isArray(list)) return [];
        return list
            .flatMap((entry: unknown) =>
                typeof entry === "string"
                    ? [entry]
                    : Object.values((entry ?? {}) as Record<string, unknown>)
            )
            .filter((value): value is string => typeof value === "string")
            .map((value) => value.toLowerCase());
    } catch {
        return [];
    }
}

async function taskStats(userId: string, start: Date, end: Date, timeZone: string) {
    const months = await prisma.$queryRaw<Counted[]>`
        SELECT EXTRACT(MONTH FROM ${local(Prisma.sql`t."completedAt"`, timeZone)})::int::text AS "bucket", COUNT(*)::int AS "count"
        FROM "TaskAssignee" a JOIN "Task" t ON t."id" = a."taskId"
        WHERE a."userId" = ${userId}::uuid AND t."completedAt" >= ${start} AND t."completedAt" < ${end}
        GROUP BY 1`;
    const top = [...months].sort(
        (a, b) => b.count - a.count || Number(a.bucket) - Number(b.bucket)
    )[0];
    return {
        tasksDone: months.reduce((sum, month) => sum + month.count, 0),
        busiestTaskMonth: top ? Number(top.bucket) - 1 : null
    };
}

async function reactionStats(userId: string, start: Date, end: Date): Promise<core.RecapRanked[]> {
    const rows = await prisma.chatReaction.groupBy({
        by: ["emoji"],
        where: { userId, createdAt: { gte: start, lt: end } },
        _count: { emoji: true },
        orderBy: { _count: { emoji: "desc" } },
        take: 30
    });
    // A custom emoji is stored as a reference, which only Chat can draw.
    return rows
        .filter((row) => /^\P{ASCII}/u.test(row.emoji))
        .slice(0, TOP_LIST)
        .map((row) => ({ name: row.emoji, count: row._count.emoji }));
}

/** What the whole instance did in `year`: totals, never a person. */
export async function collectInstanceStats(year: number): Promise<core.RecapInstanceStats> {
    const { start, end } = core.recapRange(year);
    const inYear = { gte: start, lt: end };
    const [people, messages, calls, deploys, blocked] = await Promise.all([
        prisma.user.count({ where: { createdAt: { lt: end } } }),
        prisma.chatMessage.count({ where: { createdAt: inYear, kind: "text" } }),
        prisma.$queryRaw<{ minutes: number }[]>`
            SELECT (COALESCE(SUM(GREATEST(EXTRACT(EPOCH FROM (COALESCE("leftAt", "lastSeenAt") - "joinedAt")), 0)), 0) / 60)::int AS "minutes"
            FROM "MeetingParticipant" WHERE "admission" = 'admitted' AND "joinedAt" >= ${start} AND "joinedAt" < ${end}`,
        prisma.deployment.count({ where: { createdAt: inYear, status: { notIn: UNSHIPPED } } }),
        prisma.dnsBlockerDay.aggregate({ where: { day: inYear }, _sum: { blocked: true } })
    ]);
    return {
        people,
        messages,
        callMinutes: calls[0]?.minutes ?? 0,
        deploys,
        blocked: blocked._sum.blocked ?? 0
    };
}
