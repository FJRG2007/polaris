"use client";

/** Whose turn it is, or how a board game ended, with the running score. */

import { useArcadeT } from "../i18n";
import { Button, cn } from "@polaris/ui";
import { Confetti } from "../kit/celebrate";
import { SEAT_COLORS } from "../kit/palette";
import type { MatchProps } from "./match-view";
import { PlayerHeader } from "../kit/player-header";

export function BoardStatus({ view, send, shared }: MatchProps) {
    const t = useArcadeT();
    const { winner, you } = view;
    const mine = shared ? null : you.seat;
    const name = (seat: number) => view.players[seat]?.name ?? "";
    const line =
        view.phase === "over"
            ? view.timedOut && winner !== "draw" && winner !== null
                ? mine !== null && mine !== winner
                    ? t("party.youTimeUp")
                    : t("party.timeUp", { name: name(winner === 0 ? 1 : 0) })
                : winner === "draw"
                  ? t("party.draw")
                  : winner === null
                    ? ""
                    : winner === mine
                      ? t("party.youWin")
                      : t("party.wins", { name: name(winner) })
            : mine === view.turn
              ? t("party.yourTurn")
              : t("party.turnOf", { name: name(view.turn) });
    const over = view.phase === "over";
    // Lost only where one side is looking: a shared screen celebrates the winner
    const lost = over && winner !== "draw" && winner !== null && mine !== null && winner !== mine;
    // A chess seat's color is the side it plays this round
    const colors =
        view.chess?.white === 1 ? [...SEAT_COLORS.chess].reverse() : SEAT_COLORS[view.kind];
    return (
        <div className="flex w-full min-w-0 shrink-0 flex-col items-center gap-2 text-center">
            <PlayerHeader
                players={view.players}
                turn={over ? null : view.turn}
                colors={colors}
                clock={view.clock}
            />
            <p
                key={line}
                className={cn(
                    "max-w-full break-words font-bold",
                    over ? "kit-pop text-3xl sm:text-4xl" : "kit-slide text-xl",
                    lost && "text-muted-foreground"
                )}
                aria-live="polite"
            >
                {line}
            </p>
            {over && winner !== "draw" && winner !== null && !lost && <Confetti />}
            {over && (you.host || you.seat !== null) && (
                <Button
                    size="lg"
                    className="kit-rise"
                    data-cursor
                    onClick={() => send({ type: "rematch" })}
                >
                    {t("party.again")}
                </Button>
            )}
        </div>
    );
}
