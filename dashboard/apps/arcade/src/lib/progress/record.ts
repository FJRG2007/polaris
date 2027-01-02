/**
 * Writes a finished match into an account's progress. Only the server calls
 * this, with results it read off its own match: no route takes a result.
 * Recording the same match twice for the same account changes nothing.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import type { MatchResult } from "./round";
import { LEVEL_MODE } from "./level-stars";
import { dayOf } from "../daily/day";
import { levelOf, matchXp, XP } from "./levels";
import { ACHIEVEMENTS, met, type Achievement } from "./achievements";

/** Games whose score is a time, so the best one is the lowest. */
const LOWEST_BEST: ReadonlySet<string> = new Set(["reaction"]);

export async function recordMatch(result: MatchResult): Promise<void> {
    const fresh = await write(result);
    if (fresh.length) await announce(result, fresh);
}

function write(result: MatchResult): Promise<Achievement[]> {
    const { userId, game, matchId, outcome, score, durationMs } = result;
    const won = outcome === "win";
    const xp = matchXp(outcome, result.mode);
    return prisma.$transaction(async (tx) => {
        const added = await tx.arcadeMatchResult.createMany({
            data: [
                {
                    matchId,
                    userId,
                    game,
                    mode: result.level ? `${LEVEL_MODE}${result.level.number}` : result.mode,
                    opponent: result.opponent,
                    outcome,
                    // A level's row holds its stars, which are not the game's score
                    score: result.level?.stars ?? score,
                    durationMs,
                    xp
                }
            ],
            skipDuplicates: true
        });
        if (added.count === 0) return [];
        const counts = {
            played: 1,
            wins: won ? 1 : 0,
            losses: outcome === "loss" ? 1 : 0,
            draws: outcome === "draw" ? 1 : 0,
            xp
        };
        // The upsert locks the row, so nobody else changes the streak meanwhile
        const row = await tx.arcadeGameProgress.upsert({
            where: { userId_game: { userId, game } },
            create: { userId, game, ...counts },
            update: {
                played: { increment: counts.played },
                wins: { increment: counts.wins },
                losses: { increment: counts.losses },
                draws: { increment: counts.draws },
                xp: { increment: counts.xp }
            }
        });
        // Yesterday's standing, kept the first time a day moves the total
        const today = dayOf(Date.now());
        const dated =
            row.lastDay === today ? {} : { lastDay: today, xpBefore: row.xp - counts.xp };
        const streak = won ? row.streak + 1 : outcome === "solo" ? row.streak : 0;
        const bests = {
            ...dated,
            streak,
            bestStreak: Math.max(row.bestStreak, streak),
            bestScore:
                score === null
                    ? row.bestScore
                    : (LOWEST_BEST.has(game) ? Math.min : Math.max)(row.bestScore ?? score, score),
            fastestWinMs: won && !result.forfeit
                ? Math.min(row.fastestWinMs ?? durationMs, durationMs)
                : row.fastestWinMs
        };
        await tx.arcadeGameProgress.update({
            where: { userId_game: { userId, game } },
            data: bests
        });

        const [all, held] = await Promise.all([
            // One row a game, so this is never more than a handful
            tx.arcadeGameProgress.findMany({
                where: { userId },
                select: { wins: true, xp: true }
            }),
            tx.arcadeAchievement.findMany({ where: { userId }, select: { achievementId: true } })
        ]);
        const facts = {
            stats: {
                played: row.played,
                wins: row.wins,
                bestStreak: bests.bestStreak,
                level: levelOf(all.reduce((sum, each) => sum + each.xp, 0)),
                gamesWon: all.filter((each) => each.wins > 0).length
            },
            events: result.events,
            won
        };
        const unlocked = new Set(held.map((each) => each.achievementId));
        const fresh = ACHIEVEMENTS.filter(
            (each) =>
                (each.game === null || each.game === game) &&
                !unlocked.has(each.id) &&
                met(each.condition, facts)
        );
        if (fresh.length) {
            await tx.arcadeAchievement.createMany({
                data: fresh.map((each) => ({ userId, achievementId: each.id })),
                skipDuplicates: true
            });
            await tx.arcadeGameProgress.update({
                where: { userId_game: { userId, game } },
                data: { xp: { increment: fresh.length * XP.achievement } }
            });
        }
        return fresh;
    });
}

/** One notice a match, in the player's own language. */
async function announce(result: MatchResult, fresh: readonly Achievement[]) {
    const [{ arcadeCatalogs }, { achievementText }] = await Promise.all([
        import("../../../messages"),
        import("./words")
    ]);
    const locale = await host.i18nLocaleService.getUserLocale(result.userId);
    const t = arcadeCatalogs.translator(locale, "arcade");
    await host.notificationsDispatch.notify({
        userId: result.userId,
        event: "arcade.achievement",
        title: t("progress.notifyTitle", { count: fresh.length }),
        body: fresh.map((each) => achievementText(locale, each).title).join(", "),
        href: "/games",
        level: "success",
        dedupKey: `arcade.achievement:${result.matchId}`
    });
}
