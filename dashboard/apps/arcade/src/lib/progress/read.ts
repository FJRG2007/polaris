/** What a reader is shown of their own progress. */

import { prisma } from "@polaris/db";
import { achievementText } from "./words";
import { levelOf, xpForLevel } from "./levels";
import type { PartyKind } from "../party/schema";
import { ACHIEVEMENTS, type AchievementIcon } from "./achievements";

export interface Level {
    readonly xp: number;
    readonly level: number;
    /** XP at which this level began and the next begins. */
    readonly from: number;
    readonly to: number;
}

export interface GameStats {
    readonly played: number;
    readonly wins: number;
    readonly losses: number;
    readonly draws: number;
    readonly winRate: number;
    readonly streak: number;
    readonly bestStreak: number;
    readonly bestScore: number | null;
    readonly fastestWinMs: number | null;
}

export type ShownAchievement =
    /** A locked easter egg: that there is one, and nothing about it. */
    | { readonly secret: true }
    | {
          readonly secret: false;
          readonly id: string;
          readonly words: string;
          readonly icon: AchievementIcon;
          readonly unlockedAt: string | null;
          /** A hidden one's words, which the screen does not carry. */
          readonly text?: { readonly title: string; readonly body: string };
      };

export interface Unlocked {
    readonly words: string;
    readonly title: string;
}

export interface Progress {
    readonly overall: Level & { readonly played: number; readonly wins: number };
    readonly game: (GameStats & Level) | null;
    readonly achievements: readonly ShownAchievement[];
    /** Whether others may see this account on a leaderboard. */
    readonly shared: boolean;
}

export function levelView(xp: number): Level {
    const level = levelOf(xp);
    return { xp, level, from: xpForLevel(level), to: xpForLevel(level + 1) };
}

/** The reader's progress in `game`, or across every game where null. */
export async function progressOf(
    userId: string,
    game: PartyKind | null,
    locale = "en-US"
): Promise<Progress> {
    const [rows, held, profile] = await Promise.all([
        prisma.arcadeGameProgress.findMany({ where: { userId } }),
        prisma.arcadeAchievement.findMany({ where: { userId } }),
        prisma.arcadeProfile.findUnique({ where: { userId } })
    ]);
    const unlocked = new Map(held.map((each) => [each.achievementId, each.unlockedAt]));
    const own = rows.find((row) => row.game === game);
    const sum = (key: "xp" | "played" | "wins") => rows.reduce((all, row) => all + row[key], 0);
    const played = own?.played ?? 0;
    const wins = own?.wins ?? 0;
    return {
        overall: { ...levelView(sum("xp")), played: sum("played"), wins: sum("wins") },
        game:
            game === null
                ? null
                : {
                      ...levelView(own?.xp ?? 0),
                      played,
                      wins,
                      losses: own?.losses ?? 0,
                      draws: own?.draws ?? 0,
                      winRate: played ? Math.round((wins / played) * 100) : 0,
                      streak: own?.streak ?? 0,
                      bestStreak: own?.bestStreak ?? 0,
                      bestScore: own?.bestScore ?? null,
                      fastestWinMs: own?.fastestWinMs ?? null
                  },
        achievements: ACHIEVEMENTS.filter((each) => each.game === null || each.game === game).map((each) => {
            const at = unlocked.get(each.id);
            return each.hidden && !at
                ? { secret: true }
                : {
                      secret: false,
                      id: each.id,
                      words: each.words,
                      icon: each.icon,
                      unlockedAt: at?.toISOString() ?? null,
                      ...(each.hidden ? { text: achievementText(locale, each) } : {})
                  };
        }),
        shared: !profile?.leaderboardHidden
    };
}

/** What was unlocked since a moment, named for the toast at a match's end. */
export async function unlockedSince(
    userId: string,
    since: Date,
    locale: string
): Promise<Unlocked[]> {
    const rows = await prisma.arcadeAchievement.findMany({
        where: { userId, unlockedAt: { gte: since } },
        orderBy: { unlockedAt: "asc" },
        take: 10,
        select: { achievementId: true }
    });
    return rows.flatMap((row) => {
        const found = ACHIEVEMENTS.find((each) => each.id === row.achievementId);
        return found ? [{ words: found.words, title: achievementText(locale, found).title }] : [];
    });
}

/** Whether others may see this account on a leaderboard. */
export async function isShared(userId: string): Promise<boolean> {
    const profile = await prisma.arcadeProfile.findUnique({ where: { userId } });
    return !profile?.leaderboardHidden;
}

export async function setShared(userId: string, shared: boolean): Promise<void> {
    await prisma.arcadeProfile.upsert({
        where: { userId },
        create: { userId, leaderboardHidden: !shared },
        update: { leaderboardHidden: !shared }
    });
}
