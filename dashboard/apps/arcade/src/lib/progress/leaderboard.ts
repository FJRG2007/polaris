/**
 * A game's leaderboard among the people the reader can see: their friends and
 * the members of their organizations, less anyone either side has blocked and
 * anyone who opted out. Never the whole instance.
 */

import { levelOf } from "./levels";
import { prisma } from "@polaris/db";
import type { PartyKind } from "../party/schema";

export const PAGE = 20;

export interface Ranked {
    readonly userId: string;
    readonly name: string;
    readonly you: boolean;
    readonly level: number;
    readonly xp: number;
    readonly wins: number;
    readonly played: number;
}

export interface Board {
    readonly rows: readonly Ranked[];
    /** Where the next page starts, or null at the end. */
    readonly next: string | null;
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

export async function leaderboard(
    userId: string,
    game: PartyKind,
    cursor: { xp: number; userId: string } | null
): Promise<Board> {
    const orgs = await orgsOf(userId);
    const after = cursor
        ? { OR: [{ xp: { lt: cursor.xp } }, { xp: cursor.xp, userId: { gt: cursor.userId } }] }
        : {};
    const rows = await prisma.arcadeGameProgress.findMany({
        where: {
            game,
            AND: [{ OR: [{ userId }, { user: visibleTo(userId, orgs) }] }, after]
        },
        orderBy: [{ xp: "desc" }, { userId: "asc" }],
        take: PAGE + 1,
        select: {
            userId: true,
            xp: true,
            wins: true,
            played: true,
            user: { select: { name: true } }
        }
    });
    const page = rows.slice(0, PAGE);
    const last = page.at(-1);
    return {
        rows: page.map((row) => ({
            userId: row.userId,
            name: row.user.name,
            you: row.userId === userId,
            level: levelOf(row.xp),
            xp: row.xp,
            wins: row.wins,
            played: row.played
        })),
        next: rows.length > PAGE && last ? `${last.xp}:${last.userId}` : null
    };
}
