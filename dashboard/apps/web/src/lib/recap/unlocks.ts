/**
 * Which year-in-review decorations somebody has taken. On its own so that the
 * profile-style reads, which every face goes through, import nothing else.
 */

import * as core from "@polaris/core";
import { prisma } from "@polaris/db";

export async function unlockedDecorations(userId: string): Promise<string[]> {
    const rows = await prisma.yearRecap.findMany({
        where: { userId, claimedAt: { not: null } },
        select: { archetype: true }
    });
    return [
        ...new Set(rows.map((row) => core.recapDecorationId(row.archetype as core.RecapArchetype)))
    ];
}
