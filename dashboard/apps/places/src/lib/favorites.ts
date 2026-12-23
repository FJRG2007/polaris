/**
 * Each account's favorite things on the devices screen, by `<kind>:<id>`.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";

export async function listFavorites(userId: string, installedAppId: string): Promise<string[]> {
    const rows = await prisma.placeFavorite.findMany({
        where: { userId, installedAppId },
        orderBy: { createdAt: "asc" },
        select: { target: true }
    });
    return rows.map((row) => row.target);
}

/** Idempotent both ways, so a retried press changes nothing. */
export async function setFavorite(
    userId: string,
    installedAppId: string,
    target: string,
    favorite: boolean
): Promise<void> {
    if (!favorite) {
        await prisma.placeFavorite.deleteMany({ where: { userId, installedAppId, target } });
        return;
    }
    await prisma.placeFavorite.createMany({
        data: [{ userId, installedAppId, target }],
        skipDuplicates: true
    });
}
