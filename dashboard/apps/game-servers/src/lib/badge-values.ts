/**
 * The number behind the Explorer progress badge (`polaris.integrations.badges`):
 * hours on game servers, through the players somebody is linked to. Bounded:
 * a person links a handful of players, and more than `MOST_PLAYER_LINKS` is
 * not read.
 */

import { prisma, Prisma } from "@polaris/db";

/** A person links a handful of game players; more than this is not read. */
const MOST_PLAYER_LINKS = 50;

/** Seconds on game servers, through the players this person is linked to. */
async function serverSeconds(userId: string): Promise<number> {
    const links = await prisma.gamePlayerLink.findMany({
        where: { userId },
        select: { installedAppId: true, player: true },
        take: MOST_PLAYER_LINKS
    });
    if (links.length === 0) return 0;
    const matches = links.map(
        (link) =>
            Prisma.sql`("installedAppId" = ${link.installedAppId}::uuid AND ("name" = ${link.player} OR "playerId" = ${link.player}))`
    );
    const rows = await prisma.$queryRaw<{ seconds: number | null }[]>`
        SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (COALESCE("leftAt", "joinedAt") - "joinedAt"))), 0)::float8 AS seconds
        FROM "GamePlayerSession"
        WHERE ${Prisma.join(matches, " OR ")}`;
    return Math.max(0, Number(rows[0]?.seconds ?? 0));
}

/** Whole hours on linked servers, by badge id. */
export async function gameServerBadgeValues(userId: string): Promise<Record<string, number>> {
    return { servers: Math.floor((await serverSeconds(userId)) / 3600) };
}
