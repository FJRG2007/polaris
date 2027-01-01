"use client";

/** What is written over the garden: each ribbon's length, this device's best
 *  and how a run ended. */

import { useArcadeT } from "../i18n";
import { Button } from "@polaris/ui";
import { useEffect, useState } from "react";
import { Confetti } from "../kit/celebrate";
import { RIBBON_COLORS } from "./colors";
import { GameOverBanner, type GameOutcome } from "../kit/game-over-banner";
import type { SnakeFrame } from "../../lib/live/snake/view";

type Garden = Pick<SnakeFrame, "ribbons" | "phase" | "winner" | "me" | "wrap">;

const bestKey = (wrap: boolean) => `polaris.arcade.best.ribbon.${wrap ? "wrap" : "walls"}`;

/** This browser's longest run, and whether `score` has just beaten it. */
function useBest(wrap: boolean, score: number, over: boolean) {
    const [best, setBest] = useState({ held: 0, beaten: false });
    useEffect(() => {
        try {
            const held = Number(window.localStorage.getItem(bestKey(wrap))) || 0;
            const beaten = over && score > held;
            if (beaten) window.localStorage.setItem(bestKey(wrap), String(score));
            setBest({ held: beaten ? score : held, beaten });
        } catch {
            // No storage (private mode): no best is kept
            setBest({ held: 0, beaten: false });
        }
    }, [wrap, score, over]);
    return best;
}

export function SnakeHud({ garden }: { garden: Garden | null }) {
    const t = useArcadeT();
    const ribbons = garden?.ribbons ?? [];
    return (
        <ul className="min-w-0">
            {ribbons.map((ribbon) => (
                <li key={ribbon.seat} className="flex min-w-0 items-center gap-2">
                    <span
                        aria-hidden
                        className="h-3 w-3 shrink-0 rounded-full"
                        style={{ background: RIBBON_COLORS.ribbons[ribbon.color] }}
                    />
                    {ribbons.length > 1 && (
                        <span className="min-w-0 max-w-[8rem] truncate" title={ribbon.name}>
                            {ribbon.name}
                        </span>
                    )}
                    <span className={`tabular-nums ${ribbon.alive ? "" : "line-through opacity-60"}`}>
                        {t("live.length", { length: ribbon.score })}
                    </span>
                </li>
            ))}
        </ul>
    );
}

export function SnakeOver({ garden, onAgain }: { garden: Garden; onAgain?: () => void }) {
    const t = useArcadeT();
    const over = garden.phase === "over";
    const mine = garden.ribbons.find((ribbon) => ribbon.seat === garden.me);
    const best = useBest(garden.wrap, mine?.score ?? 0, over);
    if (garden.phase === "ready") return <p className="rounded-md bg-background/80 px-3 py-2">{t("live.ready")}</p>;
    if (!over) return null;
    const winner = garden.ribbons.find((ribbon) => ribbon.seat === garden.winner);
    const alone = garden.ribbons.length === 1;
    const outcome: GameOutcome = alone
        ? best.beaten
            ? "won"
            : "lost"
        : !winner
          ? "draw"
          : !mine
            ? "winner"
            : winner === mine
              ? "won"
              : "lost";
    const title = alone
        ? t(best.beaten ? "live.newBest" : "live.snakeOver")
        : winner
          ? winner === mine
              ? t("party.youWin")
              : t("party.wins", { name: winner.name })
          : t("party.draw");
    return (
        <div className="pointer-events-auto flex w-full max-w-md justify-center rounded-2xl bg-background">
            <GameOverBanner
                outcome={outcome}
                title={title}
                line={
                    mine
                        ? `${t("live.snakeScore", { score: mine.score })}. ${t("live.best", { score: best.held })}`
                        : undefined
                }
                winner={winner?.name ?? (alone ? mine?.name : undefined)}
                color={RIBBON_COLORS.ribbons[(winner ?? mine)?.color ?? 0]}
            >
                {onAgain && (
                    <Button data-cursor onClick={onAgain}>
                        {t("live.again")}
                    </Button>
                )}
            </GameOverBanner>
            {(outcome === "won" || outcome === "winner") && <Confetti />}
        </div>
    );
}
