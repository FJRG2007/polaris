/**
 * The best stars an account has on each Twin cards level, read off the same
 * match results every other piece of progress comes from: only the server
 * writes them.
 */

import { prisma } from "@polaris/db";
import type { LevelStars } from "../party/memory/levels";

/** What a match result's `mode` starts with when it cleared a level. */
export const LEVEL_MODE = "level:";

export async function levelStarsOf(userId: string): Promise<LevelStars> {
    const rows = await prisma.arcadeMatchResult.groupBy({
        by: ["mode"],
        where: { userId, game: "memory", mode: { startsWith: LEVEL_MODE } },
        _max: { score: true }
    });
    return Object.fromEntries(
        rows.map((row) => [Number(row.mode.slice(LEVEL_MODE.length)), row._max.score ?? 0])
    );
}
